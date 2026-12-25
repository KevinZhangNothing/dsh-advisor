# DSH 0.3.0-rc.5 插件 API 核对（dsh-advisor 实现依据）

> 调查对象：桌面 App 内 `app.asar/dsh`，`dsh/package.json` 的 version = `0.3.0-rc.5`。
> 方法：只读阅读 asar 内 `src/*.ts`（与发布的 `lib/*.js` 同源同版本，类型与注释最准确）；运行态只做了 `ps`/`lsof` 只读观察。**未安装、未启动 GUI、未改 `lib/`、未执行插件做集成实测**，以下均为源码级结论。
> 证据简写：`P = /Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai`。下文 `P/dsh-host-webserver/src/index.ts:520-527` 即该绝对路径下文件的行号。

## 0. 结论速览

| 主题 | 0.3.0-rc.5 事实 |
| --- | --- |
| webServer 路由 | `ctx.webServer.register({ kind, path, handler, auth? })`，返回 disposer；`auth` 默认 `required`，有内建 `webserver/authorize` 准入与同源/Host 校验；SSE 可用（handler 自己持有响应）|
| tools | `ctx.tools.register(ToolDefinition): () => void`；**必须**有 `output: { schema, render }`；普通对象合法但 `parameters` 是原始 JSON Schema；`defineTool` 是另一套 per-property DSL |
| tools 名册 | 没有公开的 `tools.names()`（是 private）；读用 `get(name, scope?)` / `getAll(scope?)`；`restrict({allow?,deny?})` 只能在 `agent.ctx` 上调用 |
| 系统提示词 | `systemPrompt.section({name, order, text, interpolate?, complete?, replacement?, retirement?})` 返回 disposer；`agent.ctx.systemPrompt.section` 为 agent 作用域，`ctx.systemPrompt.section` 为全局 |
| commands | `ctx.commands.register(CommandDefinition): () => void`；`handler(invocation)` 返回 `{kind:"success", text?}` 或 `{kind:"error", text}`；可用 `ctx.get("commands")` 探测 |
| llm.stream | `stream(options: GenerateOptions): AsyncIterable<StreamChunk>`；**经过 `llm/stream` waterfall**；`maxTokens` 不叫 maxOutputTokens；finish kind 只有 `stop/tool-calls/max-tokens/aborted/error` |
| pre-step | `agent.ctx.on("agent/pre-step", async (payload, next) => decision)` 有效；payload 含 `{agent,messages,turn,step,signal,modelSelection}`；decision 只能是 `{kind:"enter",messages,...}` 或 `{kind:"reject"}` |
| 模型切换 | `agent.model.current()` / `agent.model.select(selection)`；**`agent/request` 里改 provider/model 会直接抛错**（0.3.0-rc.5 源码 `agent.ts:617-622` 会抛错）|
| 发消息 | `agent.followup/steer/inject(message: UserMessage): void`、`agent.send(message, "next-turn"|"next-step", wakeup)`；用 `createUserMessage({content, source})` 或 `{id: randomUUID(), role:"user", content, source}` |
| client | `window.__ModuleLoader__.load({id, factory})`，factory 返回带 `apply/inject/name` 的 exports；`slots.register` 返回 disposer；handler 自己的 `inject` 工厂仍受支持 |

---

## 1. Host webServer 精确路由

### 1.1 类型（`P/dsh-host-webserver/src/index.ts`）

- 路由：`WebRoute | WebResourceRoute`（`index.ts:117-143`）
  - `kind: "exact" | "prefix"`；`path: string`
  - `handler: (req: IncomingMessage, res: ServerResponse, peer?: PeerScope) => void | Promise<void>`（`:122`）
  - `auth?: WebAuthenticationRule`；**缺省 `required`**（注释 `:141`）
- 准入策略：`WebAuthPolicy = "anonymous" | "required" | "deny"`（`:95`）；`WebAuthenticationRule = WebAuthPolicy | ((request: WebAuthRequest) => WebAuthPolicy)`（`:108`）。
- `register(route: WebRoute | WebResourceRoute): () => void`（`:520-527`）；重复 `(kind,path)` 抛 `webserver: duplicate ... route`（`:523`）。
- 还有 `registerUpgrade(route)`（WebSocket，`:535`）、`registerFallback(handler)`（`:552`）、`getOrigin()`（`:505`）。
- 生命周期事件：`webserver/authorize`（bail，`:60`）、`webserver/request`（waterfall，路由匹配前，`:68`）、`webserver/upgrade`（`:78`）。

### 1.2 最小注册（可复制，含 dispose）

```js
// host lib/index.js 的 apply(ctx) 内
ctx.inject(["webServer"], (child) => {
  child.effect(() => child.webServer.register({
    kind: "exact",
    path: "/dsh-advisor/api",
    auth: "required",                 // 默认值；Web 页面已登录 cookie 自带
    handler: (req, res) => { void serve(req, res) },
  }), "dsh-advisor:api-route")
})
```

- `ctx.inject(deps, callback)` 会以子插件方式等待服务就绪；服务变更时回调重跑（`P/cordis/src/registry.ts:168-176`）。webServer 不存在时不会阻断插件加载。
- `webServer.register` 返回 `() => void`；放进 `child.effect(...)` 后插件卸载/服务消失自动撤销。直接保存 disposer 手动调用也可。
- 真实工作插件同写法：`dsh-context-saver/lib/index.js:246-257`（`auth: "required"`）。
- 注意：**参考骨架 host-reference 里没有任何 `webServer.register` 调用**，只有 `makeApiHandler` 与 `assertSameOrigin`；接线时必须自己补上上面这段。

### 1.3 auth 的真实语义

- `required`：必须有一个有效登录 Peer（Web 端登录 cookie）。`anonymous`：不要求 Peer，但仍会经过 `webserver/authorize` 上的同源/Host 信任栅栏（`P/dsh-client-connection/README.zh.md:49`：对匹配到的 `anonymous` 与 `required` 路由，Connection 在凭据验证前执行 `src/api-request-trust.ts`；拒绝 `sec-fetch-site: cross-site`、Origin/Host 不一致）。`deny`：一律拒绝。
- 结论：0.3.0 **不再是无内建鉴权**。`P/dsh-host-webserver/README.zh.md:63,67` 说明 register/registerUpgrade 返回 disposer，`webserver/authorize` 是「first decision wins」的 bail 事件。
- 自定义 `assertSameOrigin`（Host 白名单 + Origin/Host 同源 + `x-dsh-advisor-client: 1` 自定义头）仍可作为纵深防御，但应设 `auth: "required"` 而非 `anonymous`。
- `assertSameOrigin` 只对 POST 调用（`host-reference.mjs:945-946`）；GET 与 SSE 分支（`:928-943`）不校验任何头。如果路由用 `anonymous`，GET 读接口可被跨站读取；`required` 可挡住。

### 1.4 SSE 能用

`WebRoute.handler` 持有完整 `IncomingMessage/ServerResponse`，注释明确要求「必须自己结束响应，可以保持打开（例如 text/event-stream）」（`index.ts:118-122`）。SSE 写法：

