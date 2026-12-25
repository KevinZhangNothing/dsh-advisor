# dsh-advisor 独立代码评审（review-1）

- 评审对象：`dsh-advisor（仓库根）`（工作区非 git 仓库）
- 评审方式：只读阅读 `lib/`、`test/`、`package.json`、`cordis.patch.yml`、README 与 `docs/dev/api-0.3.0.md`；对照本机 DSH 0.3.0-rc.5 安装包源码核对事件/模型 API；运行 `cd dsh-advisor && npm test`（82/82 通过）；另在 `/tmp` 写了不进仓库的探针脚本复现下述并发/状态问题。未修改 `lib/` 或 `test/`。
- 分级口径：**P0 = 发布前必须修**（会丢状态/原模型、竞态导致模型与 guard 不一致、取消/超时失效、可能卡死主循环）；**P1 = 发布前应修**（文档承诺的用户可见功能失效、安全边界不一致）；**P2 = 健壮性/可访问性/文档/发布整理**。
- 评审基线与并行修改：正文行号以 16:41–16:47 读到的版本为准。评审收尾（16:52）复测时发现 `lib/agent-control.js`、`lib/index.js`、`lib/client.js`、`test/agent-binding.test.mjs` 被并行修改（agent-control 439→441 行、index 520→522 行、client 945→947 行；新增了 `previousMainModel` 复用、`NumberField` 回填等），相关行号最多后移 2 行。**P0-2 第 3 子项（重载覆盖 previousMainModel）已在 16:52 快照中修复并通过探针复测**；其余 P0/P1 仍可复现。详见文末「并行修改与复测」。

## 结论

不建议直接发布。82 项单测全绿，但本轮发现 3 个 P0 级问题族，都能在本地用几十行探针稳定复现（截至 16:52 复测，P0-2 的重载覆盖子项已由并行修改修掉，其余仍在）：

1. **led 进入/退出竞态**：切回 auto 后，迟到的 enter 仍把主模型切成顾问并装上只读 guard（UI 显示 auto，实际不可写）。
2. **原执行模型可永久丢失**：恢复失败、插件卸载/重载、DSH 重启、无 live agent 的 `restore-model` 等路径都会留下「主模型=顾问」的持久选择，且下一次进入会用当前值覆盖持久化的 `previousMainModel`。
3. **单飞/超时/取消在 `resolveTarget` 窗口全部失效**：并发两次咨询都成功；此时 cancel/dispose 无效；`resolveModelInfo` 无超时，step 模式下 pre-step 可无限期卡住主循环。

P1 有 3 项：`handoff` 交接内容与卡片显示的建议不一致；图片回退对 DSH 归一化后的 finish error 不生效；只读 guard 的允许表既误伤大量真实只读工具、又用不安全的名字前缀兜底并放行网络出口工具。

---

## P0

### P0-1 led 进入/退出竞态：状态已切回 auto，模型和只读 guard 却停在 led

**位置**：`lib/agent-control.js:320-328`（`#enterLed` 只挡重入）、`336-384`（`#enterLedInner` 在 `337` await `resolveTarget`，之后不再读状态）、`352-362`（select 并置 `ledActive=true`）、`373-381`（装 guard）、`386-407`（`#exitLed` 在 `390` 因 `!ledActive` 提前返回）、`422`（`reconcile`）。

**经过**：

1. 用户选 led → `reconcile()` → `#enterLed` 置 `ledEntering=true`，在 `await runner.resolveTarget(...)` 处挂起。
2. 期间用户切回 auto（或关开关、或 `restore-model`）：`reconcile()` 看到 `wantLed=false` 调 `#exitLed`；此时 `ledActive` 还是 false，`#exitLed` 在 `390` 直接返回，退出被丢掉。若这时又有新的 `reconcile()`，`#enterLed` 在 `321` 因 `ledEntering` 直接返回，也不会排队。
3. 第一次 `resolveTarget` 返回 → 继续在 `352-356` `agent.model.select(顾问)`，`362` 置 `ledActive=true`，`364-383` 装只读提示和 guard。此时 store 里的 `intervention` 已经是 `auto`。

