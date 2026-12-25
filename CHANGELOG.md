# Changelog

All notable changes to `dsh-advisor` are documented here. Versions follow [Semantic Versioning](https://semver.org/).

## [0.1.1] - 2026-12-25

### Changed

- Relicensed from MIT to the **MIT + No Capture License 1.1 (MITNC-1.1)** — source-available, not OSI open source. Its conduct-based exclusion targets AI labs that train on public work while restricting public research or VIP-gating frontier access; everyone else keeps MIT-style rights. See [LICENSE](./LICENSE).
- The v0.1.0 tag and its published tarball remain MIT; granted permissions are not revoked. Versions from 0.1.1 onward use MITNC-1.1.
- Added a complete English README and a README-language switch; documented the screenshot manifest (`screenshots.json`) for DSH market storefronts; added the `dsh-plugin` repository topic.

## [0.1.0] - 2026-12-25

### Added

- Independent advisor runtime using an isolated `ctx.llm.stream()` call (no tools, no purpose, no sessionId) with separate token usage.
- Per-session advisor controls below the composer plus global defaults in **Settings → 顾问模式**.
- Four intervention modes: on-demand `advisor` tool (`auto`), step-based review (`step`), timed background review (`time`), and consultant-led mode (`led`) with original-model restore and card-accurate handoff.
- Direct questions to the advisor, advice card with trigger/model/delivered/stale/truncated state and copy / apply actions.
- Model catalog with credential-aware availability, reasoning efforts, vision flag, context window and configured custom-endpoint models.
- Context-budgeted plain-text transcript (first human request + recent turns), human-message tagging, tool-output isolation, hidden-reasoning exclusion, recent-image support with text fallback.
- Explicit read-only tool allowlist for the consultant-led phase; per-turn review budget, timeouts, output cap and credential redaction.
- Local state under `~/.dsh/advisor/` (atomic 0600 files, hashed session file names, corrupt-file backup), SSE updates, same-origin + JSON guards on the local API.
- 104 automated tests (unit, integration, jsdom UI) and CI for Node 22/24.

### Fixed

- Led-mode race where a mode change during capability lookup could leave the main model and guard in the old mode.
- Original execution model could be lost on failed restore, plugin dispose, restart or offline restore; now preserved and retried.
- Single-flight lock, timeout and cancellation now cover capability lookup; failed attempts count toward the per-turn budget.
- Advice handoff now transfers the exact advice shown on the card (validated by `adviceId`) and refuses while restore is pending.
- Image rejection reported as a finish error is retried once as text-only.
- Read-only guard no longer uses name-prefix guessing; egress tools are denied.
- Dark-mode contrast: primary buttons, switches and radios now use `button-primary-fill` + `label-primary-foreground` instead of the foreground-only `brand-primary` token.

### Security

- Local API requires DSH auth plus same-origin checks, `X-DSH-Advisor: 1`, JSON Content-Type and a 64 KB body limit.
- Transcript block markers are neutralized inside message bodies so tool output cannot forge a USER block.
- Catalog and logs redact credential-like strings; model metadata is whitelisted.
