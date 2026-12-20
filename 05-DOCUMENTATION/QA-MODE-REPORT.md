# DACEXY WORK — QA MODE + ONBOARDING E2E Report (2026-11-27)

Build: `DACEXY-WORK-ONBOARDING\fe\dacexy\desktop\release\DACEXY AI-win32-x64`
(FIX2 frozen baseline and its `%APPDATA%\DACEXY AI` profile untouched.)

## HTTP 500 root cause

- `POST https://dacexy-ai.onrender.com/api/v1/auth/login` is reachable.
- Validation works: malformed email → **422** (Pydantic detail).
- Valid-format wrong credentials → **500 "Internal Server Error"** (bare).
- `/api/v1/health` → **200** — service is up.
- **Root cause: server-side exception inside the login handler** (credential
  lookup/DB path), not client, network, or Render cold-start. Requires Render
  logs to pinpoint; the endpoint needs a backend fix or the auth dependency
  (DB) is down. Client cannot remediate.

## Changed files (WORK copy only)

| File | Change |
|---|---|
| `electron/main.cjs` | `QA_MODE`/`QA_FORCE_ONBOARDING` env gates at top; `app.setPath("userData", %APPDATA%/"DACEXY AI QA")` when QA — fully isolated profile; `setup-status` returns `qaMode`/`forceOnboarding`; `setup-save-key` accepts QA-only `__reuse_config__` sentinel (re-saves existing config key, gated by QA_MODE) |
| `electron/preload.cjs` | exposes `qaMode` flag |
| `src/App.tsx` | `QA_ACCOUNT` stub bypasses Login when `qaMode`; `LOCAL TEST MODE — LOGIN DISABLED` banner in titlebar AND wizard; `needsSetup` honors `forceOnboarding` |
| `src/styles.css` | `.qa-banner` style |

QA mode can only activate via `DACEXY_QA_MODE=1` env at process launch —
not settable from UI/config; production builds are unaffected.

## Test results (all executed, CDP-driven where noted)

| Test | Result | Evidence |
|---|---|---|
| Launch without login | **PASS** | CDP DOM: `hasLogin:false`, QA account "QA Tester / LOCAL QA" in shell |
| QA banner visible | **PASS** | `bannerText:"LOCAL TEST MODE — LOGIN DISABLED"` in wizard AND main shell |
| Isolated data dir | **PASS** | `%APPDATA%\DACEXY AI QA\` created; FIX2 `DACEXY AI` profile untouched |
| Onboarding appears (forced clean) | **PASS** | `DACEXY_QA_FORCE_ONBOARDING=1` → wizard shown despite existing config key |
| Validate + save key | **PASS** | sentinel `__reuse_config__` → real DeepSeek validation (200) → config write → DPAPI blob `provider-key.bin` (66 bytes) → wizard auto-dismissed |
| Gateway restart | **PASS** | port 18789 down during save → back up; `agent.wait`/`exec.approval.list` RPCs flowing on new conn; "Agent connected" in UI |
| Chat → real file creation | **PASS** | Sent task via composer; assistant replied "Done. Created C:\Users\…\Desktop\QA_ONBOARD_TEST.txt … verified"; file verified on disk: `QA OK`, 6 bytes |
| Approval prompt for that exec | **N/A — gate not engaged** | No `exec.approval.request` in gateway log; OpenClaw exec policy auto-allowed the command. NOT a DACEXY bypass (no grant was ever activated). Same caveat previously observed — exec ask-policy coverage should be reviewed in `openclaw.json` (`exec.security`/`exec.ask`) |
| FIX2 app unaffected | **PASS** | FIX2 processes still running; its profile dir untouched |
| Invalid-key error path | PASS (earlier) | DeepSeek 401 → "DeepSeek rejected this API key" |
| NSIS installer | NOT rebuilt (per instruction) | — |

## Remaining failures / work

1. **Backend login 500** — server-side; needs Render logs + fix before any release that requires sign-in.
2. Exec approval gate did not engage for a simple Set-Content command — verify OpenClaw `exec.ask`/`exec.security` policy actually prompts for writes on customer configs.
3. Task-grant E2E (one approval → multiple auto-approved calls) not exercised — needs a command that actually triggers the gate.
4. `install.ps1` still passes `--custom-api-key` on CLI args (separate installer fix pending).