**实测**（探针输出）：`after switching to auto mid-enter: state.intervention= auto ledActive= true model= adv/adv`。结果是：UI 显示「主模型按需」，主模型却已被换成顾问，而且 `tools/pre-execute` 把写工具全拦了；`#removeAdvisorTool` 在切 auto 时已移除 advisor 工具，所以 advisor 工具也不可用。用户只能手动在宿主模型选择器里换回模型。

同一竞态还会导致「进入期间再次改顾问模型/推理强度」被 `321` 吞掉，最终绑定停在旧目标，与 state 不一致。

**修复建议**：

- `reconcile` 不丢并发：保留一条串行的 transition promise 链（或队列），后续请求等当前转换结束再按**最新 state** 重新评估，不要用 `ledEntering` 直接 return。
- `#enterLedInner` 每次 await 之后（`resolveTarget` 前后、`select` 前）重读 `this.state` 并校验 `enabled && intervention==='led' && modelSource==='explicit'` 且本次转换 token/generation 未过期；不匹配时若已经 `select` 过则立刻走恢复路径。
- 退出也要和 enter 串行；`ledActive` 与 guard 的安装/移除必须在同一临界区完成。
- 补测试：用 deferred `resolveTarget`，在它挂起时把 state 改成 auto，断言最后模型仍为原模型、`ledActive=false`、guard 未安装。

### P0-2 原执行模型可被永久丢失（恢复失败 / dispose / 重载 / 重启 / 无 live agent）

**位置**：`lib/agent-control.js:342-346`、`391-406`、`429-438`；`lib/index.js:380-411`（handoff）、`412-419`（restore-model）、`188-224`（dispose/agent 生命周期）；`lib/core/store.js:174-198`。

DSH 的 `agent.model.select(selection)` 是同步的、会把 `model/selection` 追加进 session 日志的持久选择（本机 0.3.0-rc.5 `dsh-agent/src/model-selection.ts` 已核对），所以插件侧不能假设「进程/绑定还在」。四条路径：

1. **恢复失败仍清账**：`#exitLed` 在 `398` 调 `select(prev)`，抛错只 `#log`（`402`），随后无条件 `ledActive=false`、清 `ledPreviousModel`，并在 `406` 把 `previousMainModel` 写成 null。主模型仍是顾问，但状态机认为已退出，记录也丢了，且 UI 的「切回原模型」按钮只在 `ledActive` 为真时出现（`client.js:595-598`），用户没有一键恢复入口。探针：`after failed restore: ledActive= false previousMainModel= null`，模型仍 `adv/adv`。
2. **dispose 不恢复**：`dispose()`（`429-438`）只关提示/guard、abort 咨询，不恢复主模型；`index.js:190/222` 在 agent 替换/销毁和插件卸载时都走这条路。DSH 重启或插件禁用/重载后，session 日志里最后一次模型选择仍是顾问。探针 `dispose` 后模型为 `adv/adv`、持久化的 `previousMainModel` 还是 `main/main`。
3. **重载即覆盖持久记录**（**16:52 快照已修复**，见文末）：重新绑定后 `ledActive` 是 false，基线版 `342-346` 无条件用**当前**模型（此时就是顾问）覆盖持久化的 `previousMainModel`。探针：重载后 `previousMainModel` 变成 `adv/adv`，再退出 led 仍是 `adv/adv`。这是把第 2 条的一次性问题变成永久丢失。

   - 并行修复改为 `const prev = state.previousMainModel ?? this.#mainModelSnapshot()`（当前 `agent-control.js:343-347` 附近），并复用 `state.ledStartedAt`；复测 PROBE3b/3c 通过。
   - **该修复仍有一个残留边界**：无条件优先复用旧 `previousMainModel`，若上次遗留记录后用户已在宿主模型选择器里手动换了执行模型（例如无 live agent 的 `restore-model` 留下的旧记录，或上次恢复失败后手动改选），再次进入 led 会把模型恢复成过期的旧值。建议仅当「当前主模型/持久选择等于本次顾问目标，即上次 led 确实还在生效」或 state 仍标记待恢复时才复用；否则以当前快照为准。
