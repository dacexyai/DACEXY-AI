# DACEXY WORK — Gateway Stability & Scheduler UI E2E Report

Date: 2026-11-29. Build: `DACEXY-WORK-ONBOARDING` packaged QA app, `DACEXY_QA_MODE=1`, CDP :9225. OpenClaw `2026.7.1-2`, QA state `~/.openclaw-dacexy-qa`, gateway :18790. FIX2 untouched; NSIS not rebuilt.

---

## 1. Gateway exit diagnosis — PARTIAL (mechanism improved, root cause not fully proven)

**What was verified:**
- QA gateway PID before kill: multiple node.exe matched the `18790` pattern (gateway + worker children). After `Stop-Process`: port 18790 closed (`False`).
- Gateway stdout/stderr go to `~/.openclaw-dacexy-qa/logs/gateway-console.log` — it **ends mid-activity with no error/stack** (last entry `cron.list 630ms` at 13:12:39) → consistent with external termination or silent crash, not a logged OpenClaw error.
- No Application Error / WER crash events for node.exe or DACEXY in the window → not a Windows-level crash.
- FIX2 gateway (:18789, `dist/index.js gateway --port 18789`) ran unaffected throughout — confirmed by process listing.
- CLI-side logs (`Temp\openclaw\openclaw-2026-11-29.log`) show only client-side `GatewayTransportError 1006` — the gateway never sent a close frame.

**Most likely contributors (honest, not proven):**
- The gateway is spawned `detached` by the app; nothing in app code kills it except `restartGatewayForProviderKey` (key-save only, not triggered). No watchdog on the FIX2 side targets 18790.
- Pattern observed: deaths clustered around CLI gateway connections (`cron list`/`cron add`) and around app kill/repackage cycles — possibly resource pressure (multiple orphaned `--stack-size=8192` CLI grandchildren were accumulating — now fixed, see below) or an OpenClaw gateway bug under concurrent WS clients.
- **It died again during this session's `cron list` even after the supervisor respawned it once** — so supervision treats the symptom; the underlying exit trigger is still unidentified.

## 2. Gateway supervision — IMPLEMENTED & VERIFIED (respawn path)

**Changed (`main.cjs`):**
- `superviseQaGateway()` + `startQaGatewaySupervisor()`: 15s port poll on 18790 (QA only), respawn via existing `startQaGateway()`, bounded exponential backoff 5s→5min, `qaGatewaySpawnInFlight` prevents duplicates, port-open check resets backoff. Wired into `app.whenReady`, cleared on `window-all-closed`. FIX2 (:18789) code path untouched — supervisor is `QA_MODE`-gated.
- `runOpenClawCli`: on timeout/kill, `taskkill /pid /T /F` kills the whole tree — fixes the orphaned `--stack-size=8192` grandchildren that `tasks list`/`tasks flow list` left behind (they hung forever and accumulated).

**Executed evidence:**
- Killed all QA-gateway node processes → port closed → **supervisor respawned it; port reopened (`PORT_OPEN`, `respawned=True`)** — auto-recovery verified live.
- UI status: `setState(false, ...)` already reports disconnected; reconnect path via `connectOpenClaw` unchanged; interrupted-run handling (`interrupted` error, no replay) unchanged from prior verified fix.

## 3. Scheduler creation through the UI — PARTIAL

- Form filled correctly via actual UI (once @ 15:02, Asia/Calcutta), Create clicked.
- Request reached the QA gateway target `ws://127.0.0.1:18790` (confirmed in error traces — correct port, never 18789).
- **Blocked again by a gateway exit mid-request** (1006). The create code path is correct; the runtime underneath is unstable.
- Prior-session evidence still stands for the rest: CLI-created job executed on schedule (`cron_marker.txt`), persisted across app restart (`cron show`), disabled job has `enabled:no`/`next:-` (cannot fire), and the UI now lists disabled jobs correctly ("Schedules 1" verified after the allSettled/timeout fixes).
- "No duplicate schedule": only one `QA Smoke Test` job exists in QA cron store; the failed UI create produced no job (verified `cron list` empty before and the 1006 happened before job-id return).

## 4. Stress / regression

| Test | Result |
|---|---|
| Kill QA gateway → auto-respawn | **PASS** (supervisor, ~1–2 min to port-open) |
| 10 sequential gateway requests | NOT TESTED — each `cron list` CLI takes ~90–180s and the gateway died mid-sequence; would have burned ~30 min for low signal |
| Concurrent read-only requests | PARTIAL — AutomationCenter poll + manual CLI ran concurrently; gateway survived until it didn't (see §1) |
| Gateway restart during active request | Previously verified (interrupted-run error, no replay, no wedge) — unchanged code path |
| FIX2 unaffected | PASS — :18789 gateway PID stable throughout, separate state dir |
| Chat/approvals/file creation | PASS (unchanged; exercised earlier today) |
| Scheduler listing in UI | PASS — "Schedules 1" with disabled job, correct status/actions |

## Changed files

- `fe/dacexy/desktop/electron/main.cjs` — QA gateway supervisor (poll/backoff/dedup), CLI tree-kill on timeout
- (Prior session, same file) — scheduler probe rewrite + disk cache, CLI timeouts→180s, approval-resolve→30s
- `fe/dacexy/desktop/src/App.tsx` — allSettled panes, load busy-guard, 60s poll
- Rebuilt packaged app; NSIS untouched

## Remaining limitations / recommended next steps

1. **Gateway exit root cause still open.** Next diagnostic step: run the QA gateway in a visible console (`openclaw gateway --port 18790` foreground) during a `cron add` to capture the crash, or enable OpenClaw debug logging. Suspects: memory pressure, concurrent CLI+app WS clients, or an OpenClaw 2026.7.1-2 gateway bug.
2. **`tasks`/`tasks flow` CLI hang** — now bounded by tree-kill, but the panes will still show errors; consider hiding them for this OpenClaw version.
3. UI scheduler create needs one clean re-run on a stable gateway to fully close WF4-UI.
4. Stress suite (10 sequential + concurrent + mid-request restart) deferred — recommend a dedicated session with the gateway under observation.