```js
handler: async (req, res) => {
  const url = new URL(req.url, "http://local")
  if (req.method !== "GET" || url.searchParams.get("stream") !== "1") {
    res.writeHead(405, { "content-type": "application/json" }); res.end('{"error":"method"}'); return
  }
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    "connection": "keep-alive",
    "x-accel-buffering": "no",
  })
  res.flushHeaders?.()
  const send = (event, data) => res.write("event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n")
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000)
  const unsubscribe = bus.subscribe((msg) => send("change", msg))
  res.on("close", () => { clearInterval(heartbeat); unsubscribe() })
  send("snapshot", snapshot())
}
```

- 浏览器 `EventSource` 不能带自定义请求头（`x-dsh-advisor-client`），只能带同源 cookie；所以 SSE 端点靠 `auth: "required"` + 服务端 `webserver/authorize` 栅栏即可，别让 SSE 分支依赖自定义头。参考客户端 `client-reference.js:43-44` 用 `EventSource("/dsh-advisor/api?stream=1")` 且只监听 `onmessage`，所以服务端必须发**未命名**事件（`data: ...\n\n`）或客户端改用 `addEventListener("change", ...)`。
- 反向代理/桌面壳一般不缓冲本地响应；`res.write` 即可，无需 `res.flush`。每条连接记得在 `close` 清理定时器与订阅，否则插件卸载后泄漏。
- 若不想处理 SSE 的长连接，POST + 8s 轮询也完全可行（参考客户端已内置降级）。

---

## 2. ctx.tools：注册、执行、限制

### 2.1 ToolDefinition 精确形状（`P/dsh-tools/src/contracts.ts`）

- `extends ToolSchema`（`P/dsh-llm/src/types.ts:517-528`）：`{ name: string; description: string; parameters: Record<string, unknown> /* 原始 JSON Schema */; deferLoading?: true }`。
- `output: ToolOutputDefinition`（**必填**，`contracts.ts:19-26`）：
  - `schema: JsonSchemaNode` — 对 `execute` 返回的 canonical 值做校验的 JSON Schema；`{}` 表示不受约束（`defineTool` 的 `{type:"json"}` 编译后就是它，`dsh-tools/src/schema.ts:360-365`）。
  - `render(args, value): ContentBlock[]` — 把 canonical 值投影成模型可见内容；文本结果就是 `[{ type: "text", text }]`。
  - `presentationMeta?(args, value): JsonValue`。
- `execute(args: unknown, exec: ToolRunContext): Promise<unknown>`（`contracts.ts:57-70`）— 返回值是 **canonical JSON 值**，不是 ContentBlock；模型看到的文本来自 `output.render`。抛错会变成错误结果。
- 可选项：`timeoutMs?`（正数毫秒；由独立 policy 插件执行）、`host?: "bound"|"explicit"|"independent"`、`guidance?`、`isConcurrencySafe?(args): boolean`、`projectContent?`、`finalizeContent?`、`resolveHost?`。
- `exec: ToolRunContext extends ToolExecution`（`contracts.ts:249-280, 311-367`）：`callId`、`rootCallId`、`name`、`arguments`、`agent?: Agent`（agent loop 调用时必有）、`toolStep?`、`parent?`、`signal: AbortSignal`（必须转发）、`definition?`、`host?`、`token`、`deferContext(msg)`、`concludeTurn()`。**取当前会话/agent 用 `exec.agent`**；取取消用 `exec.signal`。

### 2.2 plain object 完全可以（零 @deepseek-ai 依赖方案）

```js
ctx.tools.register({
  name: "advisor_consult",
  description: "Ask the independent advisor model for a second opinion. Read-only advice; you decide.",
  parameters: {
    type: "object",
    properties: {
      focus: { type: "string", description: "Optional question to focus on." },
    },
    required: [],
    additionalProperties: false,
  },
  output: {
    schema: {
      type: "object",
      properties: { text: { type: "string" }, status: { type: "string" } },
      required: ["text", "status"],
      additionalProperties: false,
    },
    render: (_args, value) => [{ type: "text", text: value.text }],
  },
  async execute(args, exec) {
    if (exec.signal.aborted) throw new Error("aborted")
    const res = await runner.consult({ agent: exec.agent, focus: args.focus, signal: exec.signal })
    return { text: res.text, status: res.status }
  },
})
```

- 源码级依据：ship 内确有原始对象直接注册，`P/dsh-subagent/src/structured.ts:84-109`（自建 `output`、`execute` 内自己用 `validateJsonSchemaValue` 校验参数、`ToolArgsError` 报错）。plain object **不会**自动校验参数（校验是 `defineTool` 做的），所以参数若不可信请在 execute 内自查。
- 参数 schema 必须是真 JSON Schema（`{type:"object", properties, ...}`）；`{type:"json"}` 只属于 `defineTool` 的 DSL。
- 若返回结构固定，`output.schema` 请给严格 object（如上面）；若变化大，用 `{}`。

### 2.3 备选：`defineTool`（要 import `@deepseek-ai/dsh-tools`）

```js
import { defineTool } from "@deepseek-ai/dsh-tools"
ctx.tools.register(defineTool({
  name: "advisor_consult",
  description: "...",
  parameters: { focus: { type: "string", description: "..." } },  // per-property DSL，required: true 写在属性上
  output: { schema: { type: "json" }, render: (_args, value) => [{ type: "text", text: value.text }] },
  execute: async (args, exec) => ({ text: await consult(args.focus, exec.signal) }),
}))
```

- `P/dsh-tools/src/schema.ts:559-609`：`defineTool` 把 `parameters` 的 per-property DSL 编译成隐式 object-rooted JSON Schema（`:450-459`），把 `output.schema` 的 `{type:"json"}` 编译成无约束（`:439-443`），并在调用用户 execute 前校验参数。
- `DefineToolOptions`（`:484-520`）：`name, description, parameters, output{schema,render,presentationMeta?}, deferLoading?, timeoutMs?, host?, guidance?, isConcurrencySafe?, execute(args: InferArgs<S>, exec: ToolRunContext): Promise<InferValue<O>>`。
- 真实用法：`dsh-context-saver/lib/index.js:537-560`；声明依赖写法 `dsh-context-saver/package.json:52-58`（`peerDependencies` 含 `@deepseek-ai/dsh-tools`、`dsh-llm`）。当前 `examples/package.template.json` **没有** `dependencies/peerDependencies`，若走 import 路线要补齐；走 2.2 的 plain object 则不需要任何 `@deepseek-ai/*` import。

### 2.4 ToolsService 其余公开方法（`P/dsh-tools/src/index.ts`）

- `register(tool): () => void`（`:168-198`）— disposer；在 `agent.ctx.tools.register` 上注册则是 agent 作用域工具，随 agent 释放；全局 `ctx.tools.register` 对所有 agent 可见。
- `restrict(filter: ToolRestriction): () => void`（`:273-296`）：
  - `ToolRestriction = { allow?: readonly string[]; deny?: readonly string[] }`（`contracts.ts:502-507`）。
  - **只允许 scoped context（`agent.ctx`）调用**；全局 ctx 调用抛错（`:274-277`）。空 filter 抛错（`:280-282`）；不能包含保留名 `run_code`（`:287-289`）；`allow` 里的名字必须是继承可见的工具，否则抛错（`:290-294`）；`deny` 接受未知名字。返回 lift disposer。
  - 语义：inherited 工具被限制，规则跨 scope 链取交集；**本 scope 自己注册的工具与 inclusion 永远可见**（`:263-268`）。因此「顾问工具不给主模型」应建一个子/代理 scope 或在需要的 scope 上 `deny:["advisor_consult"]`，不要指望在 `agent.ctx` 上 deny 自己注册的工具。