4. **无 live agent 时假装成功**：`restore-model`（`index.js:412-419`）没有 agent 时只改 state；`reconcileSession` 找不到 binding 直接返回，原模型从未 `select`，接口却返回 `ok`，客户端提示「已切回原执行模型。」（`client.js:449`）。之后新建绑定处于 auto 模式，`#exitLed` 又因 `!ledActive` 提前返回，永不补做恢复。`reset-session` 同理（`store.resetSession` 后 binding 不在）。

**连带**：led 下 `handoff`（`index.js:407-409`）先 `updateSession` 再 `reconcileSession`，`#exitLed` 的失败被吞掉，仍然 `agent.followup(lastAssistant)` 并返回 ok。恢复失败时这条 followup 会交给**顾问模型**；客户端提示「已切回原执行模型并交接方案。」。

**修复建议**：

- `#exitLed` 返回 `{restored}`：只有 `select(prev)` 成功（或 current 已等于 prev）才清 `previousMainModel`/`ledActive`；失败时保留记录、保留 `lastAttempt`，让 UI 显示失败并可重试。
- 进入时若 state 里已有 `previousMainModel`（且 state 仍是未完成的 led），**复用它**，只在它为 null 时才 `#mainModelSnapshot()`；`#enterLedInner` 的覆盖逻辑（`342-346`）必须改。
- `dispose()` / 插件清理（`index.js:510-518` 在 `runner.dispose` 前）在 agent 尚存活且 `ledActive`/state 为 led 时同步尝试恢复；若 agent 已不可用，保留 `previousMainModel` 并把 state 标成「待恢复」，下次 `bind()` 的第一个 reconcile 在任何其他分支前补做恢复。
- `restore-model` / `reset-session` / `handoff` 无 live agent 时要么返回 409（不要返回 ok），要么登记待恢复并在下次绑定执行；`handoff` 在恢复未成功的分支必须中止，不得 followup。
- 补测试：select 抛错、dispose 后重建绑定、持久化 `previousMainModel` 存在时再 enter、无 agent 的 restore-model。

### P0-3 咨询单飞/预算/超时/取消在 `resolveTarget` 窗口失效（可并发双流、step 可无限卡主循环）

**位置**：`lib/consult.js:160-172`（预算检查与 `inflight.has` 都在 await 之前，随后 `172` await `resolveTarget`）、`207`（`inflight.set` 在解析、裁剪、拼 prompt 之后）、`211-212`（timer 也在之后才建）、`73`（`llm.resolveModelInfo(provider, model)` 没有 signal/timeout）、`308-321`（abortSession/dispose 只遍历已 set 的条目）；`lib/agent-control.js:252-259`（step 的 pre-step 直接 await `runner.run`）。

**实测**：让 `resolveModelInfo` 延迟 30ms 后并发两次 `runner.run`（同一 session、同为 review），两次都 `ok`，发起了 2 条 stream（`concurrent runs: ok ok streams/resolve calls: 2 usage calls: 2`）。`reviewsThisTurn` 与预算检查也在 await 前，两个请求都能过 `161` 的上限检查。

**影响**：

- 自动工具 + 时间 tick、或切换模式时残留的旧咨询，可在 `resolveTarget` 期间重叠 → 双倍 token、突破 `maxReviewsPerTurn`。
- 在这个窗口内点「取消」/关开关/卸载插件：`abortSession`/`dispose` 的 map 里还没有条目，取消是空操作；随后解析返回，咨询照常开始并持续到超时（默认 120s，上限 300s）。
- `resolveModelInfo` 是 adapter 侧可异步/可能挂起的调用；step 模式在 pre-step 里 await 它，没有 timer 兜底 → 主模型循环可能被无限期挂住。此时 `stateEnvelope.runtime.inFlight` 也还是 false，UI 看不出在咨询。

**修复建议**：

