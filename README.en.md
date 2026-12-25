# dsh-advisor

[![CI](https://github.com/KevinZhangNothing/dsh-advisor/actions/workflows/ci.yml/badge.svg)](https://github.com/KevinZhangNothing/dsh-advisor/actions/workflows/ci.yml) [![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

[简体中文](./README.md) | English

> An independent advisor for the main model in DeepSeek Harness (DSH): on-demand review, step- or time-based review, or a consultant-led decision.

`dsh-advisor` adds a **🎓 顾问 (Advisor)** pill under the composer and a **Settings → 顾问模式** page for global defaults. It does not start a multi-agent system: an independent model call reviews key moments or answers direct questions without interrupting the main run, without tools, and without consuming the main conversation's token accounting.

> License: from v0.1.1 this project uses [MITNC-1.1](./LICENSE) (source-available, not OSI open source; see "License" below).

Built for **DSH 0.3.0-rc.5** (desktop / web), Node.js ≥ 22.19.

## Features

- **Per-session advisor settings** — on/off, advisor model, reasoning effort, intervention mode, timeout and intervals. Global settings only seed new sessions; existing sessions keep their own state.
- **Model catalog** — lists only models with configured credentials (`llm.listProviders/listModels`), merges configured models for custom endpoints, and shows reasoning efforts, vision support and context window. API keys and base URLs are never returned.
- **Four intervention modes**

  | Mode | Behavior |
  | --- | --- |
  | On demand (`auto`, default) | Registers a single `advisor` tool the main model can call at key moments. Repeating the same unchanged review is short-circuited. |
  | Every N steps (`step`) | A sidecar review every N model steps. Advice is appended to the same step through the `agent/pre-step` decision; a new user message restarts the count. |
  | Timed background (`time`) | While a turn is running, a background review every T seconds; it never blocks the current stream. Finished advice is delivered through `agent.inject` for the next step; advice that arrives after the turn is marked stale and not injected. |
  | Consultant-led (`led`) | Switches this session's main model to the chosen advisor (`agent.model.select`), starting in a read-only diagnosis phase. When you confirm, **按此建议执行** restores the original execution model and hands over the exact advice shown on the card (checked by `adviceId`). |
- **Ask the advisor directly** — a question gets an answer without interrupting the main model; copy it or pass it to the main model.
- **Advice card** — trigger, model, time, delivered / stale / truncated state, and separate token usage.
- **Guardrails** — per-turn review budget, timeout (10–300 s, skipped on timeout, covers capability resolution), output soft cap, and context budgeting that keeps the first human request plus recent turns.
- **Read-only first for consultant-led mode** (default on) — a `tools/pre-execute` guard uses an explicit allowlist of read-only tools (`read`, `glob`, `grep`, `terminal_read`, `timeline_*`, `schedule_list|view`, `team_task_list|get`, `session_search`, …). Writes, command execution, `web_search` / `web_fetch` / `lsp` and other external-egress tools are denied. The guard applies to the current agent only (derived subagents/teams are outside its scope).
- No custom session-log events and no telemetry; state lives in `~/.dsh/advisor/`.

## Screenshots

| Advisor pill and advice card below the composer | Session dialog: model / mode / direct question |
| --- | --- |
| ![dock and advice card](./docs/screenshots/dock-advice.png) | ![advisor dialog](./docs/screenshots/model-picker.png) |

![Settings → 顾问模式](./docs/screenshots/settings.png)

> **npm homonym notice:** the `dsh-advisor` package on npm is a different project (an omp advisor port). This project is distributed via GitHub; install with the GitHub spec below, not by bare package name.

## Install

With DSH 0.3.0-rc.5:

```bash
# Install from GitHub into the desktop profile
dsh plugin --profile desktop add github:KevinZhangNothing/dsh-advisor

# Or link a local checkout for development
dsh plugin --profile desktop add link:/absolute/path/dsh-advisor
```

Restart DSH (or reload the desktop app) after installing. The package declares `dsh.bundle.patch`, so both Host and Web parts activate on install.

The `0.2.x` APIs from early design notes have been replaced by 0.3.0 APIs; `engines.dsh` requires `>=0.3.0-rc.5 <1.0.0-0`, so older hosts reject the plugin instead of silently failing.

## Usage

1. Click the **🎓 顾问** pill under the composer in any session. The first click enables the advisor for that session.
2. Pick an advisor model (or "follow the current main model"), a reasoning effort, a mode and its interval.
3. Use **直接问顾问** at the bottom of the dialog to ask a question any time.
4. The latest advice appears in the card next to the pill. **让主模型按此建议继续** / **交给主模型参考** sends the confirmed advice as a user message tagged with the `dsh-advisor` source; the main model can then adopt it.
5. **Settings → 顾问模式** changes defaults for new sessions only; existing sessions are not rewritten.

### How the advisor works

- Each consultation is an isolated `ctx.llm.stream()` call: **no tools, no purpose, no sessionId** — usage is tracked separately and shown in the dialog, billed by each provider.
- The advisor receives a **plain-text transcript**: only messages with `source.kind === "user"` count as human requirements, tool output is separated as `TOOL_RESULT` and explicitly marked as data, hidden reasoning and reasoning blocks are never forwarded, and advice injected by this plugin is filtered out of later transcripts.
- Recent images are attached only when the advisor model supports vision and "keep image input" is on (up to two images; if the provider rejects images the request is retried once as text).
- Long reviews are capped at a paragraph boundary (≤ 2200 characters) and marked; `max-tokens` output is also marked.

### Security and privacy

- The local HTTP API `/dsh-advisor/api` and SSE route `/dsh-advisor/api/events` both use `auth: required` (DSH Web auth). Writes additionally require same-origin `Origin`, `Sec-Fetch-Site`, `X-DSH-Advisor: 1` and a JSON Content-Type; request bodies are limited to 64 KB.
- The catalog returns whitelisted fields only; errors and logs redact credential-like strings (`sk-…`, Bearer, api_key, …).
- State files are written with 0600 permissions and named by SHA-256 of the sessionId; controls characters are rejected. GET requests never create files for arbitrary ids.
- Both the `auto` tool and `led` mode respect the per-turn budget; only one review of a kind (review / direct) per session may run at once, with timeout and caller cancellation.
- Advisor output is advice: the main model and the human decide whether to adopt it.

### Local files

| Path | Contents |
| --- | --- |
| `~/.dsh/advisor/settings.json` | Global defaults for new sessions (`DSH_HOME` relocates this) |
| `~/.dsh/advisor/sessions/<sha256>.json` | Per-session state, latest advice, failed attempts, original-model record for restore |
| `~/.dsh/advisor/advisor.log` | warn/error only (`DSH_ADVISOR_DEBUG=1` enables debug); auto-rotated |

## Development

```bash
git clone https://github.com/KevinZhangNothing/dsh-advisor.git
cd dsh-advisor
npm ci
npm run check   # syntax + manifest + client dependency checks
npm test        # 105 node:test unit / integration / jsdom UI tests
```

- Zero third-party runtime dependencies; the client's only runtime `require` is `react`. React / react-dom / jsdom are test-only devDependencies.
- Host entry: `lib/index.js`; browser entry: `lib/client.js`.
- API contract and source references: `docs/dev/api-0.3.0.md`; review notes: `docs/dev/review-1.md`.
- Original design docs and reference skeletons live in `docs/` and `examples/`. `examples/*` is **historical only**, not shipped or tested; several calls were superseded by 0.3.0 APIs.

### Layout

```text
lib/index.js            Host entry: routes, HTTP actions, lifecycle, binding sync
lib/agent-control.js    AgentBinding: auto tool, pre-step, time timer, led switching, read-only guard
lib/consult.js          Isolated llm.stream runtime: timeout/cancel/cap/usage/capability lookup
lib/messages.js         Constructor for messages injected into the main conversation
lib/core/state.js       Defaults, validation, tolerant loading
lib/core/store.js       Atomic persistence + session subscription
lib/core/catalog.js     Model catalog (providers + metadata + config supplement)
lib/core/transcript.js  Plain-text transcript, human-message detection, trimming, image collection
lib/core/prompts.js     Consultant policy (L1) and review/direct contracts (L2)
lib/core/redact.js      Error redaction
lib/client.js           Dock + settings page (React.createElement, no JSX)
```

## Known limitations

- Supports DSH 0.3.0-rc.5 and later 0.3.x only (tested in an isolated `advisor-live` web profile started by the same desktop-host CLI, with real models). 0.2.x would need the old slot/model APIs; not supported.
- Web UI only: no TUI/CLI surface. Works with `dsh --profile web` and the desktop app.
- No image picker UI (follows images attached to the conversation); UI is Chinese, README is also available in English.
- Timed review has a 15-second minimum interval and is consumed via `agent.inject` on the next step; if the turn ends first, the advice stays in the card marked stale.
- Consultant-led mode is not offered as a new-session default (choose it explicitly per session with an explicit advisor model). While read-only is active, only tools on the explicit allowlist are allowed; after handoff all permissions return.
- One automated review per session at a time; direct questions and automatic reviews do not block each other (separate keys), but the same kind is skipped with a notice.
- Usage numbers are per-process and reset on restart; no metrics file is written.

## Verification

Automated (reproducible from the repo): `npm test` → **105 passing** (Node v25.5.0; state/store, catalog, transcript trimming, stream runtime, auto/step/time/led binding, HTTP/same-origin/SSE, jsdom client interactions); `npm run check` passes.

Live environment (isolated web profile + real DeepSeek models, driven by headless Chrome):

- The advisor pill appears in a new session; selecting an explicit model + reasoning effort updates the dialog and pill.
- **Direct question** answered in about 2 seconds; the card shows trigger, model and separate usage.
- **Step mode** (interval 2): a `read` task triggers a review at step 2; advice is appended to the step (`delivered=true`) with separate usage.
- **Time mode** (15 s): a background review completes and is `inject`-ed while a long tool call is running; a later review arriving after the turn was marked "stale · not injected" and did not wake the main model.
- **Consultant-led**: main model switched from DeepSeek-V4.1-Flash to DeepSeek-V4-Pro; confirming the card returned to auto, restored the Flash model and the main model received the handoff. Restarting DSH preserves the saved original model.
- **Settings → 顾问模式**: page loads, changing the step interval and saving persists `~/.dsh/advisor/settings.json`; reset works.
- **Auto mode**: the `advisor` tool appears in the live request header.

The browser-driven scripts are local acceptance aids and are not committed; the 105 automated tests are the reproducible part in the repository.

## License

Starting with **v0.1.1**, this project is licensed under the [MIT + No Capture License 1.1 (MITNC-1.1)](./LICENSE) — **source-available, not OSI open source**. The license text comes from [the-shop/mitnc v1.1](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE), with only the copyright holder replaced by the project author.

- For individuals, companies, researchers and almost everyone else, MIT-style rights are preserved: use, modify, merge, publish, distribute, sublicense and sell; you may also send your copy to any AI tool for your own purposes.
- Excluded are only AI labs and their controlled groups that train general-purpose/foundation models on public third-party works **and** either (i) block or degrade lawful public research while keeping an internal model unrestricted, or (ii) offer a frontier model only to invitation-only, vetted, government-selected or exclusive-partner groups without substantially equivalent public terms. Rights return after 30 consecutive publicly verifiable days of cure.
- This is not a blanket "no AI" license: ordinary AI use is unaffected; it targets the "No Capture" conduct above. It is incompatible with GPL/AGPL and OSI-only ecosystems; GitHub reports it as Other.
- **The v0.1.0 git tag and published tarball remain MIT** — granted permissions cannot be revoked. Versions from v0.1.1 onward use MITNC-1.1.