- `get(name: string, scope?: ScopeKey): ToolDefinition | undefined`、`getAll(scope?: ScopeKey): readonly ToolDefinition[]`（`:373-389`）— `scope` 是查看作用域（传 `agent` 本身，即 `scopeOf(agent.ctx)` 的 key）；省略=未设作用域的根。
- **`names()` 是 private（`:329`），0.3.0-rc.5 不存在公开的 `tools.names()`**。要列可见工具用 `getAll(agent).map(t => t.name)`；要探测某个工具是否存在用 `get(name)`。
- 其它：`include(registry)`、`setRoot/setHosts`、`guard/checkGuards` 属于基建，插件一般不用。

---

## 3. systemPrompt.section

### 3.1 签名（`P/dsh-system-prompt/src/index.ts`）

- `section(section: PromptSection): () => void`（`:550-569`）。
- `PromptSection`（`:66-101`）：
  - `name: string` — 逻辑来源名；**同 scope 最新注册胜出，最近 scope 胜出**（`:67-68`）。
  - `order: number` — 必须有限数字（`:551-553`），升序拼接，同 order 按 name 的 code-unit 排序（`:69-72`）。
  - `text: string | ((context: AssembleContext) => string)`（`:80`）。
  - `interpolate?: boolean` — 默认 true，会把 `{{var}}` 插值；写包含花括号的文本时设 `false`（`:81-82`）。
  - `complete?: boolean`（`:91`）— 设为 true 时本段成为唯一系统提示（仍跑协作 waterfall）；**最多一个生效**，否则 assembly 失败。顾问插件不要用。
  - `replacement?: string`、`retirement?: string`（`:93-100`）— 段落变更/撤销时的会话内通知；不设置也可。
- 返回**精确的 disposer**（`=> void`）。注册归属调用时的 context：`this.layers.effect(this.ctx, ...)`（`:559`）。
- `getSectionOrder(name: PromptSectionOrderName): number`（`:576-578`）只接受内置放置名；自定义段落直接给数字 order。

### 3.2 注册位置：两者都行，作用域不同

```js
// (a) 对单个 agent 生效：写在 agent 作用域 context 上，随 agent 释放
const dispose = agent.ctx.systemPrompt.section({
  name: "advisor:consultant-led",
  order: 120,
  interpolate: false,
  text: guidance, // string 或 (assembleContext) => string
})

// (b) 全局：对所有 agent 生效，随插件释放
const disposeGlobal = ctx.systemPrompt.section({ name: "advisor:policy", order: 110, text: "..." })
```

- 源码：`agent.ctx` 是 `createScope(loopCtx, this).ctx`（`P/dsh-agent-loop/src/agent.ts:145-147`）；`section()` 用 `this.ctx` 决定注册层。所以 **`agent.ctx.systemPrompt.section` 有效且是 agent 级**；`ctx.systemPrompt.section` 是全局。
- 参考骨架 `host-reference.mjs:700` / `:828` 用 `sec.call(agent.ctx.systemPrompt, ...)` / `agent.ctx.systemPrompt.section(...)`，语义正确（`call` 只是为了保留 this，可直接 `agent.ctx.systemPrompt.section(...)`）。
- 注意：agent 作用域段落只在那个 agent 的 `ctx` 有效；agent 销毁时自动撤销。已有 agent 需在 `agent/created` 或插件加载时用 `ctx.get("agents").list()` 补齐（参考 `:642-645` 做法正确）。
- 每个 section 是独立注册；重复对同一 agent 注册同名会以最新为准，旧 disposer 仍应保留来撤销。

---

## 4. ctx.commands

### 4.1 签名（`P/dsh-commands/src/index.ts`、`types.ts`）

- `ctx.commands.register(definition: CommandDefinition): () => void`（`index.ts:285-292`）— 成功返回精确 disposer；**不返回结果对象/文本**，结果由 handler 返回，UI 渲染并由 registry 记录 `command/run`、`command/done` 事件。
- `CommandDefinition`（`index.ts:61-78`）：`definitionId?: CommandDefinitionId`（branded string，运行时普通字符串可用）、`name: string`（小写、无前导 `/`）、`description: string`、`input?: { hint: string; attachments?: boolean }`、`recordInput?: boolean`（默认 true）、`handler(invocation: CommandInvocation): CommandResult | Promise<CommandResult>`。
- `CommandInvocation`（`index.ts:41-58`）：`commandId`、`agent: Agent`（收到命令的 agent）、`rawInput: string`（命令名之后的精确文本，含分隔空白）、`attachments: readonly (ImageBlock|FileBlock)[]`、`signal: AbortSignal`。
- `CommandResult`（`types.ts:34-41`）：`{ kind: "success"; text?: string; sourceEventSeq?: SessionSeq } | { kind: "error"; text: string }`。
- handler 抛错/中止会归一为 `kind: "error"` 的 `command/done`（`index.ts:336-338, 434+`），不会让 UI 悬挂。命令不发送给模型（`index.ts:332-333`）。

### 4.2 最小示例与可用性探测

```js
const commands = ctx.get("commands") // 未加载 → undefined，不抛错（ctx.get 语义见 cordis docs/context.zh.md:243-265）
if (commands) {
  const dispose = commands.register({
    definitionId: "dsh-advisor",
    name: "advisor",
    description: "Control the advisor (on | off | status)",
    input: { hint: "on | off | status" },
    handler: async (inv) => {
      const verb = inv.rawInput.trim()
      if (verb === "off") return { kind: "success", text: "Advisor off" }
      return { kind: "error", text: "Usage: /advisor on|off|status" }
    },
  })
}
// 或者让子插件等 commands 就绪：
ctx.inject(["commands"], (child) => { child.commands.register(/* ... */) })
```

- 全局注册用 `ctx.commands.register(...)`；agent 级注册用 `agent.ctx.commands.register(...)`（按 scope 遮蔽全局）。
- 查询：`commands.list(agent): readonly CommandDescriptor[]`（`{definitionId?, name, description, input?}`，按名排序，`index.ts:309-320`）；`commands.find(agent, name): CommandDefinition | undefined`（`:322-330`）。`commands.execute(agent, line, submittedAttachments, signal)` 供执行栈使用，插件一般无需调用。
- 真实工作示例：`P/dsh-session-log-export/src/index.ts:81-88`（`ctx.effect(() => ctx.commands.register({...}))`，handler 返回 `{kind:"error", text}`）。

---

## 5. llm.stream 与模型目录

### 5.1 `GenerateOptions` 精确字段（`P/dsh-llm/src/types.ts:564-606`）

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `provider` | `string`（必填） | 注册的 provider route，如 `"deepseek"` |
| `model` | `string`（必填） | 该 provider 的模型 id |
| `messages` | `RequestMessage[]`（必填） | `Message \| RequestUserInput`；手工 one-shot 可写 `{ role:"user", content:[{type:"text",text}] }`（**无 id/source**，`types.ts:531-539`）|
| `system?` | `string` | 一次性调用的系统提示文本；由 loop 构造的请求不用它（系统提示在 messages 首条 system 里）|
| `tools?` | `ToolSchema[]` | 工具声明；顾问旁路调用不传 |
| `toolHistory?` | `ToolHistory` | loop 用；可忽略 |
| `temperature?` | `number` | |
| `maxTokens?` | `number` | **输出上限字段名是 maxTokens**，没有 maxOutputTokens |
| `stop?` | `string[]` | |
| `reasoningEffort?` | `ReasoningEffortId` | branded string；取值来自 `resolveModelInfo().reasoning.efforts[].id` |
| `signal?` | `AbortSignal` | 取消/超时 |
| `sessionId?` | branded SessionId | 旁路调用不传（避免混入主会话计量）|
| `purpose?` | `LlmRequestPurpose`（可扩展的 key）| 辅助调用分类；不传为普通请求 |