- 在任何 await 之前先**同步占位**：创建 `entry`（含 AbortController）并 `inflight.set(key, entry)`，后续裁剪/解析失败也要在 `finally` 清掉；第二个调用直接 `skipped`。
- 把 controller 与 timer 建在 `resolveTarget` 之前（超时覆盖整次咨询），并将 `signal` 传给 `resolveModelInfo`（API 支持的话）或 `Promise.race` 一个可取消的计时器；每次 await 后检查 `signal.aborted`。
- 预算：要么在占位时按「尝试」计数，要么在拿到锁后、开始流之前按当前 `rt.reviewsThisTurn` 再检查一次；见 P2「失败不计入上限」。
- 补测试：deferred `resolveModelInfo` 下的并发、abort、dispose、step 超时。

---

## P1

### P1-1 led 下「按此建议执行」交接的不是卡片显示的那条建议

**位置**：`lib/client.js:341-390`（`361` 的 `led` 不看 `advice.isAsk`，`385-386` 在 led 下永远发 `handoff`）、`603-618`（led 下同样可以「直接问顾问」）、`lib/index.js:380-411`（led 分支完全不读 `lastReview/lastAsk`，`398-405` 从 transcript 找最后一条 assistant 文本）。

**场景**：led 模式下用「直接问顾问」得到回答，卡片切换为显示 `lastAsk.text`（`client.js:347-352`）；点按钮发 `handoff`，服务端却发送 transcript 中最后一条 assistant 消息——可能是上一轮 led 回复，甚至是进入 led 之前主模型自己的回复（如果还没产生新的 assistant 回复，则直接 409）。用户确认 A，执行的是 B。即使不是 direct ask，若顾问回答后又有新的 assistant 文本或没有 assistant 文本，也会不一致。

**修复**：卡片请求带 `{ ask: advice.isAsk, adviceId: advice.id }`；服务端按 id 校验并取对应 `lastReview/lastAsk.text`（不要扫 transcript）；或者在 led 下把 direct-ask 卡片的手交按钮隐藏/改名并沿用 apply 语义。给「handoff 发送的文本 == 卡片文本」加测试。

### P1-2 图片回退只处理抛出的错误；DSH 归一化后的 finish error 不会重试（README 承诺失效）

**位置**：`lib/consult.js:240-250`（重试只在 `consume()` 抛异常的 catch 里）、`259-263`（`finish.kind==='error'|'aborted'` 直接 `fail('unavailable')`）。

**依据**：`docs/dev/api-0.3.0.md:294`（本机 DSH 源码也已核对）：adapter 抛错会被归一为**末端 finish chunk**（`kind:'error'` + `failure`），不保证向消费方抛出。

**实测**：模型支持 image、带 1 张图、流返回 `finish.kind='error'`（image unsupported）→ `status=unavailable streams=1`，没有进行纯文本重试。因此 README:54「provider 拒绝图片时自动以纯文本重试一次」在主流错误路径上不成立；只有直接抛异常的 adapter/中间件才会触发。

**修复**：把「一次尝试」抽成循环/函数，在结果判定处统一处理：若 `kind==='error'`（且不是 cancelled、`usedImages>0`、`text` 仍为空）就清空本次状态、`usedImages=0`、以纯文本再 `consume` 一次，再落到现有的 finish 判定。顺带收窄重试条件（当前任意抛错（含鉴权/网络）都会多打一次）。补 finish-error + image 单测。

### P1-3 只读 guard 允许表与 0.3.0 真实工具面不一致，且用不安全的名字前缀兜底

**位置**：`lib/agent-control.js:10-15`（`READONLY_TOOLS`）、`17`（`READONLY_PATTERN`）、`373-381`（`tools/pre-execute` 实现；事件签名与 `{kind:'deny',reason}` 决策形状已对照本机 `dsh-tools/src/events.ts:18` 核对，本身没问题）。

**误伤（真实存在、被拒的只读工具，按本机 0.3.0-rc.5 内置工具名）**：`terminal_read`、`terminal_list`、`timeline_tree`、`timeline_tasks`、`schedule_list`、`schedule_view`、`team_task_list`、`team_task_get`、`session_event_read`、`session_event_search`、`session_event_trace`、`session_search`、`session_trace`、`list_subagent_models`、`cordis_inspect`、`load_workspace_dependencies` 等（不在集合里，也匹配不上 `^prefix[_.:-]`）。只读阶段连终端输出/任务列表都读不了。

