# DACEXY AI — Runtime Execution Failure: Diagnosis Report

Baseline: `DACEXY-AI-1.1.1-FIX2-REPAIRED` (OpenClaw Gateway v2026.7.1-2, port 18789).
All findings verified against the live gateway on this machine (PID 16620) and the
installed OpenClaw `dist/` sources.

## PRIORITY 1 — Approval / execution handoff: ROOT CAUSE FOUND (hypothesis A)

The request never reaches the renderer. Two independent defects compound:

### Defect 1a — `Origin` header strips ALL granted scopes
`desktop/electron/main.cjs` `gatewayConnectSocket()` sent
`Origin: http://127.0.0.1:18789` on the WS upgrade. The gateway treats any
Origin-bearing client as a browser-origin client, so
`shouldSkipLocalBackendSelfPairing()` returns false and
`clearUnboundScopes()` empties `connectParams.scopes`.

Reproduced live (probe: `approval-probe.cjs` in Downloads):

| Connection | Origin header | Granted scopes |
|---|---|---|
| agent / dacexy-noorigin | none | `[operator.read, operator.write, operator.approvals]` |
| dacexy-plain (= old DACEXY) | sent | `[]` |

With `scopes=[]` every scoped RPC fails — exactly the logged errors
`missing scope: operator.approvals` (`exec.approval.list`) and
`missing scope: operator.write` (`agent`).

### Defect 1b — approval events are invisible to a plain approvals-scope client
Even with scopes granted, the gateway broadcasts `exec.approval.requested`
only to connIds passing `isApprovalRecordVisibleToClient()`
(`dist/approval-shared-BKEyXMsJ.js`). A client is visible only if it has
`operator.admin`, is `internal.approvalRuntime`, shares the requester's
device id, or its device id is in `approvalReviewerDeviceIds`. The agent's
exec tool calls `exec.approval.request` via `callGatewayTool()` with a device
identity (`dist/gateway-CvsJ0gY0.js`), so `requestedByDeviceId` is set and a
device-less DACEXY client is filtered out — it never sees the event, and the
record is excluded from `exec.approval.list` backfill too.

Additionally, when NO visible approval client exists the gateway expires the
record with `no-approval-route` and the exec tool gets `decision:null`. In the
field incident a channel/approval-runtime client WAS connected
(`internal.approvalRuntime` sees everything), so the route existed
(`deliveryRoute:"approval-client"` — reproduced), the approval stayed pending
for the full 30-minute `DEFAULT_EXEC_APPROVAL_TIMEOUT_MS`, the exec tool sat in
`exec.approval.waitDecision`, the session diagnostic classified it
`blocked_tool_call`, and `abort_embedded_run` fired at ~380 s →
`OPENCLAW_DIRECT_ABORT`. The subprocess never even spawned — the block was
entirely in the approval wait (hypothesis A + E combined; B/C/D ruled out).

### Fix applied (main.cjs only, no auth weakened)
1. Removed the `Origin` header from the WS upgrade — native backend clients
   (OpenClaw CLI included) do not send it; token auth + loopback checks are
   unchanged.
2. Added `readApprovalRuntimeToken()`: derives
   `HMAC-SHA256(execApprovals.socket.token, "openclaw:gateway-approval-runtime-token:v1")`
   from `~/.openclaw/exec-approvals.json` — byte-identical to
   `dist/operator-approval-runtime-token-C4_aKCYZ.js` — and sends it as
   `auth.approvalRuntimeToken`. The gateway then marks the client
   `internal.approvalRuntime` (`message-handler-CzwI6JjW.js` ~line 1767), which
   is the designed privileged path for local operator approval clients
   (same mechanism `createOperatorApprovalsGatewayClient` uses). Still requires
   the gateway shared secret, loopback locality, `gateway-client`/`backend`
   client identity, and `operator.approvals` scope.

### Live verification (approval-probe.cjs)
- `dacexy-fixed` (no Origin + approvalRuntimeToken): connect OK with all three
  scopes; `exec.approval.list` OK; received `exec.approval.requested`
  (id `1f42fc38-…`); `exec.approval.resolve {decision:"deny"}` → `{ok:true}`;
  requester's `exec.approval.waitDecision` returned `decision:"deny"`.
- `dacexy-plain` (old behavior): `scopes=[]`, `missing scope` errors, zero
  approval events — reproduces the production failure exactly.
- `node --check main.cjs` → SYNTAX_OK.

NOT TESTED end-to-end through the Electron UI (requires rebuilding the app);
the packaged copy at `desktop/release/DACEXY AI-win32-x64/resources/app/electron/main.cjs`
is still the old build and must be rebuilt for the fix to ship.

## PRIORITY 2 — Windows exec tool
The 380 s stall was NOT the subprocess: the exec tool never reached spawn; it
was blocked in `exec.approval.waitDecision`. Spawn defaults are safe:
`stdinMode: "pipe-closed"` unless PTY (`bash-tools.exec-runtime-u4DiNcL4.js`
~line 772), so stdin cannot block. Once approval resolves, execution proceeds
through OpenClaw's supervisor — no DACEXY-side change needed. Full subprocess
regression (marker echo, exit code, orphan check) = NOT TESTED (needs the
rebuilt app + a real agent run).

## PRIORITY 3 — Gateway availability
- "Task Ready while port 18789 is down" is expected/cosmetic: the scheduled
  task action is `gateway.vbs`, which fires `gateway.cmd` and exits
  immediately; the node gateway keeps running detached. Ready ≠ listening.
- Watchdog (`dacexy-gateway-watchdog.ps1`) logic is sound: single-instance
  file lock, 300 s cold-start window, 600 s stalled-process kill, throttled
  task starts, last-resort direct launch. `gateway.cmd` already carries the
  `<nul` stdin patch + console log redirection.
- Real defect observed in logs: repeated cold starts produced ZERO
  `gateway-console.log` output (hang before "loading configuration"), and the
  running gateway suffered event-loop stalls (`fetch-timeout … timer delayed
  144767ms`, `eventLoopDelayMaxMs` seconds) during which the TCP backlog filled
  and the watchdog's 2 s `PortUp` probe failed — looking like "port down"
  while the process was alive. The watchdog eventually recovered (18:33 healthy).
  Likely contributors inside OpenClaw startup: npm update-check fetch to
  registry.npmjs.org and synchronous plugin/skill discovery. These are inside
  the OpenClaw package, not DACEXY scripts — no safe installer-side fix without
  patching vendor code; recommend a follow-up to disable the startup update
  check / prewarm via OpenClaw config if it recurs.
- NOT TESTED: reboot persistence, duplicate-process check under load.

## Changed files
- `fe/dacexy/desktop/electron/main.cjs` — removed WS `Origin` header; added
  `readApprovalRuntimeToken()` and `auth.approvalRuntimeToken` in connect params.

## Regression status
- Simple DeepSeek chat: unaffected (same `agent` RPC path; scopes now actually granted).
- Thinking fallback (`thinking-level.cjs`): untouched.
- 630 skills / installer / watchdog / auth: untouched.
- Approval prompt E2E, approve/deny execution, file creation, cancel, gateway
  restart recovery: NOT TESTED — blocked on rebuilding the Electron app.