### 5.2 最小流式调用

```js
let text = "", usage = null, truncated = false
const stream = ctx.llm.stream({
  provider, model, system,
  messages: [{ role: "user", content: [{ type: "text", text: prompt }] }],
  maxTokens,
  ...(reasoningEffort ? { reasoningEffort } : {}),
  signal: controller.signal,
})
for await (const chunk of stream) {
  if (chunk.type === "text-delta") text += chunk.text
  else if (chunk.type === "reasoning-delta") { /* 可忽略或单独累计 */ }
  else if (chunk.type === "usage") usage = chunk.usage
  else if (chunk.type === "finish") {
    const r = chunk.reason
    if (r.kind === "max-tokens") truncated = true
    else if (r.kind === "error" || r.kind === "aborted") {
      const code = r.failure?.code, msg = r.failure?.message
    }
  }
}
```

- `StreamChunk`（`types.ts:496-508`）：`block-start{index,blockType}`、`text-delta{index,text}`、`reasoning-delta{index,text}`、`tool-call-delta{index,id,name?,argumentsDelta}`、`block-end{index,block}`、`usage{usage}`、`finish{reason,replayState?}`。
- `FinishReason`（`:163-169`）：`stop`、`tool-calls`、`max-tokens`、`aborted{failure}`、`error{failure}`。**没有 `length`/`max_tokens`**。参考 `host-reference.mjs:498` 兼容写法的 `"length"`、`"max_tokens"` 是死分支（`"max-tokens"` 会命中，无害）。
- `TokenUsage`（`:182-196`）：`inputTokens`、`outputTokens`、`totalTokens?`、`cacheReadTokens?`、`cacheWriteTokens?`、`reasoningTokens?`。
- 失败语义（`P/dsh-llm/src/index.ts:1155-1191`）：adapter 抛错被归一为**末端 finish chunk**（`kind:"error"` 或 `"aborted"` + `failure`）；middleware/嵌套调用/消费者抛错仍直接 throw。所以 for-await 外层仍需 try/catch，并同时检查 finish。

### 5.3 `llm/stream` 是 waterfall，必须注意

- 事件声明：`P/dsh-llm/src/index.ts:65-79`
  `"llm/stream"(this: LlmRuntime, options: GenerateOptions, next: () => AsyncIterable<StreamChunk>): AsyncIterable<StreamChunk>`
- 每次 `ctx.llm.stream(options)` 都会走 `ctx.waterfall(this, "llm/stream", options, () => adapterStream(...))`（`:1165-1179`）。监听器可以路由/重试/回放，或返回自己的 chunk 流短路。
- 监听器必须返回 `AsyncIterable<StreamChunk>`；不调用 `next()` 等于吞掉原请求（在你自己拦截的场合才可以）。
- **loop 构造的请求 `options` 被 deep-freeze**（注释 `:70-73`）：监听器只能读，不能改写（改写抛错）；手工请求（如顾问旁路）没有标记，但调用方在流 settle 前自己保持 options 不变。
- 全局 `ctx.on("llm/stream", listener)` 会拦截所有 agent 的调用（含顾问自己的嵌套调用，注意递归）；只有明确要做路由/重放/记账才挂。disposer 随 ctx 释放。
- 顾问旁路调用直接 `ctx.llm.stream(...)` 即可，不要传 `sessionId`，不传 `tools`。若需要标识用途可声明 `purpose`（`LlmRequestPurposeMap` 可被包扩展）。

### 5.4 模型目录：真实形态

- `ctx.llm.listProviders(): LlmProviderInfo[]` — **同步**；`LlmProviderInfo = { id: string; name: string }`（`index.ts:460-467`；`types.ts:230-235`）。
- `ctx.llm.listModels(provider: string): Promise<LlmModelInfo[]>`（`index.ts:693-712`）— `LlmModelInfo = { provider: string; id: string; name: string; description?: string; inputModalities?: readonly ModelModality[]; badge?: LlmModelBadge }`（`types.ts:369-385`）。目录成员资格仅作提示，核心路由不校验（`:694-696`）；单个 provider 的目录失败会抛错，要按 provider try/catch。
- `ctx.llm.resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo>`（`index.ts:746-761`）— 在 `LlmModelInfo` 基础上追加：`context?: { contextWindow: number }`、`defaultMaxTokens?: number`、`reasoning?: { efforts: {id,name,description?}[]; defaultEffort? }`、`systemPromptUpdate?`、`toolUpdate?`（`types.ts:388-391, 414-432, 454-465`）。
- `ctx.llm.isModelInCatalog(provider, model): Promise<boolean>`（`:741`，内部用 listModels）。
- 高层可选接口：`ctx.get("modelController")?.catalog()`（`P/dsh-api-settings-controller/src/models.ts:100-105, 141-146`）返回 `Promise<ModelCatalog>`：`{ default: {provider,model,reasoningEffort?}, routableProviders: string[], groups: [{ id, name, models: [{ id, name, description?, reasoning?: {efforts, defaultEffort?}, badge? }] }], failures: [{ id, name, message }] }`（`models.ts:20-72`；`types.ts:87-93`）。它由 settings-controller 包提供（可能不在精简 profile），**不是** core llm 的保证；参考 `host-reference.mjs:183` 的软探测写法合理。
- **只向浏览器暴露白名单字段**：`provider: {id, name}`、`model: {id, name, description?, inputModalities?}`、`reasoning: {efforts:[{id,name,description?}], defaultEffort?}`、`contextWindow`、`defaultMaxTokens`。不要返回 adapter 配置、凭据引用、baseURL、headers 或 `listConfigurableProviders` 的任何内容。参考骨架 `CatalogService` 只映射 id/name/description/上下文/推理档，方向正确。

---

## 6. `agent/pre-step` waterfall

### 6.1 事件与 payload（`P/dsh-agent/src/runtime-types.ts:339-351`）

```ts
"agent/pre-step"(this: Scoped<Agent>, payload: {
  agent: Agent
  messages: UserMessage[]          // 本步已从 inbox claim 出来、即将进入 step 的消息
  turn: number
  step: number
  signal: AbortSignal
  modelSelection: Readonly<ModelSelection>   // 本步开始时固定的选择，重试间保持
}, next: () => Promise<PreStepDecision>): Promise<PreStepDecision>   // @mode waterfall
```