**漏放/边界**：

- `web_search`、`web_fetch` 被当成只读放行，但它们是外部网络出口，可以把转写里的信息编码进 URL/查询串外泄；`lsp` 会把代码发给语言服务；是否允许应单独决策，至少不该叫「只读」。
- `READONLY_PATTERN` 对任意第三方/未来插件工具按名字（`read_*`、`get_*`、`list_*`、`search_*`、`find_*`、`inspect_*`、`query_*`、`stat_*`、`describe_*`、`view_*`）直接放行；MCP 工具虽是 `mcp__` 前缀不走这条，但例如 `search_and_replace`、`get_or_create_*` 这类插件工具会被误放。对安全 guard 应是显式白名单而不是前缀猜测。
- guard 只作用于**本 agent 的工具调用**（`tools/pre-execute` 按 agent 作用域路由）。进入 led 之前已派生的子 agent、团队成员或 workflow 仍可写；led 期间的 `tools/pre-execute` 拦截不到它们。这一点 README/UI 未说明。
- 每次 `reconcile` 都会 `#exitLed` 再进 led 时重建 guard 并重装 prompt section；`ledReadonly` 保护了同一 readonly 值不重复，但失败（`ctx.on` 抛错）时仍会在 `382` 记 `ledReadonly=readonly`，之后不再重试，guard 可能永久缺失。

**修复**：按 DSH 版本来一份显式的只读工具白名单（补齐上述真实只读工具），删掉前缀兜底；对网络类工具单独开关或在 README 明确其影响；guard 安装失败时不要记作已安装（`ledReadonly` 仅成功时更新）并在下一次 reconcile 重试；在文档里写明只覆盖当前 agent。补一条用真实工具名枚举的测试。

---

## P2

