# OPENCLAW CAPABILITY INVENTORY — DACEXY WORK AUDIT

Date: 2026-11-29. Runtime audited: **OpenClaw 2026.7.1-2 (build 0790d9f)** at `C:\Users\Ananta Kishore Nayak\AppData\Local\DACEXY\npm-global\node_modules\openclaw\` (`openclaw.mjs` → `dist/index.js`). QA state `~/.openclaw-dacexy-qa`, prod state `~/.openclaw`. All findings below are from live inspection/execution this session, not docs.

---

## A. Version & build
- **v2026.7.1-2 (0790d9f)** — globally installed under `%LOCALAPPDATA%\DACEXY\npm-global\`, invoked by Electron via `node openclaw.mjs` (`findOpenClawEntry`, main.cjs ~L1118).
- Requires Node ≥22.22.3 <23 / ≥24.15 <25 / ≥25.9 — enforced by `findSystemNode()` (uses `C:\Program Files\nodejs\node.exe`).

## B. Plugins/extensions — 8 loaded (from gateway startup log: "8 plugins: browser, canvas, device-pair, file-transfer, memory-core, ollama, phone-control, talk-voice")

Plugin skill dirs also present in `~/.openclaw-dacexy-qa/plugin-skills/`: `acp`, `acp-core`, `agents`, `audit`, `auto-reply`, `browser-automation`, `canvas` (+ more truncated).

| Plugin | Purpose | Status | Config/credentials | Windows | DACEXY exposes? | Tested? |
|---|---|---|---|---|---|---|
| browser | Playwright/CDP browser automation | **Loaded, working** | none (local Chrome :18801) | ✅ | ✅ via agent tools | ✅ form submit verified (httpbin) |
| canvas | Canvas/visual workspace | Loaded | — | ✅ | Partial | ❌ |
| device-pair | Pair mobile/desktop devices | Loaded | device pairing | ✅ | ❌ | ❌ |
| file-transfer | File send/receive | Loaded | — | ✅ | ❌ | ❌ |
| memory-core | Persistent memory | Loaded | — | ✅ | ✅ (advisor memory, migration 009) | Partial |
| ollama | Local LLM provider | Loaded | optional local Ollama | ✅ | ❌ (DeepSeek used instead) | ❌ |
| phone-control | Phone device control | Loaded | paired phone | ✅ | ❌ | ❌ |
| talk-voice | Voice/TTS | Loaded | voice provider creds | ✅ | ❌ | ❌ |

Gateway RPC methods verified live: `agent.wait`, `chat.history`, `chat.abort`, `exec.approval.requested/resolve/list`, `cron.*`, `tasks.*`, `automations.*`.

## C. Built-in tools & restrictions
- `tools.profile: "full"` — all tool groups available to agent.
- `tools.exec`: `host:"gateway"`, `security:"allowlist"`, **`ask:"always"`** — every shell command prompts (verified live).
- `tools.fs.workspaceOnly: true` — read/write/remove/mkdirp/apply_patch confined to `~/.openclaw-dacexy-qa/workspace`; traversal/symlink/junction escapes verified blocked (fs-safe realpath+hardlink checks).
- `read` outside workspace: blocked; `exec` is the only escape path and it's approval-gated.
- No tool groups found disabled by profile; restrictions are exec-approval + fs-sandbox only.

## D. Skills
- **630 skill directories** copied into QA workspace (`workspace/skills/`), verified `✓ ready` via `skills list`.
- **Duplicates confirmed:** many `crm-*-2` through `crm-*-5` variant families + `hr-schedule-interview-2/3/4` — real distinct count lower; dedupe needed before marketing claims.
- Not all 630 are validated executable — audit counted presence, not per-skill workflow testing.

## E. Capability categories

| Category | Status | Evidence |
|---|---|---|
| Computer control/terminal | ✅ Working+tested | exec gated by approvals; file creation verified |
| Files/office docs | ✅ Working+tested | xlsx/docx/csv generated & independently verified |
| Browser automation | ✅ Working+tested | example.com read + httpbin form submit verified; loopback/private-IP blocked by SSRF policy (by design) |
| Web search/fetch | ⚠️ Partial | `web_fetch` works public; private IPs blocked; `web_search` present in toolset |
| Messaging/comms | ❌ Missing | no mail/WhatsApp/Slack plugin loaded; `channels: null` in config; delivery `announce->last` fails closed ("no configured channels") |
| Voice/audio | 🔌 Installed, untested | talk-voice plugin loaded; needs provider creds |
| Image/video | 🔌 Partial | canvas plugin; no dedicated media pipeline tested |
| Memory/sessions | ✅ Working | memory-core plugin; advisor_messages table; session persistence verified |
| Cron/background | ✅ Working+tested | cron add/list/runs/show/disable; fired on schedule; persists restart; supervisor+watchdog fixed |
| Multi-agent/sub-agents | 🔌 Available | `agents` plugin dir + `agent` CLI; not exercised in UI |
| External app integrations | ❌ Missing | no Gmail/calendar/CRM connectors loaded |
| Device nodes/mobile | 🔌 Installed, untested | device-pair + phone-control plugins; needs paired device |
| Plugin/skill mgmt | ✅ Partial | skills load (630); `skills list` works; workshop dir exists |
| Gateway/runtime mgmt | ✅ Working+tested | WS RPC, auto-respawn supervisor, port isolation 18789/18790 |

## F. vs official inventory / upstream
- Bundled **2026.7.1-2** is recent; cannot diff against upstream changelog without network fetch — newer capabilities (if any) require runtime upgrade, which rules forbid now.
- Notable absences vs typical OpenClaw feature set: **channel adapters** (Slack/Discord/Telegram/WhatsApp), **email**, **calendar** — none installed.

## G. Capabilities needing paid API / external accounts / hardware / manual config
- DeepSeek API key (already configured, paid)
- Voice (TTS provider creds), messaging channels (account linking), device-pair/phone-control (physical phone), ollama (local install optional), canvas (display)
- macOS/Linux-only or special hardware: none identified as required; all plugins loaded on Windows

## H. Capability matrix (statuses per requested legend)

1. **Working & tested:** exec/file-creation, approvals (allow/deny/timeout/grant-expiry), fs sandbox, Excel/docs automation, browser read+form submit, cron schedule/persist/restart, chat, gateway supervision, QA/FIX2 isolation
2. **Installed but disabled:** ollama (provider unused), talk-voice, canvas (loaded, unused)
3. **Available but not integrated:** device-pair, phone-control, file-transfer, sub-agents/`agents` plugin, ACP plugins, audit/auto-reply plugin-skills
4. **Missing, needs implementation:** email, calendar, messaging channels (Slack/WhatsApp/Telegram), CRM connectors
5. **Requires external creds/hardware:** voice, phone-control, messaging, ollama-local
6. **Unsupported on Windows:** none confirmed
7. **Blocked by security config:** loopback/private-IP browsing & web_fetch (SSRF — intentional), outside-workspace file tools (workspaceOnly — intentional)
8. **Not verified:** canvas, device-pair, phone-control, file-transfer, sub-agents, ACP, audit, auto-reply, image/video pipeline, web_search depth, 600+ individual skills' executability

## PRIORITIZED IMPLEMENTATION PLAN (toward parity)

1. **P0 — Messaging/channels:** install+configure at least one channel adapter (e.g., Telegram/Slack) so automations can deliver results; currently `delivery.mode=announce` fails closed with no channel.
2. **P0 — Skills dedupe:** consolidate `crm-*-2..5`, `hr-*-2..4` duplicates; validate top ~50 business skills actually execute.
3. **P1 — Email/calendar:** add Gmail/calendar plugin or MCP server; highest business value, currently absent.
4. **P1 — Sub-agent orchestration:** expose/test `agents` plugin for parallel task flows (task-flows pane exists but `tasks` CLI hangs in this version — needs upstream check).
5. **P2 — Voice/canvas/device:** optional; require creds/hardware; defer.
6. **P2 — Web search verification:** confirm `web_search` provider configured (needs search API key?) — currently unverified.
7. **P3 — Runtime upgrade evaluation:** only after NSIS installer work; assess 2026.7.1-2 → latest for new capabilities.

**Bottom line:** core agent loop, approvals, sandboxing, files, browser, and scheduling are production-verified. The gap to "full capability" is primarily **external integrations** (messaging/email/calendar) and **unverified plugin surface** — not the runtime itself.