- `agent` 字段在声明里存在；dispatch 侧由 `agentEvents` 的 fused payload 注入（`dsh-agent/src/dispatch.ts:107-118`），loop 调用点只传 `{messages, turn, step, signal, modelSelection}`（`dsh-agent-loop/src/agent.ts:298-309`）。监听器里用 `payload.agent` 或闭包里的 `agent` 都行。
- **`agent.ctx.on("agent/pre-step", fn)` 有效**：`agent.ctx` 是 `createScope(loopCtx, this)` 的 ctx（`agent.ts:145-147`）；事件按 scope 过滤，挂在 `agent.ctx` 上的监听器只收到该 agent 的 pre-step（声明注释 `runtime-types.ts:348`；`dispatch.ts:94-107`）。挂在全局 `ctx` 上则收到所有 agent，需看 `payload.agent`。
- `next()` 的默认 decision（`agent.ts:300-307`）：`{ kind: "enter", messages: context === undefined ? claimed : [...claimed, context] }` — 即保留当前消息（必要时追加运行时上下文消息）。**调用 `next()` 就是「不拦截」**。

### 6.2 `PreStepDecision` 精确形状（`runtime-types.ts:138-146`）

```ts
type PreStepDecision =
  | { kind: "reject" }
  | { kind: "enter"; messages: UserMessage[]; startsRequestSeries?: true }
```

- 只有这两个分支；`enter.messages` 必须是 `UserMessage[]`；`startsRequestSeries?: true` 表示在此步消息前开启新的模型消息序列（正常不用）。
- waterfall 可串联多个 listener；返回必须是一个 `PreStepDecision`（async 返回 Promise），不能返回 undefined。

### 6.3 最小示例（失败放行）

```js
const dispose = agent.ctx.on("agent/pre-step", async (payload, next) => {
  const decision = await next()
  if (decision.kind !== "enter") return decision
  try {
    const advice = await runner.consult({ agent: payload.agent, mode: "step", signal: payload.signal })
    if (!advice || !advice.text) return decision
    const msg = createUserMessage({
      content: [{ type: "text", text: wrapAdvisorContext(advice) }],
      source: { kind: "dsh-advisor", trigger: "step" },
    })
    return { ...decision, messages: [...decision.messages, msg] }
  } catch {
    return decision            // 顾问失败/超时绝不阻断主循环
  }
})
```

- 参考骨架 `host-reference.mjs:729-731` 的注册方式与上面的模式在 0.3.0-rc.5 正确；建议始终把异常吞掉并回退到 `next()`/`decision`。
- 在 pre-step 里调用 `ctx.llm.stream` 会走 `llm/stream` waterfall；超时要通过 `payload.signal` 或自己的 AbortController 取消，否则会拖住主 step。

---

## 7. Agent 模型与消息投递

### 7.1 获取 Agent 实例

- Host 侧：`ctx.get("agents")` → `AgentRegistry`（`P/dsh-agent/src/index.ts:33` 声明 `Context.agents`；类实现在同文件）。
  - `get(id: SessionId): Agent | undefined`（`:643-650`）— **id 就是会话 id**（agent 与 session 共用）。
  - `list(): Agent[]`（`:652-658`）— 所有在线 agent 的新数组（按注册顺序）。
  - 另有 `register/remove/setFactory/currentInitiator/turnBoundaryOf`（给工厂用，插件不要碰 `register`）。
- 事件：`agent/created` payload `{ agent, source: "startup"|"resume"|"clear"|"compact", signal? }`（`runtime-types.ts:291`）；`agent/disposed` payload `{ agent }`（`:300`，在 scoped 注册撤销之后、session 解绑之前发出）。插件热加载时先用 `agents.list()` 扫一遍已在线的 agent（参考 `:642-645` 的做法对）。
- Agent 上有用的只读字段（`runtime-types.ts:189-203`）：`id`（SessionId）、`session`、`options: AgentOptions`、`model: Model`、`inbox: Inbox`、`status: "idle"|"running"`、`ctx`（agent 作用域）。

### 7.2 `agent.model` 与 `agent.options`

```ts
interface ModelSelection { provider: string; model: string; reasoningEffort?: ReasoningEffortId }
interface AgentOptions { provider?: string; model?: string; reasoningEffort?: ReasoningEffortId; maxTokens?: number }
interface Model {
  current(): Readonly<ModelSelection> | undefined   // 纯读：recorded > 最近一次请求 > 活的 options
  select(selection: Readonly<ModelSelection>): void // 记录到 session 日志，影响后续 step
}
```

（`runtime-types.ts:32-42, 53-72`；`types.ts:79-86`；`agent.ts:148` 构造 `this.model = new AgentModel(...)`，`:291-294` step 开始时 `this.model.current()`，无选择时抛 `has no provider/model ...`。）

- `current()` 的优先级：**已记录的 selection > 最后一次请求的 header > `agent.options`**（`:56-58`）；返回 detached 对象。可能返回 `undefined`（options 也没给全时）。
- `select(selection)` 用**完整三元组**替换下一步的选择；**省略 `reasoningEffort` = 走 adapter 默认，不会继承上一次的 effort**（`:64-65`）。相等选择 no-op；仅 options 兜底时**总是记录**。它会追加 session 持久事件，调用方自行校验模型可用性/能力。
- **切回原模型**：进入前 `const prev = agent.model.current()`，存 `{provider, model, ...(prev.reasoningEffort ? {reasoningEffort: prev.reasoningEffort} : {})}`；退出时 `if (prev) agent.model.select(prev)`。若不想改动主模型，只用旁路 `ctx.llm.stream` 咨询即可，无需 select。
- **不要走 `agent/request` 改模型**：该事件在 0.3.0-rc.5 已标记 deprecated（`runtime-types.ts:362-366`），payload 是 `{agent,turn,step,signal}`（没有 config 参数），返回 `LlmCallConfig`；若返回的 provider/model/reasoningEffort 与 step 固定的 `modelSelection` 不同，`agent.ts:617-622` **直接抛错** `use agent.model.select() before step preparation`。参考 `host-reference.mjs:818-823` 的 0.2.0 fallback（`_cfg` 参数 + 返回 `{...base,...target}`）在 0.3.0-rc.5 已失效，应只在 `typeof agent.model?.select !== "function"` 的旧版才走，或者直接删掉。
- `agent.options` 只是路由兜底与输出控制（`AgentOptions`），不是持久选择的真相；用 `agent.model.current()` 读、`select()` 写。

### 7.3 followup / steer / inject / send（`runtime-types.ts:234-271`）

| 方法 | 签名 | 语义 |
| --- | --- | --- |
| `followup` | `(message: UserMessage) => void` | 排一个普通后续 turn 并唤醒 driver；该消息是该 turn 唯一的普通消息 |
| `steer` | `(message: UserMessage) => void` | 最近一个 step 边界消费；空闲时启动一个 turn |
| `inject` | `(message: UserMessage) => void` | 仅作为 next pre-step 的模型可见上下文，**不唤醒**；空闲时会一直挂起直到别的输入唤醒 |
| `send` | `(message: UserMessage, target: "next-turn" \| "next-step", wakeup: boolean) => void` | 低层路由；`send(msg,"next-turn",true)` 等价 followup，`send(msg,"next-step",true)` 等价 steer，`send(msg,"next-step",false)` 等价 inject |