1. **客户端可访问性**：弹层 `client.js:501-505` 有 `role=dialog`/`aria-modal=true`，但没有初始 focus、Tab 焦点圈定、关闭后的焦点归还（Escape 监听在 `421-426`，关闭按钮在 `526`）；`ui.input` 在 `50` 设了 `outline:'none'`，搜索框/textarea/select/number 都没有替代 focus 样式（按钮未去掉默认 outline）。建议 focus 第一个控件/关闭按钮、`Tab` 循环、关闭时归还到胶囊，并加 `:focus-visible` 样式；`role=radio` 与其可见 label 按钮重复 Tab 停靠点也可合并。
2. **`useEnvelope` 的跨会话陈旧响应竞态**：`client.js:84-117` 中 `alive` 是同一个 ref，切 `sessionId` 时旧 effect cleanup 置 false，新 effect 又立刻置 true；旧的 in-flight 请求/旧闭包里的 `refresh` 可以在切换后写入旧会话数据，甚至 `102` 用旧 `refresh` 再拉旧 session。`useCatalog.load`（`122-131`）也无卸载/切换保护。建议每个 effect 用局部 `cancelled` + `AbortController`（或请求序号）并在回调里校验。
3. **直接问的用量、来源元数据丢失**：`state.js:267-278` 的 `normalizeLastAsk` 白名单没有 `usage`、`provider`、`model`、`trigger`、`reasoningEffort`；`store.setHostFields`（`store.js:183-186`）每次写入都走它，所以卡片（README:21）永远不显示直询的独立用量，来源 chip 显示「审阅」而不是「直询」。补齐这些字段（`usage` 需按数值白名单归一）。
4. **`lastAsk.text` 静默截断 32k**：`state.js:272` 在写入时就把文本切到 32000，且不置 `truncated`；`directMaxOutputTokens` 可到 16384，英文输出可超过 32000 字符，用户看到的是无标记截断（且 `setHostFields` 已把内存态也截了）。应提高上限或按输出上限对齐，截断时置 `truncated=true` 并在卡片标注。
5. **`maxReviewsPerTurn` 只计成功**：`consult.js:274-293` 只在成功路径 `rt.reviewsThisTurn += 1`；超时/失败/unavailable 不计。时间模式遇坏模型会每个间隔持续失败重试（最长 300s/次）而预算永不减少；auto 工具也能被模型反复调用。建议在拿到单飞槽位后按「尝试」计数（或单独 attempt 上限），并在 UI 文案里区分「成功/尝试」。预算检查在 `agent-control.js:167/191/248` 与 `consult.js:161` 各写一份，也要统一。
6. **能力缓存永不过期**：`consult.js:67-88` 按 provider/model 缓存 `resolveModelInfo`，`index.js:179-180` 在 `llm/*-updated` 时只 `catalog.invalidate()`，不清 `runner.capabilities`。模型下线/上下文窗口或视觉能力变更后，`resolveTarget` 仍按旧 cap 决定 image/context/effort，直到进程重启。建议在事件里同时清 runner 缓存（或按 provider 清）。
7. **极小上下文窗口/高输出上限时预算不保证不超窗**：`consult.js:116-128` 的 `Math.max(MIN_CONTEXT=4000, …)` 在 `contextWindow - maxOutputTokens - 500 < 4000` 时会反过来超过窗口；`maxOutputTokens`（可配到 8192）与 `directMaxOutputTokens`（16384）没有按 `contextWindow` 夹紧。如 4096 窗口 + 8192 输出必然被 provider 拒。建议 `effectiveMaxOut = min(maxOut, max(256, contextWindow - promptTokens - 安全余量))`，并把预算下限也限制在窗口内。
8. **转写边界只靠明文定界符**：`transcript.js:86-89` 把原始文本直接放进 `<<<KIND>>>`…`<<<END_KIND>>>`；工具输出里出现 `<<<END_TOOL_RESULT>>>` 后接 `<<<USER>>>` 即可伪造人类需求块（`prompts.js` 虽有「只有 human 才是需求」的文字约束，但模型看到的结构边界被破了）。`trimTranscript` 的 `118` 还按 `\n\n(?=<<<)` 切块，伪造块会同时干扰裁剪。`isHumanMessage`（`11-16`）本身按 `role==='user' && source.kind==='user'` 判定是正确且与 DSH 一致的。建议对 body 中的 `<<<`/`>>>` 做转义/替换，或改用每块 JSON 编码并让模型按字段理解。
9. **store 健壮性**：`store.js:47-56/129-143` 遇到损坏 JSON 或读失败（非 ENOENT）都当不存在，并在 `139` 立刻用默认值覆盖原文件（无备份；可能丢掉唯一的 `previousMainModel`/`lastReview`）；建议把损坏文件改名 `.corrupt-<ts>` 再落默认值。`store.js:158-166` 先改内存再 `strict` 写盘，写盘失败时内存已是新状态且未发事件，与磁盘不一致；建议写成功后再提交内存。`58-69` 只有 tmp+rename，没有 fsync 文件/目录，掉电可能丢最后一次写（原子性≠持久性）。`sessions` map 只在 `dispose` 清空，`forgetSession` 未被调用（`index.js:219-224` 只删 runtime）→ 长进程会话多时内存增长。
10. **`resolveTarget`/catalog 无超时**：`index.js:335` 的 `await catalog.inspect(...)` 在保存 led 设置的 HTTP 请求里；`catalog.js` 调用 `llm.listModels/resolveModelInfo` 无超时且逐个 provider 串行，任一 adapter 挂起会让 POST /session、GET /catalog 长时间无响应。建议给 inspect/目录加整体超时（秒级）并让其他 provider 仍能返回。
11. **HTTP 小项**：`index.js:71-98` `readJsonBody` 没有 `aborted`/`close` 监听，客户端在 body 传一半断开时 Promise 可能永久悬置（依 Node 版本是否补发 error）；建议 `req.on('aborted'/'close')` 拒绝并清理。`stateEnvelope` 对任意已通过鉴权的 `sessionId` 返回完整会话顾问状态（包含问题/建议文本，`271-293`）；本地单用户可接受，但多用户/共享 profile 时应考虑按会话归属校验。SSE 每个客户端一个 20s ping timer、`unref` 且 cleanup 完整（`456-488`）没问题；客户端同时开 Dock+Settings 两个 EventSource 并 15s 轮询（`client.js:105-115`），连接数/请求量可优化。
12. **设置页陈旧/边界**：`client.js:840-847` 当 `draft.defaultModel.reasoningEffort` 不在当前模型的 `efforts` 里时，`<select>` 的值匹配不到 option，浏览器显示「模型默认」但 draft 仍保留旧 effort，保存后原样持久化（`resolveTarget` 又在 `consult.js:103` 静默丢弃）；建议给不支持的当前值加一个显式 option 或清空/警告。`client.js:721-723` 的 draft 只在 null 时初始化，SSE 推来新的 settings 不会同步（有「重新读取」按钮，`813`），多标签页同时保存会互相覆盖；至少提示或按字段合并。`copyText` 在 `execCommand` 抛错时没有移除 textarea（`client.js:200-215`，小泄漏）。
13. **目录元数据白名单不完整**：`catalog.js:40-47` 的 `noteFailure` 与 provider/model 的 `name`/`modelName` 未做类型校验/长度裁剪（description 有裁，错误 message 有 redact）；`p.name` 若是非字符串或超长会被原样 JSON 出去。建议对所有对外字段统一 `typeof === 'string' ? slice(...) : fallback` 并 redact 名称。
14. **文档与实现不符**：README:23（「只放行只读工具」）、54（图片重试，见 P1-2）、62（「同会话同一时刻只允许一个审阅」+「另有超时与调用方取消」，见 P0-3）、107（「已在桌面端与独立 advisor-live Web profile 中实测」——仓库内可复核的证据只到 auto/step/直询/设置保存；time 与 led 未在提供的验证清单里，建议写出实际验证矩阵或降级措辞）。README 的功能/实测声明应与修复后的行为对齐。
15. **发布准备**：`dsh-advisor/` 目前不是 git 仓库（`git rev-parse` 报 not a git repository），README:32/76 与 package.json 的 GitHub 地址、CI（`.github/workflows/ci.yml`）都依赖该远端存在；发布前需 `git init` + 建远端 + 至少跑一次 CI。`npm pack --dry-run` 内容正常（lib、cordis.patch.yml、README、LICENSE、docs；无 test/node_modules）；`engines.dsh` 被 DSH `dsh-plugin-manager` 识别；`cordis.patch.yml` 的 `- insert:` 形状与内置 bundle 一致；`dsh.client.inject: []` 对本插件成立（只 require react）。发布前还应确认 npm 上 `dsh-advisor` 名称可用、GitHub 仓库真实存在。
16. **失败统计/日志小项**：`consult.js:294-300` 失败/取消的 tokens 不进 `usageTotals`（UI 只显示成功请求的用量，README 的「累计」未说明）；`index.js:451` 日志里的 error 经 `makeLogger` 递归 redact 没问题。`runner.listAvailableModels`（`index.js:177`）赋值后无任何调用，可删。

