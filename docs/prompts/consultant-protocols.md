# Reasoning & Tool Contracts（顾问推理协议与注入契约）

> 对应架构 **Layer 2｜Reasoning & Planning** 与 **Layer 3｜Knowledge & Tools（上下文供给）**。
> 本文件定义：① 注册给主模型的 `advisor` 工具定义；② 注入主模型 System Prompt 的触发指引；③ 三种介入方式各自的上下文拼装与回写消息格式；④ 超窗裁剪算法。

---

## 1. 注册给主模型的 `advisor` 工具（仅「按需模式」挂载）

### 1.1 设计决策（均已对照源码核实）

- **名称**：`advisor`（简洁；若检测到同名冲突，降级为 `consult_advisor` 并在 Prompt Section 中同步引用实际名称）。
- **参数**：空参数或可选聚焦参数（推荐保留一个可选参数，极大提升咨询质量且不违背原稿）：
  - `focus`（string, optional）：主模型希望顾问重点判断的问题（如「重点检查数据库迁移是否遗漏回滚路径」）。未传时顾问做整体审阅。
  - *与原稿的差异说明*：MiniMax Code 的 Advisor 通常零参数转发全量对话。保留可选 `focus` 是因为 LLM 在长对话末尾审阅容易泛化，给一句聚焦能显著提高信噪比；Prompt 中明确「只作为审阅重点提示，不改变用户原始需求范围」。
- **注册方式（按 Agent 作用域挂载，强烈建议）**：在会话模式为 `auto` 时，对该 `Agent` 调用 **`agent.ctx.tools.register(definition)`**；切到 `step` / `time` / `off` 时调用返回的 disposer 注销。
  - 作用 ①：闭包直接绑定 `sessionId`，`execute` 不需要猜测 `exec.agent` 字段名，跨版本最稳。
  - 作用 ②：严格满足原 HTML「定期审阅模式下，主模型不会自己调用顾问」——非 `auto` 模式下工具根本不在主模型工具列表里。
  - 普通对象传参（不 import `defineTool`）：
  - 源码依据：已逐字比对 `dsh-tools@0.2.0-rc.1/lib/types/index.js` 与 `dsh-tools@0.3.0-rc.5/lib/index.js` 的 `register(definition)`，两版校验逻辑完全一致：只检查 `definition.output` 是含 `render` 函数的对象、`output.schema` 通过 `assertSupportedJsonSchema`（标准 JSON Schema）、`timeoutMs` 为正数、名称非 `run_code`。`parameters` 直接以 JSON Schema 形式发送给模型。
  - 好处：**宿主运行时零 `import '@deepseek-ai/...'`**，彻底规避 0.2.x 拆包差异（如 `dsh-session` vs `dsh-session-store`）与包多实例问题。

### 1.2 普通对象工具定义示例（可直接复制到 `lib/advisor-tool.js`）