- 读/改 inbox：`agent.inbox.nextTurn`、`nextStep`、`clear()`、`append(target,msg)`、`prepend(target,msg)`、`replace(id,msg)`、`remove` 等（`runtime-types.ts:74-127`）。
- **`UserMessage` 构造**（`P/dsh-llm/src/message.ts:163-189, 246-278`）：
  - 最小合法：`{ id: string, role: "user", content: readonly ContentBlock[], source: MessageSource }`；文本块 `{ type: "text", text: string }`。
  - 推荐：`import { createUserMessage } from "@deepseek-ai/dsh-llm"`（根导出见 `dsh-llm/src/index.ts:51-54`；或 `@deepseek-ai/dsh-llm/message`）→ `createUserMessage({ content: [{type:"text", text}], source: { kind: "dsh-advisor", trigger: "step" } })`，它自动生成 **UUID** 的 `id`、加 `role:"user"`，并 `deepFreeze(structuredClone(...))`。
  - 不 import 也能手写：`{ id: randomUUID(), role: "user", content: [{ type: "text", text }], source: { kind: "dsh-advisor", trigger } }`（参考 `host-reference.mjs:577-591` 就是这样）。运行态要求 `id` 是**字符串**（`dsh-agent-loop/src/inbox.ts:19-21` 的持久化 schema 只校验 string），且**同一时刻 pending 队列里 id 不能重复**（`inbox.ts:51-56` 抛 `message "..." is already pending`）；每次新消息重新生成 UUID，别复用已 claim 的消息对象。
  - **自定义 `source.kind` 合法**：`MessageSourceMap` 是 merge-extensible 的 sum type，「each producer declares its own kind in its own module; there is no shared catch-all plugin kind」；user 消息可携带任意 producer 的 kind，消费者遇到未知 kind 会 fall through（`message.ts:128-140`）。想被 TS 社区识别可在自己包内 `declare module "@deepseek-ai/dsh-llm/message" { interface MessageSourceMap { "dsh-advisor": { kind: "dsh-advisor"; trigger?: string } } }`（仅类型层；运行时额外字段如 `trigger` 也会随日志保存）。
  - UI 副作用：未知 source.kind 的 user 消息在会话界面里可能呈现为普通用户消息或上下文；若要避免污染主对话显示，优先用 `inject`（不开启新 turn）或由 pre-step 追加的上下文消息进入；这一点属 UI 行为，未在本次调查中实测。

---

## 8. Client（浏览器插件）

### 8.1 `window.__ModuleLoader__.load` 的 factory 返回形状

```js
window.__ModuleLoader__.load({
  id: "dsh-advisor",            // 必须等于 package.json 的 name（见 dsh-nico/lib/client.js:1-3）
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    // const React = require("react")   // 运行时只保证 react 等内建模块可 require
    function apply(ctx) { /* 注册 slots */ }
    exports.name = "dsh-advisor"
    exports.apply = apply
    exports.inject = ["slots"]      // Cordis 服务名：等这些服务就绪后 apply
    return module.exports
  },
})
```

- 依据：`P/dsh-package-manifest/src/client-module.ts:49-70` 的 `DshClientModuleManifest = { id, chunk?, deps?, factory, meta?, provides? }`；`dsh-client-modules/src/client/manifest.ts:450-457` 的 loader facade。真实工作插件 `dsh-nico/lib/client.js:1-4, 494-497`：`id` 与包名一致，factory 返回 `module.exports`，挂 `exports.apply`、`exports.inject`（`["slots","remote","remote.models","configForms"]`）。
- 两层 inject 不是一回事：**`package.json` 的 `dsh.client.inject` 是包 id 列表**（客户端模块图的包级依赖，如 dsh-nico 的 `["@deepseek-ai/dsh-client-ui-settings","@deepseek-ai/dsh-api-remotes"]`，`dsh-nico/package.json`），**`exports.inject` 是 Cordis 服务名列表**。参考 `examples/package.template.json:27-30` 的 `dsh.client.inject: []` + `exports.inject = []` 会带来竞态：`apply` 里 `ctx.get("slots")` 若此刻还没就绪就 `return`，之后 slots 就绪也不会重跑。改成 `exports.inject = ["slots"]`（需要 settings 的 remote 等再加），或者用 `ctx.inject(["slots"], (child) => { ... })` 包住注册即可（`ctx.inject` 语义见 `P/cordis/src/registry.ts:168-176`）。

### 8.2 `ctx.slots.register` / `ctx.slots.inject`

- `register(options, component): () => void`（`P/dsh-client-ui-slots/src/client/index.ts:1268-1389`）：
  - options（`ErasedOptions`，`:936-954`）：`name`（必填）、`id?`、`key?`、`order?`、`priority?`、`label?: string | (() => string)`、`select?`、`children?`、`store?`、`locale?`、`inject?: (...args) => Record<string, unknown>`、`registrant?`、`module?`。
  - 硬约束：slot 必须已声明，否则抛 `slot "..." is not declared`（`:1270-1272`）；`list` 类 slot **必须给 `id`**（`:1294-1300`）；`keyed` 必须 `key`；`single` 同 priority 重复会抛错。`order` 影响 list 顺序（`priority` 先，再 `order`，`:1353-1361`）。
  - **返回 `() => void` disposer**（`:1383-1388`），幂等。
  - 真实用法：`dsh-nico/lib/client.js:450-455` 包在 `ctx.effect(() => ctx.configForms.whileServed([NS], () => ctx.slots.inject("settings.section", () => ctx.slots.register({...}, Section))))` 里。
- `slots.inject(key, callback): () => void`（`P/dsh-client-ui-renderer/src/client/registry.ts:201-228`）：
  - `key` 是 SlotMap 已声明的 slot 名；`callback` 返回一个 disposer 或 disposer 的 iterable；返回**幂等 disposer**（撤销等待与已激活的贡献）。
  - **语义**：slot 已声明则同步执行 `callback`；尚未声明则等待，待声明者 `register()` 提交后执行；**declaration 折叠（重新声明）时先 dispose 旧 effect，再重新执行 callback**；controller 归属调用者 fiber，插件卸载会取消等待并移除贡献（`:214-228`）。
  - 因此 `slots.inject(name, () => slots.register(...))` 是跨版本稳妥写法：只对「确实存在的 slot」注册，且在 slot 重新声明后自动重注册。参考 `client-reference.js:316-340` 正是此模式。

### 8.3 `conversation.composer.dock` 的 scope 与注入 props

- 声明：`P/dsh-client-ui-conversation/src/client/contract/slots.ts:319` — `"conversation.composer.dock": { kind: "list", scope: "session" }`；调用点 `dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx:604`：`renderSlot("conversation.composer.dock", {})` — owner props 为空对象。
- session scope 的注册项，`inject` 工厂收到 **`(sessionId, actions?)`**：`runInject` 按 declaration 位置传参，第一个是 `binding.key`（即 sessionId），若声明了 store 则第二个是 baked actions（`dsh-client-ui-renderer/src/client/scoped-slots.tsx:194-207`）。
- 组件 props = owner props（`{}`）+ session standard kit + 你的 inject 返回值 + 公共 slot inject。**session 作用域的组件直接自带 `sessionId`**（`SessionStandardProps` 由 ui-session 包合并进来，`dsh-client-ui-slots/src/client/index.ts:221-249`；`scoped-slots.tsx:741-749` 的 `SessionEntry` 把 standard 与 injected 一起传入）。所以 `inject: (sessionId) => ({ sessionId, ... })` 可用但多余；可以只用 `inject` 提供额外函数/数据，组件仍然能拿到 `props.sessionId`。
- `inject` 返回对象里的 `hooks` 保留隔间会被转成 `use<Name>` 选择器 hooks，`keyedHooks` 类似；其余成员原样透传（`dsh-client-ui-slots/src/client/index.ts:618-629`）。
- 其它真实候选：`conversation.input.left`、`conversation.input.dock`（后者有 `owner: InputZone`，调用方会传 InputZone 的 owner props）均存在（`contract/slots.ts` 内同名声明，均 list / session）。参考把 `conversation.composer.dock` 放首位，它总是存在，所以级联会稳定选它。