---

## 已核对通过 / 可保留的部分

- HTTP 面：两条路由均 `auth:'required'`（`index.js:496-503`）；写操作校验 Origin host、`Sec-Fetch-Site`、`X-DSH-Advisor: 1`、JSON Content-Type，`Origin: null` 写拒绝；请求体 64KB 上限与非法 JSON 400；错误响应走 `redact`，`makeLogger` 递归脱敏。未发现未授权读写/直接密钥泄露路径。
- 持久化：session 文件名是原始 id 的 SHA-256（`store.js:75-77`），不会路径穿越；文件 0600、目录 0700、tmp+rename（`58-69`）；宽松加载与字段白名单校验完整（`state.js`）。
- API 用法已对照本机 0.3.0-rc.5 源码：`tools/pre-execute` 签名与 `PreToolDecision`；`agent.model.select` 同步且持久；`llm.stream` 的 finish 语义；`agent/pre-step` 每步一次；`session/event` 在 agent.ctx 可收（DSH 自身在 agent.ts:351 同样写法）；`resolveModelInfo` 返回 `name/inputModalities/context.contextWindow/reasoning.efforts` 读取正确；`catalog` 白名单字段正确。
- 客户端：模块加载 id、`exports.inject=['slots']`、`ctx.slots.inject` + `register` 的 disposer 归属、`conversation.composer.dock` / `settings.section` 与 0.3.0 API 一致；只 `require('react')` 已由测试锁定。
- `npm test`：基线 82 项、16:52 快照 85 项全pass（node v25.5.0 本机运行；含 jsdom 客户端/插件 HTTP/状态/catalog/转写测试）。`npm run check` 已运行通过。`npm pack --dry-run` 的文件列表正常。