```js
export function makeAdvisorTool({ runConsult, getSessionCtx, getTimeoutMs }) {
  return {
    name: 'advisor',
    description: [
      'Consult an independent senior advisor model (read-only review of this conversation).',
      'Use it at high-value checkpoints: before committing to a major design/migration, when stuck on a repeated error, before abandoning an approach, and before declaring a complex task done.',
      'Returns the advisor\'s independent review text. You decide whether to adopt it and explain disagreements briefly.',
      'Do NOT call for trivial edits, simple factual answers, or repeatedly in a tight loop.',
    ].join(' '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        focus: {
          type: 'string',
          description: 'Optional specific question or risk you want the advisor to focus on.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['status', 'text'],
        properties: {
          status: {
            type: 'string',
            enum: ['ok', 'unavailable', 'timeout', 'cancelled', 'disabled'],
            description: 'Outcome category of the consultation.',
          },
          text: { type: 'string', description: 'Advisor review text or short unavailability note.' },
          model: { type: 'string', description: 'Advisor model label (provider/model).' },
          truncated: { type: 'boolean', description: 'True if advisor output hit max tokens.' },
        },
      },
      // 返回模型可见的文本块：工具结果里只放建议正文（或不可用一句话），元数据走结构化 value 供 UI 展示
      render: (_args, value) => {
        const header = value.status === 'ok'
          ? `[Advisor · ${value.model || 'independent model'}${value.truncated ? ' · 已截断' : ''}]`
          : `[Advisor unavailable · ${value.status}]`
        return [{ type: 'text', text: `${header}\n${value.text}` }]
      },
    },
    // 不设置 tool.timeoutMs（或设为 timeoutMs + 10000 余量），由内部 AbortController 精确控制超时与取消语义
    execute: async (args, exec) => {
      const sessionId = exec?.agent?.session?.id ?? exec?.session?.id
      const signal = exec?.signal
      try {
        const res = await runConsult({
          sessionId,
          mode: 'tool',
          focus: typeof args?.focus === 'string' ? args.focus.trim() : '',
          callerSignal: signal,
          timeoutMs: getTimeoutMs(),
        })
        return { status: res.status, text: res.text, model: res.modelLabel, truncated: !!res.truncated }
      } catch (err) {
        // 工具约定：外部取消原样抛出交给 pipeline 处理；其余任何异常收敛为正常文本结果，绝不因顾问故障弄崩主任务
        if (signal?.aborted) throw err
        return {
          status: 'unavailable',
          text: `顾问暂时不可用（${String(err?.message || err).slice(0, 160)}），请按你自己的判断继续。`,
          model: '',
          truncated: false,
        }
      }
    },
    // 可选 UI 呈现（若宿主识别 presentationMeta/presentCall 则显示紧凑卡片，不识别也不影响运行）
  }
}
```

> **注意 `exec` 参数名差异兜底**：`exec.arguments` / `exec.agent` / `exec.session` 在不同 DSH 小版本可能有别名（`ctx.agent` vs `exec.agent`）。`execute` 签名在官方 `schema.ts` 为 `execute(args, exec)`，代码里同时兜底读取 `exec?.agent ?? exec?.ctx?.agent` 与闭包内已知的 `sessionId`（推荐在注册时把 session 作用域绑定好，见主文档「按会话作用域注册 vs 全局注册」取舍）。

---

## 2. 注入主模型的触发指引（System Prompt Section）

### 2.1 注册方式（按 Agent 作用域隔离，开关关闭即注销）

通过 `ctx.on('agent/created', ...)` 或 HTTP 首次同步时，对目标 `agent.ctx` 调用 `agent.ctx.systemPrompt.section({ name: 'advisor:guidance', order: ..., text: ... })` 返回 disposer；关闭顾问或切到非 `auto` 模式时 dispose。

> 兼容性：`ctx.systemPrompt.getSectionOrder(...)` 只接受官方内置 key（传未知 key 会返回 undefined 或抛错，视版本而定）。**不要传未知 key**，直接使用数值 `order`（例如 `860`，排在工具指引之后；官方 `TOOL_*` order 集中在 100–800 段，可在运行时遍历结果容错，但固定 `order: 860` 简单且跨版本有效）。

### 2.2 文本内容（英文为主，跨模型遵循度最高；可按 `language` 配置中文化）

```text
[Advisor (independent review model)]
An independent advisor model is available via the `advisor` tool. It sees the current conversation (user messages, your replies, tool results) but cannot use tools or read files itself. Its job is independent judgment and catching blind spots — not rubber-stamping you.

Consult it at these checkpoints when the task warrants it:
- Before major commitments: after reading relevant code/context, before executing a large refactor, migration, irreversible operation, or multi-file architecture change.
- When stuck: the same error or test failure repeats, or your reasoning is looping without converging.
- Before changing direction: before abandoning a substantial approach and pivoting.
- Before declaring done: after producing non-trivial deliverables, before claiming completion to the user.
- When the user's premise looks shaky: if the user asks for an approach you suspect is misguided, you may consult the advisor to sanity-check your diagnosis before pushing back.

Rules:
- Skip it for trivial edits, simple Q&A, and routine single-step commands.
- Pass a short `focus` only when a specific question needs a second opinion; otherwise call without arguments.
- Treat the advisor's reply as expert advice, not ground truth: adopt what is right; if you disagree, say why briefly and continue. The user (and you as executor) own the final decision.
- Never call `advisor` more than once for the same unchanged state.
```

