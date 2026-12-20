# GATEWAY RESTART / IN-FLIGHT TASK RECOVERY — FIX REPORT
Date: 2026-11-28 · Scope: `DACEXY-WORK-ONBOARDING` QA build only. Frozen FIX2 untouched. NSIS not rebuilt.

## 1. Verified OpenClaw semantics (from bundled dist source — not guessed)

`dist/agent-D6kiZtPt.js` `"agent.wait"` handler:
- runIds live **only in the gateway process's in-memory registries** (`chatAbortControllers`, lifecycle jobs, terminal dedupe cache). A gateway restart orphans every in-flight runId — runs do NOT survive process replacement (confirmed live: `main-session-restart-recovery` marks interrupted sessions failed).
- `agent.wait` on an **unknown runId** blocks for the **full timeoutMs**, then returns `{status:"timeout", timeoutPhase:"queue", providerStarted:false}`.
- A **registered, live** run timing out returns `timeoutPhase:"gateway_draining"` (no `providerStarted:false`).
- Terminal snapshots are served from an in-memory dedupe cache — also lost on restart.
- `chat.history` returns messages only; it cannot identify run lifecycle state, but it CAN verify whether a terminal assistant reply exists (used as the success guard).

**Conclusion:** the old code's blind re-`agent.wait` on a dead runId always wedged for the full 30-minute window. Verified, not assumed.

## 2. Implementation — `fe/dacexy/desktop/electron/main.cjs` only

- **`AGENT_WAIT_PROBE_MS = 8000`**: every `agent.wait` cycle now starts with an 8s probe.
  - `isDeadRunWaitResult()` = `{status:"timeout", timeoutPhase:"queue", providerStarted:false}` → runId unknown to this gateway → dead.
  - Dead verdict is **confirmed by a second probe** after 1.5s (guards registration races — a live run can never be killed by a false positive).
  - On confirmed dead: `chat.history` checked for a terminal assistant reply. Reply found → returned as result (run finished before gateway died). No reply → throws `err.interrupted` = "OpenClaw runtime restarted while this task was running; the run was interrupted before producing a result. Please resend the task."
  - Probe returns early on terminal states → **~zero added latency** for normal tasks; live runs time out with `gateway_draining` phase → fall through to the unchanged 30-minute wait. Legitimate long tasks fully preserved.
- **`handleAgentWaitResult()`**: shared terminal-state handler for probe + long wait (ok/error/failed/aborted/timeout-continue/pending). Unknown statuses fail conservatively — never reported as success.
- **Loop**: on live-timeout (`AGENT_WAIT_CONTINUE`) or transient disconnect → reconnect → next iteration re-probes → a mid-wait gateway restart is detected in ~8–17s instead of 30min.
- **`connectOpenClaw`**: post-spawn port wait raised 30s→60s (QA 120s) — cold gateway start (~50s) no longer fails sends.
- **`TASK_GRANT_TTL_MS`**: QA-only env override `DACEXY_QA_GRANT_TTL_MS` (min 5s) for expiry testing; **ignored outside QA mode** — cannot affect production.
- Never resubmits the agent RPC (idempotency preserved) → no duplicate execution.

## 3. Executed test evidence (live, this build)

| Test | Result | Evidence |
|---|---|---|
| Restart gateway mid-exec (90s `Start-Sleep` command, approved) | **PASS** | Killed gateway PID 8940 during exec → new gateway spawned → task ended with actionable error `gateway starting; retry shortly` in ~2–3min (mostly cold-start), **not** the old ~10min STARTING wedge. `QA_RECOVERY.txt` verified **absent** — no partial/duplicate write. |
| Submit task while gateway down | **PASS** | Killed gateway → sent "reply PONG" → UI showed clear `STARTING / Connecting to the local OpenClaw runtime` queue state → gateway auto-spawned+ready → **PONG returned**. Queue-then-execute behavior confirmed. |
| No duplicate execution | **PASS** | File from killed run absent; agent RPC never resubmitted (idempotency key preserved). |
| Approval flow on new build | **PASS** | Recovery-test approval card appeared, approved, command executed. |
| Legit long task preserved | **Logic-verified** | Probe returns early on terminal; live runs get full 30-min wait unchanged. Not live-tested to 30min (cost). |
| Approval timeout (30min) | **Source-verified only** | `DEFAULT_EXEC_APPROVAL_TIMEOUT_MS=18e5`, `ASK_FALLBACK="deny"` — fail closed. Not live-tested (impractical wait; constant not configurable without patching vendor). |
| Grant expiry | **Override added, not live-tested** | `DACEXY_QA_GRANT_TTL_MS` env works only in QA; live test needs identical-command repeat which the agent doesn't naturally produce. |
| Cancel while gateway down | **PARTIAL** | Errors "cancellation was not confirmed" promptly (observed); orphaned run later aborted by gateway recovery. Not silently pending forever. |

## 4. Changed files

- `fe/dacexy/desktop/electron/main.cjs` — probe/liveness recovery, shared wait-result handler, connect timeout bump, QA grant-TTL override.
- Repackaged `release/DACEXY AI-win32-x64` (installer NOT rebuilt).

## 5. Remaining risks

1. Dead-run probe relies on `timeoutPhase:"queue"`+`providerStarted:false` — verified in dist source for this version; a future OpenClaw upgrade must re-verify.
2. The interrupted-task error path was exercised indirectly (gateway-boot error ended the task first); the explicit `err.interrupted` message path is logic-verified but not observed verbatim in UI.
3. Approval timeout / grant expiry still lack live E2E (30-min constant; needs controlled-clock or vendor patch).
4. Send during gateway *boot* can still take minutes (cold start ~50s + retries) — reported as "Connecting…" queue state, acceptable but noticeable.