## 建议的修复顺序

1. P0-2（原模型丢失）→ 2. P0-1（led 竞态）→ 3. P0-3（单飞/超时/取消）→ 4. P1-1 / P1-2 / P1-3 → 5. P2 中 1/2/3/5/8 与 README 对齐。

修复后的最小回归集：deferred `resolveTarget` 下的 led enter→auto 切换；select 抛错 / dispose / 重建绑定的原模型恢复；deferred `resolveModelInfo` 下并发两次 + cancel；finish error + image 重试；handoff 发送文本 == 卡片文本；只读 guard 用真实工具名枚举。

## 复现证据（临时探针，不进仓库）

基线版本（16:41–16:47）输出：

```text
PROBE1 concurrent runs: ok ok streams/resolve calls: 2 usage calls: 2
PROBE2 after switching to auto mid-enter: state.intervention= auto ledActive= true model= adv/adv
PROBE3a after dispose: model= adv/adv previousMainModel persisted= { provider: main, model: main } ledActive= true
PROBE3b after reload: previousMainModel= { provider: adv, model: adv }
PROBE3c after exit led: model= adv/adv (expected main/main)
PROBE4 after failed restore: ledActive= false previousMainModel= null
PROBE5 finish-error image fallback: status= unavailable streams= 1 message= 顾问模型暂时不可用（image content unsupported），请按你的判断继续。
```

16:52 复测（`/tmp/review-snapshot` 快照）：

```text
PROBE1 concurrent runs: ok ok streams/resolve calls: 2 usage calls: 2        # 仍复现
PROBE2 after switching to auto mid-enter: state.intervention= auto ledActive= true model= adv/adv   # 仍复现
PROBE3a after dispose: model= adv/adv previousMainModel persisted= { provider: main, model: main } ledActive= true  # 仍复现
PROBE3b after reload: previousMainModel= { provider: main, model: main }      # 已修复
PROBE3c after exit led: model= main/main (expected main/main)                 # 已修复
PROBE4 after failed restore: ledActive= false previousMainModel= null         # 仍复现
PROBE5 finish-error image fallback: status= unavailable streams= 1 message= 顾问模型暂时不可用（image content unsupported），请按你的判断继续。 # 仍复现
```

## 并行修改与复测

- 基线（本报告行号对应的版本）：`agent-control.js` 439 行、`index.js` 520 行、`client.js` 945 行、`consult.js` 322 行、`core/store.js` 234 行。
- 16:52 快照：`agent-control.js` 441 行（新增 `previousMainModel` 复用与 `ledStartedAt` 复用）、`index.js` 522 行、`client.js` 947 行（`NumberField` 增加 `useEffect` 同步 value）。快照哈希前缀：agent-control `806ecd2f9430866d`、consult `b5603e96fb316b5e`、index `e5e9962f9f3dd52e`、client `b358dd024f031949`。
- 并行修复已覆盖：P0-2 第 3 子项（重载时不再用当前顾问模型覆盖 `previousMainModel`）。建议复核其残留边界（见 P0-2）。
- 未变化的结论：P0-1、P0-2 第 1/2/4 子项、P0-3、P1-1/2/3 与全部 P2 均未修复，探针/阅读仍然成立；`npm test` 在 16:52 快照上为 85 项全通过（并行新增了测试；基线时为 82 项全通过）。

探针源码在 `/tmp/review-probe.mjs`（临时目录，随时可删除）；`/tmp/dsh-asar-review` 仅为本机 DSH 源码核对用的解包副本，`/tmp/review-snapshot` 为 16:52 源码快照，均未改动安装包或工作区。