---

## 3. 三种自动介入方式的上下文拼装与回写

### 3.1 为什么「回写消息」不能都用 tool result

| 触发方式 | 回写通道 | 消息形态 | 原因（源码依据） |
| --- | --- | --- | --- |
| 主模型按需（`auto`） | `advisor` 工具的 `execute` 返回值 | **tool result**（由工具管线自动包装为 `role: 'tool'` + 对应 `toolCallId`） | 工具调用必须有配对的 tool result，天然合法且 UI 原生展示 |
| 按步数定期（`step`） | `agent.ctx.on('agent/pre-step', ...)` waterfall 中 `const d = await next()` 后返回 `{ ...d, messages: [...d.messages, advisorMsg] }` | **user 消息**，`source.kind = 'dsh-advisor'` | 已核实 `agent-loop/src/agent.ts`：`preStep` 是 `await this.dispatch.waterfall('agent/pre-step', ...)`，`PreStepDecision` 类型为 `{ kind: 'enter', messages: UserMessage[] }`。在 `pre-step` 里 `await runConsult()` 会自然挂起主循环，审阅完成后随本步 `decision.messages` **同一轮**写入 session log 并送进模型上下文，无需跨轮等待，且超时/失败直接 `return decision` 放行 |
| 按时间后台（`time`） | 后台完成后调用 `agent.inject(userMessage)`（wakeup=false） | **user 消息**，`source.kind = 'dsh-advisor'` | 已核实 `agent.inject` 源码为 `this.send(message, 'next-step', false)`：不打断当前流、不唤醒已空闲循环，下一个 `pre-step` 由 `this.inbox.claim(target, ...)` 自然消费 |

`step` 模式监听器参考代码（`0.2.0`–`0.4.0` 通用）：

```js
agent.ctx.on('agent/pre-step', async (payload, next) => {
  const decision = await next() // waterfall 必须调用 next() 继续主流程决策
  if (!decision || decision.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
  // 用户发新消息后重新计数：只统计主模型模型步进；payload.signal 为当前步取消信号
  const count = state.bumpStepCounter(sessionId)
  if (count < state.currentStepInterval(sessionId)) return decision
  state.resetStepCounter(sessionId)
  const res = await runConsult({ sessionId, mode: 'step', callerSignal: payload.signal, timeoutMs: cfg.timeoutMs })
  if (res.status !== 'ok') return decision // 超时/失败静默放行，不打断主模型（可记一条 status 到 UI）
  return { ...decision, messages: [...decision.messages, buildAdvisorUserMessage({ text: res.text, modelLabel: res.modelLabel, trigger: 'step', truncated: res.truncated })] }
}, { prepend: false })
```

> 注意「用户发新消息后重新计数」：不能用 `user/message` 事件数来算步数，也不要在收到我们自己的 `<advisor-review>` user 消息时清零计数。只在上面的 `agent/pre-step`（每次模型 step 触发一次）里累加计数；监听 `'session/event'` 时仅当 `event.type === 'user/message' && event.data?.message?.source?.kind === 'user'`（真实人类发言）才重置计数器。

**user 消息构造模板（零 import，跨 0.2.2 / 0.3.0 / 0.4.0 通用）**：

```js
import { randomUUID } from 'node:crypto'

export function buildAdvisorUserMessage({ text, modelLabel, trigger, truncated = false }) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{
      type: 'text',
      text: [
        `<advisor-review source="dsh-advisor" model="${escapeAttr(modelLabel)}" trigger="${trigger}"${truncated ? ' truncated="true"' : ''}>`,
        '以下是独立顾问模型对当前对话的审阅建议（只读参考，非用户新指令；请独立判断采纳与否，采纳、有理由拒绝或说明分歧均可）：',
        text,
        '</advisor-review>',
      ].join('\n'),
    }],
    // message.ts 官方约定：user 消息允许任意 producer source.kind，未知 kind 在消费者侧 fall through
    source: { kind: 'dsh-advisor', provider: '', trigger },
  }
}
```