### 8.4 `settings.section`

- 声明：`P/dsh-client-ui-settings/src/client/contract/slots.ts:80` — `"settings.section": { kind: "list", scope: "root", owner: SettingsSectionOwnerProps }`；owner props：`{ close: () => void }`（`:172-175`：关闭设置面板/返回打开来源）。
- 注册选项同 list 规则：`name: "settings.section"`, `id` 必填（唯一、稳定，如 `"dsh-advisor"`）, `order`（列表顺序）, `label: () => "顾问模式"`（`string | () => string`）。真实工作示例 `dsh-nico/lib/client.js:450-455`（`id:"nico", order:20, label:()=>"Nico 语音"`）。
- 组件拿到 `{ close }`（owner props）；如需额外数据，可用 `inject` 或直接闭包/fetch（参考的 AdvisorSettingsPage 走 fetch，无 inject）。

### 8.5 可用 CSS 变量

来自 `P/dsh-client-ui-theme/src/styles/design-platform.css`（`--dsw-alias-*`，值随主题切换；带 fallback 写 `var(--x, #hex)` 亦可）：

| 用途 | 真实变量（行号） |
| --- | --- |
| 页面底色 | `--dsw-alias-bg-base`（177）|
| 抬升层/卡片底 | `--dsw-alias-bg-layer-1`（182）|
| 边框 | `--dsw-alias-border-l2`（199）|
| 主文字/次文字/提示文字 | `--dsw-alias-label-primary`（262）/ `--dsw-alias-label-secondary`（263）/ `--dsw-alias-label-tertiary`（265）|
| 品牌主色 | `--dsw-alias-brand-primary`（206）|
| 主按钮填充 | `--dsw-alias-button-primary-fill`（218）|
| 状态色 | `--dsw-alias-state-error-primary`（291）/ `--dsw-alias-state-success-primary`（294）/ `--dsw-alias-state-warn-primary`（298）|

- **参考骨架 `client-reference.js:52-62` 用了三个不存在的变量**：`--dsw-alias-bg-elevated`（应为 `--dsw-alias-bg-layer-1`/`bg-layer-2` 或 `bg-base`）、`--dsw-alias-bg-hover`（真实名是 `--dsw-alias-interactive-bg-hover`）、`--dsw-alias-state-warning-primary`（真实名是 `--dsw-alias-state-warn-primary`）。它们会退回硬编码 hex，在深色主题下颜色不对。其余 `border-l2`、`label-*`、`brand-primary`、`state-error-primary` 均存在。
- 其它真实可用（同一文件）：`--dsw-alias-bg-layer-1/2/3`、`--dsw-alias-button-primary-fill` / `--dsw-alias-button-primary-hover`、`--dsw-alias-button-ghost-active-fill`、`--dsw-alias-border-l1..l4`、`--dsw-alias-interactive-bg-hover`、`--dsw-alias-label-*`。拿不准就带 fallback，或直接用已列出的主文字/边框/底色变量。

---

## 9. 其它坑：生命周期、日志、桌面/Web、热重载

### 9.1 `ctx.effect` 与 disposer 语义

- `ctx.effect(execute: () => SyncEffect, label?: string): Disposable<Promise<void>>`；异步/生成器形态返回 `AsyncDisposable<Promise<void>>`（`P/cordis/src/fiber.ts:443-445` 附近重载；类型定义 `:100-124`）。
- `execute` 返回：单个 disposer（`() => void | Promise<void>`）、disposer 的（异步）迭代器/生成器（逐个 yield 即注册）、或 disposer 的 Promise；**卸载时 disposers 逆序执行**（`:100-103, 107-123`）。
- 返回的 disposer 是**幂等**的、调用可能返回 Promise；同步清理直接调用不 await 也可以（参考里 `cleanup.add(d)` 后手动调用可行），但更好是直接 `ctx.effect(() => ctx.webServer.register(...))` 让 fiber 自动撤销。
- fiber 已释放时调用 `ctx.effect` 抛 `CordisError("INACTIVE_EFFECT")`（`:436-437`）；`execute` 返回非法形状抛 `TypeError("Invalid effect")`（`:425`）。因此热点路径/延迟回调里做注册要先确认作用域仍活着（`slots.inject` 已内含该保护）。
- 教程：`P/dsh/docs/cordis-tutorial/02-lifecycle-and-effects.zh.md`（apply/effect/卸载与 FAILED 状态）。

### 9.2 `ctx.on` 的返回值

- `ctx.on(event, listener, opts?)` 返回 disposer（内部 `this.ctx.fiber.effect(...)`，`P/cordis/src/events.ts:156` 等）；插件卸载自动移除；挂在 `agent.ctx` 上的随 agent 释放。返回值就是函数，`typeof d === "function"` 为真（参考的 `cleanup.add(d)` 可用）。
- 事件声明是 Cordis 类型扩展；0.3.0-rc.5 里 **`session/disposed` 存在**（`P/dsh-session/src/index.ts:61`：`(session: Session) => void`），`session/event` 签名是 `(session: Session, event: SessionEvent)`（`:75`），参考 `host-reference.mjs:620-639` 的用法与之一致。

### 9.3 `ctx.logger`

- Cordis 内建 logger 服务：可调用 `ctx.logger(name?) => Logger`，同时自身带 `error/info/warn/debug` 四个方法（`P/cordis/src/logger.ts:8, 11, 180-183`）。`ctx.logger.warn("...")`、`ctx.logger.info("...")` 直接用；`ctx.logger("dsh-advisor").warn(...)` 可带命名空间。
- 是 printf 风格 `(format, ...param)` 的 `LoggerMethod`（`:10-11`），不是 console 对象。不要依赖 `logger.level` 之类字段。

### 9.4 Web 路由在 desktop 与 web 都生效

- desktop：`P/dsh-desktop-host/lib/index.js:888-894` 用 `ctx.webServer.protocol + "//127.0.0.1:" + ctx.webServer.port + "/"` 作为页面 URL 并注入 index injections；当前会话 GUI `http://127.0.0.1:54483` 经 `lsof` 观察正是该 DeepSeek 进程监听的 `ctx.webServer`。页面同源 fetch `/dsh-advisor/api` 会命中你注册的路由，并带同源 cookie。
- web profile：同一个 `@deepseek-ai/dsh-host-webserver` 提供 `ctx.webServer`；路由同样注册。
- 所以只用 `ctx.webServer.register` + 相对路径 `fetch("/dsh-advisor/api")`，两端都工作；不要写死 host/port。`ctx.inject(["webServer"], ...)` 保证精简 profile 没该服务时插件仍能加载（只是没 UI）。

### 9.5 热重载/卸载

