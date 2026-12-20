# FINAL QA TEST CLOSURE — REPORT
Date: 2026-11-28 · Scope: `DACEXY-WORK-ONBOARDING` QA build only. Frozen FIX2 untouched. NSIS not rebuilt. No production security weakened.

## Test 1 — Task-grant expiry: **PASS (automated harness on shipped code)**

Live E2E was impractical (requires the agent to repeat a byte-identical command after the TTL inside one run; DeepSeek wouldn't reliably produce it — 2 attempts burned). Instead a deterministic Node harness (`grant-harness.cjs`) extracted the **actual shipped functions** from `main.cjs` (`canonicalCommand`, `activateTaskGrant`, `taskGrantFor`, `maybeAutoApproveTaskGrant`, `revokeTaskGrant`, `TASK_GRANT_TTL_MS` with `DACEXY_QA_GRANT_TTL_MS=10000`) and executed them with stubbed `rpc`/renderer:

| Check | Result |
|---|---|
| No grant → approval prompts | PASS |
| Grant created on first approval; TTL override honored (10s) | PASS |
| Identical command within TTL → auto-approved (`allow-once` resolved) | PASS |
| Different command, same session → prompts | PASS |
| Different runId → prompts | PASS |
| **Expired grant → identical command requires fresh approval; grant deleted; NO resolve call issued** | PASS |
| New approval after expiry creates a fresh grant | PASS |

Observation (fail-closed, safe): `canonicalCommand` strips only *outer* quotes — an inner-quote variant canonicalizes differently and re-prompts rather than auto-approving. Over-prompting is the safe direction.

## Test 2 — Approval timeout: **PASS (live, actual deny/abort path)**

Live test executed (approval left pending, no user action):

- Approval requested ~14:40 IST for `echo TIMEOUT_TEST > ...\Desktop\QA_TIMEOUT_TEST.txt` (card visible, `Allow once`/`Deny` only).
- Gateway log shows the approval's `exec.approval.waitDecision` ran **364s**, then stuck-session recovery classified the run `blocked_tool_call`/`stalled` (age 366s) and issued `abort_embedded_run` → run aborted (`OPENCLAW_DIRECT_ABORT`), approval card cleared.
- **`QA_TIMEOUT_TEST.txt` verified ABSENT** — the protected operation never executed. Fail-closed confirmed on the real wire path.
- Honest note: the observed ceiling was **~6 minutes via the gateway's stall detector**, not the 30-min `DEFAULT_EXEC_APPROVAL_TIMEOUT_MS` constant — a pending approval counts as a stalled session and gets aborted first. Both paths deny; the practical timeout is shorter than the constant.
- **Production policy unchanged**: no DACEXY or config override added; vendor constant and stall-recovery behavior untouched.

## Test 3 — Interrupted-run error (`err.interrupted`): **PASS (automated harness on shipped code)**

`wait-harness.cjs` extracted the shipped `probeAgentRun`/`handleAgentWaitResult`/`waitForAgentCompletion`/`isDeadRunWaitResult` and drove them with scripted `agent.wait` responses:

| Check | Result |
|---|---|
| Dead runId (queue/providerStarted:false ×2 probes) + empty transcript → throws `interrupted` error with clear "runtime restarted…please resend" message | PASS |
| Dead runId BUT transcript has terminal reply → returns reply (no false interrupt, no false success) | PASS |
| Live run (timeoutPhase `gateway_draining`) → probe then full long wait → reply | PASS |
| Fast run → terminal in probe → exactly 1 RPC | PASS |
| Transport flap on probe → reconnect → recovered → reply | PASS |
| Aborted run → "Task stopped by user" throw, never success | PASS |
| **No automatic task replay** — only `agent.wait` calls issued; agent RPC never resubmitted | PASS |

Live corroboration (prior session): gateway killed mid-exec → task terminated with actionable error in ~2–3min instead of the old ~10-min STARTING wedge; partial file verified absent.

## Production safety confirmation

- `DACEXY_QA_GRANT_TTL_MS` is read **only when `QA_MODE`** — production builds ignore it entirely (15-min TTL hardcoded otherwise).
- Approval timeout remains the vendor 30-min constant; DACEXY adds no override.
- All changes confined to `DACEXY-WORK-ONBOARDING`; frozen FIX2 baseline untouched; NSIS not rebuilt.

## Remaining risks

1. Harness tests verify logic, not the full Electron↔gateway wire path; the live recovery test covered the wire path for the restart case, and the timeout test covered the wire path for pending approvals.
2. Canonical-command matching is exact-string — agents that reformat commands will re-prompt (safe, mildly more prompts).
3. A user who genuinely needs >6 minutes to decide an approval will see the run aborted by stall recovery — acceptable fail-closed behavior, but worth documenting for customers.
