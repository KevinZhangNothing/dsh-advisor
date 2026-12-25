# review-1 修复回执

评审报告见 [review-1.md](./review-1.md)。下列修复均配套了自动化回归测试（`test/regressions.test.mjs`、`test/plugin.test.mjs`、`test/client-ui.test.mjs`）。

## P0

- **P0-1 led 进入/退出竞态**：`AgentBinding.reconcile()` 改为串行、可合并的重入循环（`reconcileWanted` + 单循环 promise）。每轮都重新读取最新 state；`#enterLedIfNeeded()` 在 `await` 能力解析后再次校验 `enabled / intervention / explicit model / target`，不匹配直接放弃。切换 auto / 改 target 时会再跑一轮。测试：「switching to auto while resolveTarget is pending…」「changing the advisor target while entering led…」。
- **P0-2 原执行模型丢失**：
  - 恢复失败不再清 `previousMainModel`；`ledActive=false`、保留记录并写入 `lastAttempt`；UI 由 `agent.pendingRestore` 显示警告、「切回原模型」按钮，并禁用 apply / handoff。
  - `dispose()`（含 agent/disposed 与插件卸载）尽力同步 `select(prev)`；失败则保留记录，下次绑定时 `#restoreIfNeeded()` 或重新进入 led 复用该记录。
  - 重启/重载后复用持久化的 `previousMainModel`（不再被顾问模型覆盖）；只有用户手动换过第三个模型时，才用当前模型作为新基准。
  - `restore-model` 在无 live agent 时返回 409（不假装成功）；`handoff` 必须先成功恢复主模型，否则 409 且不 followup；`reset-session` 保留待恢复记录。
  - 测试：`P0-2: a failed restore…`、`P0-2: dispose restores…`、`P0-2: a manual model switch…`、HTTP 回归用例。
- **P0-3 单飞/超时/取消在 `resolveTarget` 窗口失效**：`inflight` 占位、`AbortController`、超时 timer、caller signal 在第一个 `await` 之前建立；`resolveModelInfo` 经 `raceAbort` 受同一 signal 与 timer 约束；timer 覆盖整个能力解析 + 流 + 重试；预算在占位后、流之前按**尝试**计数（失败/超时也计数）；`resolveTarget` 增加可取消超时。测试：单飞/取消/超时/预算四条回归。

## P1

- **P1-1 交接内容与卡片不一致**：`apply` 与 `handoff` 都带 `{ ask, adviceId }`，服务端只取 `lastReview` / `lastAsk` 的文本并校验 id（不匹配 409 `ADVICE_STALE`），不再扫 transcript 最后一条 assistant 文本。led 下直询回答同样按 id 交接。
- **P1-2 图片回退**：把一次流消费做成最多两次尝试的受控循环；若首轮带图且结果为空且（抛错 或 `finish.kind === error`），清空本次状态并以纯文本重试一次；其它错误不重试；超时/取消不重试。
- **P1-3 只读 guard**：删除 `READONLY_PATTERN` 前缀兜底；改为显式 `READONLY_TOOLS` 白名单（基于本机 0.3.0-rc.5 实际工具名，含 `terminal_read/list`、`timeline_tree/tasks`、`schedule_list/view`、`team_task_*`、`session_event_*`、`session_search/trace`、`list_subagent_models`、`cordis_inspect`、`load_workspace_dependencies` 等）；`web_search/web_fetch/lsp` 等出口工具一律拒绝；安装失败不记为已安装，下次 reconcile 重试；README/UI 明确 guard 仅作用于当前 agent（已派生子 agent/团队不在范围）。

## P2 已处理

- 客户端：`useEnvelope` 改为 generation + 请求序号防陈旧响应；`useCatalog` 增加卸载保护；弹层初始 focus、Tab 圈定、Escape 后焦点归还、`:focus-visible` 样式；移除无替代的 `outline:none`；复制失败清理临时 textarea；设置页对不支持的 effort 显式显示并告警。
- `lastAsk` 归一化补齐 `trigger/provider/model/reasoningEffort/usage`，`usage` 按数值字段白名单归一化；文本上限提升到 128000 且截断时 `truncated=true`，不再静默截断。
- 转录块定界符：消息体里的 `<<<` / `>>>` 被替换为 `‹‹‹` / `›››`，工具输出无法伪造 `<<<USER>>>` 块。
- 上下文/输出上限：`#limits()` 保证 `maxTokens` 与预算不超出小窗口；`MIN_CONTEXT` 不再反向超窗。
- `runner.capabilities` 随 `llm/providers-updated` / `llm/models-updated` 清空；catalog 的 `listModels` / `resolveModelInfo` / controller 调用 8s 超时；对外名称/描述做类型与长度清洗。
- store：损坏 JSON 改名为 `.corrupt-<ts>` 保留；写入改 `open/write/fsync/rename` + 目录 fsync；内存状态仅在写盘成功后提交；host-only 更新用 `session-host-updated` 事件（通知 SSE/UI，不触发 reconcile，避免失败切换被反复重试）；`setHostFields` 不再截 `lastAsk`。
- `readJsonBody` 增加 `aborted`/`close` 清理，断开不会再悬置 Promise。
- README 更新：实测矩阵、只读白名单范围、单飞/超时语义、测试数量；删除 `runner.listAvailableModels` 死赋值。

## 仍保留的已知限制

- 只读 guard 只覆盖当前 agent 的工具调用，不管已派生子 agent、团队成员与 workflow。
- 设置页草稿只在首次加载时初始化；其他标签页改了设置需点「重新读取」。
- 没有可配置的「尝试上限」与「成功上限」分离；当前统一按尝试计。
- 逐 provider 目录加载为串行（每个调用 8s 上限）；provider 很多时首次刷新可能较慢。
- 统计仅为进程内累计；无 metrics 文件。

## 评审后追加修复（真实 DSH 重启/结束流程验证）

- **dispose 不再清除 previousMainModel**：在 DSH 0.3.0-rc.5 上实测，进程退出时写入的 `model/selection` 可能不被持久化（下次加载仍是顾问模型）。现在 dispose 尽力 `select(原模型)` 但始终保留 `previousMainModel`，下次绑定会重新进入 led 并使用保存的原模型；只有「在线退出 led」才清除。回归测试 `P0-2: if DSH drops the teardown model selection…`。
- **#sameModelId 比较**：重启/适配器可能给当前选择补上默认 `reasoningEffort`，不能用完整三元组判断「是否第三个模型」。复用已保存原模型改用 provider+model 比较。回归测试 `after restart, a materialized default reasoningEffort…`。
- **pendingRestore 语义**：`agent.pendingRestore` 表示 state 有 `previousMainModel`（led 进行中也 true）。客户端只在 `pendingRestore && !ledActive` 时才视作「需要重试的挂起恢复」，避免 led 正常运行时误禁用「按此建议执行」。
- **恢复未完成时禁止 apply/handoff**：服务端 409 `RESTORE_PENDING` / `RESTORE_FAILED`，客户端禁用按钮并显示提示。