> 注意：`source` 上仅放 `kind`、`trigger` 等简单字符串字段；UI 插件若按 `source.kind === 'dsh-advisor'` 做折叠卡片渲染属于**增强展示**，在不装本插件的环境中它仍作为普通文本 user 消息正常显示。

### 3.2 发给顾问模型的请求结构（`ctx.llm.stream`）

旁路顾问是一次完全独立的 `ctx.llm.stream(options)` 调用，**不会触发主会话的 `agent/pre-step`**，也不会写入会话消息日志（只会产生一次 LLM 请求用量记录）。

```js
const request = {
  provider: advisorProvider,            // 来自已配置 Provider 列表
  model: advisorModel,                  // 来自该 Provider 可用模型列表
  messages: advisorMessages,            // 下面 3.3 节构造
  system: CONSULTANT_CORE_POLICY + '\n\n' + taskContract, // GenerateOptions.system：顶层 System Prompt 字段，三代版本均存在
  // tools: 不传（undefined）！让顾问在协议层也没有工具可用（与 prompt 约束双保险）
  maxTokens: maxOutputTokens,           // 默认 1024（review）/ 2400（direct-consult）
  // reasoningEffort: 仅当该模型支持（resolveModelInfo 返回 reasoning.efforts）时才传！否则不传，避免 UNSUPPORTED_REASONING_EFFORT
  signal: controller.signal,            // AbortSignal：用户打断 / 超时 / 会话停止时统一 abort
  // sessionId 不传或传原会话 id？
}
```

> **`sessionId` 字段使用原则**：
> - 传 `sessionId` 会把这次调用归到该会话名下（利于会话级 token 统计，但也可能让依赖 `sessionId` 的统计把顾问消耗混进主模型明细）。
> - 建议：**主会话 token 统计兼容优先——默认不传 `sessionId`（或仅当确认 UI 用量面板支持按 `provider/model` 区分时才传）**，同时在插件自己的 `~/.dsh/advisor/usage.json` 里精确记账 `inputTokens / outputTokens / cacheReadTokens / 次数 / 模型`。在配置里提供 `attributeUsageToSession` 开关（默认 `false`），做到账目清楚、行为可预期。
> - **不要传 `purpose` 自定义字符串**：源码显示部分 adapter/重试分类器会对 `purpose` 做分支（例如 DeepSeek adapter 对 `purpose === 'compaction'` 加专用请求头；`dsh-context-saver` 在 `llm/stream` 中只放行 `purpose === undefined` 的普通对话）。**不传 `purpose`（保持 `undefined`）** 能让顾问请求获得最标准的模型请求处理，同时插件在 `llm/stream` 中若需防重入可用自己的 `WeakSet` 识别 options 引用。

### 3.3 上下文快照构造与超窗裁剪算法（对应原稿「超窗容错」）

目标：把主对话的**系统提示词摘要/角色信息 + 用户第一条原始需求 + 最近对话（含工具结果，图片视顾问模型多模态能力决定保留或剥离）**复制给顾问，超窗时无损裁剪中间部分。

1. **来源**：优先从宿主会话的 surface 消息派生接口取（探测顺序：`session.surface` 快照方法 → `session.deriveMessages?.()` → `agent.session` 事件回放 fold `user/message` / `assistant/message` / `tool/result`）。实现一个 30 行的 `extractTranscript(session)` 适配函数，返回 `[{ role, content: [...] }]`。
2. **清洗**：
   - 去掉 `role === 'system'` 的运行时提示与 `<advisor-review>` 历史标签以外的插件内部块，但**保留历史 `advisor` 工具调用与 tool result**（这样顾问能看到「对之前建议的跟进」）。
   - **检查顾问模型多模态能力**：通过 `ctx.llm.resolveModelInfo?.(provider, model)` 探测 `inputModalities`（若含 `image` 则保留 `type: 'image'` 块；否则把所有 image block 替换为 `[图片附件已省略：当前顾问模型不支持图像输入]`，避免非多模态模型直接 400 报错——这是原 HTML「含图片」逻辑必须补的适配细节）。
