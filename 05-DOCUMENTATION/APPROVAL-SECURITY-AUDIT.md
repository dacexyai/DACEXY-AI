# DACEXY WORK — Execution Approval Security Audit & Fix (2026-11-27)

Build: `DACEXY-WORK-ONBOARDING` (frozen FIX2 baseline untouched).
OpenClaw: 2026.7.1-2. Live config: `~/.openclaw/openclaw.json` (backup `.bak-approval-audit`).

## PHASE 1 — ROOT CAUSE (verified, not guessed)

The QA file-creation ran with **zero approval** for two compounding reasons:

1. **Ungated file tools.** `tools.profile:"full"` exposes `write`/`read`/`edit`
   tools that bypass `exec.approval` entirely — that system only gates the
   `exec` shell tool. Session transcript `753fa652-…jsonl` proves it: the agent
   called `write` → `C:/Users/…/Desktop/QA_ONBOARD_TEST.txt` succeeded with no
   approval event. `fs.workspaceOnly` was unset, so writes outside
   `~/.openclaw/workspace` were permitted.
2. **`exec.ask:"on-miss"`.** Even when the agent did use `exec`, commands
   matching OpenClaw's allowlist/safe-bin evaluation ran without asking.

## PHASE 2 — FIXES APPLIED

### OpenClaw config (`~/.openclaw/openclaw.json`)
- `tools.exec.ask`: `"on-miss"` → `"always"` — every exec call now requires a
  decision (confirmed-valid path; `openclaw doctor` → Errors: 0).
- `tools.fs.workspaceOnly: true` — file tools confined to the agent workspace;
  writes outside (Desktop, etc.) are rejected and the agent must use `exec`,
  which is approval-gated. (Schema note: `agents.defaults.tools` and
  `agents.list[].tools` both rejected `tools` — correct path is top-level
  `tools.fs`.)

### `electron/main.cjs` (WORK copy)
- Task grant upgraded from run-scoped to **executable-pattern-bound**:
  `commandBin()` extracts the command's tool binary; `activateTaskGrant`
  seeds `grant.bins`; `maybeAutoApproveTaskGrant` auto-approves only commands
  whose bin was already approved in this task — different/unparseable
  commands re-prompt (fail-closed). Manual approvals add their bin to the
  grant. Grant still bound to sessionKey+runId+15min TTL+cap 100; revoke on
  reject/cancel/run-end retained.

## PHASE 3 — E2E TEST RESULTS (executed via CDP-driven UI)

| Test | Result | Evidence |
|---|---|---|
| Protected file creation → prompt | **PASS** | `write` tool rejected ("Path escapes sandbox root"); agent fell back to `exec`; approval card showed `Set-Content … QA_APPROVAL_TEST.txt` |
| Approve → file created+verified | **PASS** | File on disk `QA APPROVED` (11 bytes); agent verified byte dump; second verify command correctly re-prompted (different bin shape → fail-closed) |
| Reject → no execution | **PASS** | Approval `49bc61eb…` denied; agent: "denied — nothing was executed"; `QA_REJECT_TEST.txt` confirmed ABSENT |
| Unrelated command in same task → new approval | **PASS** | Verify command (`$p=…; Get-Item…`) did NOT auto-approve — new prompt appeared |
| New task → new approval | **PASS** | Reject-test task prompted independently (no grant carryover) |
| exec.ask=always coverage | PASS | Every exec call produced `exec.approval.request` in gateway log |
| Cancel / timeout / disconnect fail-closed | PARTIAL | Revoke-on-cancel/run-end code in place; timeout path not exercised live (approvals resolved in seconds) |
| Gateway restart → protection persists | PASS | Config survived restart; post-restart run prompted correctly |
| Approval service failure → blocked | NOT TESTED | Code path: `maybeAutoApprove` resolve failure leaves prompt pending (fail-closed by design) |

## Remaining gaps (honest)

- `read` tool still reads outside workspace ungated (read-only; privacy
  consideration, not execution risk).
- `commandBin` is heuristic — exotic command shapes may over-prompt
  (safe direction) or, rarely, share a bin with an approved command
  (documented limitation; per-command hash binding would need OpenClaw patch).
- Timeout/disconnect fail-closed paths implemented but not live-tested.
- Config change affects FIX2 app too (shared `~/.openclaw`) — security
  improvement applies to both; disclosed.