- Host 侧：Cordis 卸载插件 = dispose 它的 fiber → 按逆序执行所有 `ctx.effect` disposer、`ctx.on` 监听、`tools.register` / `commands.register` / `systemPrompt.section` / `webServer.register` 返回的 disposer、以及子 `ctx.inject` fiber（`P/cordis/src/fiber.ts:100-123`）。所以注册时用 `ctx.effect(...)` 或保留 disposer 很重要，否则重载后旧路由/旧工具残留或重复注册抛错。
- 内存态（`Map` 绑定、定时器、订阅）不随 Cordis 自动清除：插件对象被替换/重建时要在 dispose 回调里清掉定时器与订阅；若模块被重新 import，模块级单例也可能重建，因此**不能假设旧绑定还在**——重载后重新 `ctx.get("agents").list()` 并 `reconcile` 一次（参考 `:642-645`）。
- 客户端：Host 插件更新后，已打开页面的模块图受 `ClientReleaseGate` 门控——页面只在「连接的 Host release == 页面启动时的 release」时应用新图；不一致时「plugin updates pause until this page reloads」（`P/dsh-client-modules/src/client/release-change.ts:26-30, 64-75`）。所以更新/重装插件后要让 DSH 页面重新加载（刷新/重开窗口）才能看到新客户端代码。
- 本环境未做实际 unload/reload 实测，以上为源码级机制；模块缓存是否在同一进程重复 import 取决于宿主 loader，编好插件后先手动重载验证。

### 9.6 依赖与 engines

- `examples/package.template.json:18-21` 的 `engines.dsh: ">=0.2.0-0 <1.0.0-0"` 比实际核对的版本宽得多：本文只对 `0.3.0-rc.5` 负责。建议改成 `>=0.3.0-rc.5 <1.0.0-0`（或更大下限），别承诺未核对的 0.2.x。
- 若按 2.2 的 plain object + 自己 `randomUUID()` 构造消息，则保持零 `@deepseek-ai/*` import 可行；一旦 import `defineTool`、`createUserMessage`，需像 `dsh-context-saver/package.json:52-58` 那样声明 `peerDependencies`（`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-llm`，版本同 rc）。

---

## 10. 参考骨架勘误汇总（按严重度）

| # | 位置 | 问题 | 正确做法（0.3.0-rc.5） |
| --- | --- | --- | --- |
| 1 | `examples/host-reference.mjs` 全文 | **没有 webServer 路由注册**：只有 `makeApiHandler` 与 `assertSameOrigin` | 在 `apply(ctx)` 里按 §1.2 `ctx.inject(["webServer"], child => child.effect(() => child.webServer.register({...})))` |
| 2 | `host-reference.mjs:819-823` | 旧版 fallback 在 `agent.ctx.on("agent/request", async (_cfg, next) => ({...base, ...target}))`：0.3.0-rc.5 的 `agent/request` payload 是 `{agent,turn,step,signal}`（没有 config 参数），返回的是 `LlmCallConfig`；改 provider/model/reasoningEffort 会抛错（`agent.ts:617-622`） | 只用 `agent.model.select(target)`；仅在 `typeof agent.model?.select !== "function"` 时才走旧 fallback，或直接删除旧分支 |
| 3 | `host-reference.mjs:870` | 注释「0.2.0 webServer 无内建鉴权，必须自己做」在 0.3.0-rc.5 不准确 | `WebRoute.auth` 默认 `required`，且有 `webserver/authorize` 准入（含 Host/Origin 同源栅栏，`webserver/README 63,67`；connection README 49）；自定义头保留为纵深防御，路由设 `auth:"required"` |
| 4 | `host-reference.mjs:498` | `chunk.reason.kind === "length" \|\| "max-tokens" \|\| "max_tokens"`：0.3.0-rc.5 只有 `"max-tokens"` | 只判 `kind === "max-tokens"`；`"error"/"aborted"` 时读 `chunk.reason.failure?.code/message`（参考写法正确） |
| 5 | `host-reference.mjs:928-943` | GET 与 SSE 分支完全不校验 Origin/自定义头 | 若路由 `auth:"anonymous"` 则可被跨站读取；设 `auth:"required"`，或对 GET/SSE 也做 Host/Origin 检查 |
| 6 | `client-reference.js:54-60` | 3 个不存在的 CSS 变量：`--dsw-alias-bg-elevated`、`--dsw-alias-bg-hover`、`--dsw-alias-state-warning-primary` | 改用 `--dsw-alias-bg-layer-1`、`--dsw-alias-interactive-bg-hover`、`--dsw-alias-state-warn-primary`（见 §8.5） |
| 7 | `client-reference.js:353-354, 307-309` + `package.template.json:27-30` | `exports.inject = []` 且 `apply` 里 `ctx.get("slots")` 为 undefined 就 `return`：若 slots 晚于本插件 apply，则永久不注册（静默无 UI） | `exports.inject = ["slots"]`（需要时加 `"remote"` 等），或用 `ctx.inject(["slots"], child => ...)` 包住注册；并在 `package.json` 的 `dsh.client.inject` 声明包级依赖（参考 `dsh-nico/package.json`） |
| 8 | `client-reference.js:43-44` | `EventSource` 只设 `onmessage`，且不能带自定义头 | 服务端 SSE 发未命名事件（`data: ...\n\n`，与参考 `host-reference.mjs:932` 一致）；SSE 端点用 `auth:"required"` 而非自定义头；命名事件则客户端 `addEventListener` |
| 9 | `examples/package.template.json:18-21` | `engines.dsh` 声称覆盖 0.2.x；且无 `peerDependencies` | 只承诺 `>=0.3.0-rc.5 <1.0.0-0`；若 import `defineTool`/`createUserMessage`，补 `peerDependencies`（同 `dsh-context-saver/package.json:52-58`） |
| 10 | `dsh-nico/lib/client.js:447` 注释 | 说 slot 的 `inject` 选项「no longer exists」——与 0.3.0-rc.5 源码不符 | `ErasedOptions` 仍含 `inject`（`dsh-client-ui-slots/src/client/index.ts:936-954, 951`），渲染时 `runInject(entry, binding, actions)` 按 `(sessionId, actions?)` 调用（`scoped-slots.tsx:194-207`）。参考的 `inject: (sessionId) => ...` 可用 |

**不是错误但要注意**：`host-reference.mjs:577-591` 用 `randomUUID()` 手工构造 `UserMessage` 在运行时合法（inbox schema 只要求 string id，`inbox.ts:19-21`）；但与 `createUserMessage` 不同，它没有 `deepFreeze`，也不是 branded 类型。推荐 `createUserMessage`。`host-reference.mjs:729-731` 的 `agent.ctx.on("agent/pre-step", ...)`、`:620-639` 的 `session/event` 用法、`:642-645` 的 `agents.list()` 扫在线 agent 均正确。

---

## 11. 未验证项 / 边界

- 本次为只读源码核对：未把插件装进 profile、未向运行中的 desktop host 发 HTTP、未实际起 SSE、未热重载。所有示例是从源码契约推导，不是端到端实测结果。
- 分页/权限细节以 `src/*.ts` 注释为准；发布包 `lib/*.js` 是编译产物，行号与 `src` 不同（引用时请用 `src` 行号）。
- `modelController` 是否存在取决于 profile 是否装了 `dsh-api-settings-controller` 并激活；`ctx.llm` 是 core，优先用它。
- 自定义 `source.kind` 的消息在 UI 中如何呈现未实测。