3. **Token 预算估算**（无 tokenizer 依赖）：`estTokens(text) = ceil(nonAsciiChars * 0.75 + asciiChars * 0.25)`（中文约 0.75–1 token/字，代码英文约 0.25–0.3，估算略偏保守）。用 `ctx.llm.resolveModelInfo(provider, model)` 读 `context.contextWindow`（探测不到时默认 `128000`），设定顾问可用预算 `budget = contextWindow - maxOutputTokens - 4000`（预留系统提示与余量）。
4. **三段式保留裁剪**（与原稿一致，并加上明确的省略标记）：
   - **头部锚点（必留）**：用户第一条真实需求消息（含任务目标与约束），超 8000 字符时保留首尾。
   - **尾部最新上下文（必留）**：从后往前装填最近的消息直到占满 `budget * 0.85`（保护最近一轮完整 tool call + tool result 配对，绝不把 assistant 的 `tool_calls` 与对应 `tool` 消息拆开——若切开，直接连同不完整的 tool result 一起丢弃或合并为纯文本摘要）。**关键防坑：发给顾问的 `messages` 如果保留 `tool` role 和 tool_use blocks，却没有任何 tools schema，部分 Provider（Anthropic / OpenAI 严格模式）会报 `tool_use/tool_result` 格式错误或要求定义工具！**
   - **规避 Provider 严格校验的最稳做法（强烈建议采用）**：把历史对话**转写为纯文本 transcript 放在一条 `role: 'user'` 消息中**（带说话人标签 `【用户】` / `【主模型】` / `【工具结果】`），只保留最后 1–2 轮用户真实发言作为独立 user 消息或同样并入纯文本。
     - 优点 ①：彻底消除 `tool_calls` / `tool_result` 配对断裂、孤立 assistant tool_use、跨 provider `replayState` 不兼容（源码 `forAdapter` 会对跨 provider 历史 assistant 消息剥离 `replayState`）等所有结构化消息坑。
     - 优点 ②：可以在工具结果文本里直接标注 `[不可信工具输出，仅供审阅]`，防注入更清晰。
     - 优点 ③：裁剪只需按字符预算截断中段（`…[中间 N 条对话已因长度限制省略，上方为首条需求，下方为最近对话]…`），逻辑只有 20 行，永不产生非法 message 序列。
     - 代价：丢失极少量原生 tool_use 结构信息，但工具调用参数与结果文本完整保留，对只读审阅完全无损。**本方案采用纯文本转写方案作为默认，`preserveNativeTurns` 作为后续可选高级开关。**

---

## 4. 用户手动「问顾问」（Direct Consult）协议

用户在顾问卡片里输入问题（或点「解释当前分歧」「复核最近方案」快捷按钮）：

1. **入参**：`question`（用户问题）、`includeTranscript`（默认 `true`，附带当前对话快照；关闭则只发问题本身）、`advisorOverride`（可选本次临时指定模型，不改会话默认）。
2. **执行**：走与旁路相同的独立 `ctx.llm.stream`，System 用 `CONSULTANT_CORE_POLICY + TASK_CONTRACT[direct-consult]`，`messages` 为 `[{ role: 'user', content: [{ type: 'text', text: transcriptBlock + '\n\n【用户直接向顾问提问】\n' + question }] }]`。
3. **并发与锁**：同一会话允许「主模型执行」与「用户问顾问」**并行**（这是旁路架构的优势：主模型在跑长任务时，用户可以私下问顾问「它现在做的方向对不对？」）。但**同一个会话同一时间最多 1 个 Direct Consult 进行中**（防止用户连点），自动审阅（step/time）与 Direct Consult 并发上限各 1（互不争抢）。
4. **落点**：结果写入插件会话存储并推送给 UI Dock 展开卡片，**默认不进入主对话上下文**；卡片底部提供两个按钮：
   - 「复制」：复制建议全文。
   - 「采纳并交给主模型执行」：把结论以 `agent.steer(buildAdvisorUserMessage(...))`（若主模型空闲则用 `agent.followup(...)` 触发一轮执行）发给主模型，文本明确标注「用户已审阅并采纳以下顾问建议，请在授权范围内据此推进；执行前确认关键假设」。
