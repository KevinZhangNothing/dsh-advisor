# dsh-advisor

[![CI](https://github.com/KevinZhangNothing/dsh-advisor/actions/workflows/ci.yml/badge.svg)](https://github.com/KevinZhangNothing/dsh-advisor/actions/workflows/ci.yml) [![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

简体中文 | [English](./README.en.md)

> 给 DeepSeek Harness（DSH）的主模型配一位独立的顾问：按需审阅、按步数 / 时间主动审阅，或由顾问主导决策。

`dsh-advisor` 在对话框下方放一个「🎓 顾问」胶囊，并在 **设置 → 顾问模式** 提供全局默认值。它不另起 Multi-Agent：只在关键节点用独立的模型调用做旁路审阅或直接回答，不打断主流程、不带工具、不占用主对话的用量统计。

> 许可证：从 v0.1.1 起为 [MITNC-1.1](./LICENSE)（source-available，非 OSI 开源；详见文末「许可证」）。

适配 **DSH 0.3.0-rc.5**（桌面端 / Web），Node.js ≥ 22.19。

## 功能

- **每个会话独立的顾问设置**：开启/关闭、顾问模型、推理强度、介入方式、超时与间隔，互不影响；全局设置只决定新会话初始值。
- **模型目录**：只列出已配置凭证的模型（`llm.listProviders/listModels`），自动合并自定义端点手写模型，并展示推理档位、视觉、上下文窗口。不返回任何 API Key / baseURL。
- **四种介入方式**
  | 方式 | 行为 |
  | --- | --- |
  | 主模型按需（`auto`，默认） | 注册唯一的 `advisor` 工具，主模型在关键节点自行调用；相同对话不会重复咨询。 |
  | 按步数定期（`step`） | 每 N 个模型步旁路审阅；同一轮里以 `agent/pre-step` 决策为准同步加入本步上下文。 |
  | 按时间后台（`time`） | 本轮运行期间每 T 秒后台审阅，不阻塞当前流；审完经 `agent.inject` 在下一步交给主模型，过期建议标注「未注入」。 |
  | 首席顾问主导（`led`） | 把当前会话主模型切换到所选顾问（0.3.0 的 `agent.model.select`），先在只读诊断阶段给判断；你确认后「按此建议执行」切回原执行模型并交接（交接文本 = 卡片显示的那一条，带 adviceId 校验）。 |
- **直接问顾问**：不打断主模型，回答显示在下方建议卡片；可复制，或交给主模型参考。
- **建议卡片**：来源（按需/步数/时间/直询）、模型、时间、是否已交给主模型、是否过期、是否截断、独立用量。
- **治理**：每轮自动审阅上限、单次超时（10–300 秒，超时自动跳过，计时覆盖模型能力解析）、输出软截断、上下文预算三段裁剪（首条人类需求 + 最近对话）。
- **首席顾问只读优先**（默认开启）：在 `tools/pre-execute` 按**显式白名单**只放行只读工具（`read` / `glob` / `grep` / `terminal_read` / `timeline_*` / `schedule_list|view` / `team_task_list|get` / `session_search` 等）；写操作、命令执行、`web_search` / `web_fetch` / `lsp` 等外部出口工具一律拒绝。只作用于当前 agent（已派生的子 agent / 团队不在范围内）。
- 不写自定义会话日志事件；状态保存在本机 `~/.dsh/advisor/`，不使用遥测。

## 界面

| 会话下方：顾问胶囊 + 建议卡片 | 当前会话弹层：模型 / 介入方式 / 直询 |
| --- | --- |
| ![dock and advice card](./docs/screenshots/dock-advice.png) | ![advisor dialog](./docs/screenshots/model-picker.png) |

![Settings → 顾问模式](./docs/screenshots/settings.png)

> **npm 同名包提示**：npm 上的 `dsh-advisor` 是另一个项目（omp advisor 移植）。本仓库通过 GitHub 分发，请按下面的 GitHub / 本地路径方式安装，不要只写包名。

## 安装

DSH 0.3.0-rc.5：

```bash
# 从 GitHub 安装到桌面端 profile
dsh plugin --profile desktop add github:KevinZhangNothing/dsh-advisor

# 或本地开发目录
dsh plugin --profile desktop add link:/绝对路径/dsh-advisor
```

安装后重启 DSH（或重新加载桌面端）。插件包声明了 `dsh.bundle.patch`，安装即启用 Host 与 Web 端。

> 早期设计稿里的 `0.2.x` API 已在本实现中全部替换为 0.3.0 的正式接口；`engines.dsh` 显式限定 `>=0.3.0-rc.5 <1.0.0-0`，旧版 DSH 会拒绝加载而不是静默失效。

## 使用

1. 在任意会话的输入框下方点击 **🎓 顾问** 胶囊。首次点击即开启当前会话。
2. 在弹层里选择顾问模型（或「跟随当前主模型」）、推理强度、介入方式与间隔。
3. 也可以随时在弹层底部「直接问顾问」提问。
4. 最新建议显示在胶囊右侧的卡片中：`让主模型按此建议继续`（或 `交给主模型参考`）会把已确认的建议作为一条带 `dsh-advisor` 来源标记的用户消息交给主模型。
5. 设置 → **顾问模式** 里改的是新会话默认值；已有会话的模型、开关与方式不会被改写。

### 顾问模型如何工作

- 每次咨询是一次独立的 `ctx.llm.stream()` 调用：**无工具、无 purpose、无 sessionId**，因此用量单独统计并显示在弹层底部，按各 Provider 计费。
- 送给顾问的是当前会话的**纯文本转写**：只有 `source.kind === "user"` 的消息被标记为人类需求；工具输出以 `TOOL_RESULT` 隔离并显式声明为数据；隐藏推理与推理块不会转发；本插件注入的建议会在后续转写中过滤。
- 只有顾问模型支持视觉输入且开启「保留图片输入」时才附带最近图片（最多 2 张，provider 拒绝图片时自动以纯文本重试一次）。
- 输出超长时按段落边界软截断（审阅 ≤ 2200 字符）并标注；`max-tokens` 也会明确标注。

### 安全与隐私

- 本地 HTTP API `/dsh-advisor/api` 与 SSE `/dsh-advisor/api/events` 均为 `auth: required`（DSH Web 鉴权）；写操作额外要求同源 `Origin`、`Sec-Fetch-Site`、`X-DSH-Advisor: 1` 与 JSON Content-Type；限制请求体 64 KB。
- 模型目录只返回白名单字段；错误与日志统一做凭据脱敏（`sk-…`、Bearer、api_key 等）。
- 状态文件以 0600 写入，会话文件名是 sessionId 的 SHA-256，拒绝含控制字符的 sessionId。GET 请求不会为任意 id 创建文件。
- `auto` 工具与 `led` 阶段都受「单轮审阅上限」约束；同会话同一时刻只允许一个审阅，另有超时与调用方取消。
- 顾问输出只是建议：主模型与人类用户决定是否采纳。

### 本机文件

| 路径 | 内容 |
| --- | --- |
| `~/.dsh/advisor/settings.json` | 全局默认（新会话初始值）；`DSH_HOME` 可重定向 |
| `~/.dsh/advisor/sessions/<sha256>.json` | 每会话独立状态、最近建议、失败尝试、切回原模型的记录 |
| `~/.dsh/advisor/advisor.log` | 仅 warn/error（`DSH_ADVISOR_DEBUG=1` 可打开 debug）；自动轮转 |

## 开发

```bash
git clone https://github.com/KevinZhangNothing/dsh-advisor.git
cd dsh-advisor
npm ci
npm run check   # 语法 + 包清单 + 客户端依赖检查
npm test        # 105 项 node:test 单元 / 集成 / jsdom UI 测试
```

- 运行时代码零第三方依赖；客户端只有 `require("react")` 一个运行时依赖。React / react-dom / jsdom 只是测试 devDependencies。
- Host 与服务端入口：`lib/index.js`；浏览器入口：`lib/client.js`。
- 测试：`test/*.test.mjs`（可读 `test/_helpers.mjs` 与 `test/_client-harness.mjs`）。
- API 契约与源码位置证据：`docs/dev/api-0.3.0.md`；评审记录：`docs/dev/review-1.md`。
- 原始设计与参考骨架在 `docs/`、`examples/`：`examples/*` 是**历史参考**，不参与运行时，部分调用已被 0.3.0 API 取代。

### 目录

```text
lib/index.js            Host 入口：路由、HTTP 操作、生命周期、Agent 绑定调度
lib/agent-control.js    AgentBinding：auto 工具、pre-step、time 定时器、led 切换与只读 guard
lib/consult.js          独立 llm.stream 运行时：超时/取消/截断/用量/权限探测
lib/messages.js         注入主对话的消息构造
lib/core/state.js       默认值、校验、宽松加载
lib/core/store.js       原子持久化 + 会话事件订阅
lib/core/catalog.js     模型目录（provider 列表 + 模型元数据 + 配置补充）
lib/core/transcript.js  纯文本转写、人类消息识别、三段裁剪、图片收集
lib/core/prompts.js     顾问策略（L1）与审阅/直询契约（L2）
lib/core/redact.js      错误脱敏
lib/client.js           Dock + 设置页（React.createElement，无 JSX）
```

## 已知限制

- 仅支持 DSH 0.3.0-rc.5 及以上的 0.3.x（在 0.3.0-rc.5 的独立 `advisor-live` Web profile（由同一 desktop-host CLI 启动）与真实模型上实测）；0.2.x 需要改回旧插槽/模型 API，本仓库不支持。
- 仅 Web 设置面：没有 TUI/CLI 界面；`dsh --profile web` 与桌面端可用。
- 无图片选择 UI（跟随会话里的图片附件）；界面为中文，另提供英文 README。
- 时间模式的最小间隔为 15 秒，用 `agent.inject` 在下一步消费；若本轮已结束则建议仅保留在卡片中并标注过期。
- 首席顾问主导不设为新会话默认（需在具体会话明确选择，且必须先选明确模型）；只读阶段按显式白名单放行（`read` / `glob` / `grep` / `terminal_read` / `timeline_*` 等），白名单之外一律拒绝；交接回执行模型后恢复全部权限。
- 单会话同一时刻只允许一个自动审阅；直接问顾问与自动审阅互不阻塞（各自独立 key），但同一类会跳过并提示。
- 统计的是进程内累计（重启归零）；不写 metrics 指标文件。

## 许可证

从 **v0.1.1** 起，本项目采用 [MIT + No Capture License 1.1（MITNC-1.1）](./LICENSE) —— **source-available，非 OSI 开源**。许可证原文来自 [the-shop/mitnc v1.1](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)，仅将版权人替换为本项目作者。

- 对个人、公司、研究者等绝大多数使用者，保留 MIT 式授权：可自由使用、修改、分发、商用、转售；也允许把自己的副本交给任意 AI 工具为自己使用。
- 仅排除同时满足两项的 AI 实验室及其关联实体：用公开第三方作品训练通用 / 基础模型，**且**（纵向）对公众封锁或降级正当研究而内部模型不受限，或（横向）把前沿模型仅提供给邀请制 / 政府筛选 / 独家伙伴群体而不以公开条款向公众提供等价能力。公开、可验证地终止该行为并持续 30 天后权利自动恢复。
- 它不是「禁止所有 AI」的协议：普通 AI 使用不受影响，只针对上述「No Capture」行为。与 GPL / AGPL 及 OSI-only 生态不兼容；GitHub 将其识别为 Other。
- **v0.1.0 的 git tag 与已发布 tarball 仍是 MIT**，已授予的许可不可撤回；从 v0.1.1 起的新版本采用 MITNC-1.1。

## 实测记录（2026-12-25，DSH 0.3.0-rc.5，macOS）

自动化（仓库内可复跑）：`npm test` → **105 项全通过**（Node v25.5.0；状态/存储、模型目录、转录裁剪、流式运行时、auto/step/time/led 绑定、HTTP/同源/SSE、jsdom 客户端交互）；`npm run check` 通过。

真实环境（独立的 `advisor-live` Web profile + 真实 DeepSeek 模型，headless Chrome 驱动界面；不改动用户的 desktop profile）：

- 新会话出现「🎓 顾问」胶囊；选择明确顾问模型与推理强度，弹层与胶囊同步。
- **直询**：在真实会话提一个方案问题，2 秒内返回回答，卡片显示「直询」、模型与独立用量。
- **按步数**（间隔 2）：带 `read` 工具的任务在第 2 步触发审阅，建议同步追加进本步消息（`delivered=true`），用量独立记账。
- **按时间**（15 秒）：主模型仍在执行长工具调用期间，后台审阅已完成并 `inject` 成功（`delivered=true`）；另一轮审阅在回合结束后才完成，被标为「已过期 · 未注入」，没有唤醒主模型。
- **首席顾问主导**：主模型选项从 DeepSeek-V4.1-Flash 切到 DeepSeek-V4-Pro（模型选择器同步显示）；点击「按此建议执行」后状态回到 auto、主模型恢复 Flash、交接消息被主模型接收并执行。
- **设置 → 顾问模式**：页面加载、修改按步间隔为 6 并保存成功，`~/.dsh/advisor/settings.json` 落盘为 6；恢复 5 成功。
- **按需**：真实会话的 request header 中可见已注册的 `advisor` 工具（35 个工具中的一个）。

> 这些浏览器驱动脚本只用于本地验收，未放进仓库；仓库内可复跑的是上面的 105 项自动化测试。
