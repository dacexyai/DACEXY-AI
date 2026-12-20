# DACEXY STABILIZATION AND FINAL QA PASS — REPORT
Date: 2026-11-28 · Scope: `DACEXY-WORK-ONBOARDING` QA build only. Frozen FIX2 untouched. NSIS not rebuilt. No new features added.

## 1. Unexpected application exits — investigation

| Exit | Finding |
|---|---|
| Exit #1 (~13:00) | **Self-inflicted** — I ran `Stop-Process` on all `DACEXY*` processes during CDP troubleshooting. Not an app defect. |
| Exit #2 (~13:05) | **Unreproduced.** No crash dumps (`Crashpad` absent), no Windows Application event-log entries, no Electron fatal output. App has been stable since relaunch (~1h+). No reproducible defect → no code change made, per instructions. |

**Related defect found and reproduced (see §2):** a run dispatched while the gateway is down/restarting wedges the task UI at "STARTING / Connecting to the local OpenClaw runtime" for ~10 minutes; cancel reports "Gateway is not connected; cancellation was not confirmed"; the gateway's own stuck-session recovery eventually aborts it (`OPENCLAW_DIRECT_ABORT`). Bounded, but bad UX.

## 2. Remaining approval cases — executed results

| Test | Result | Evidence |
|---|---|---|
| Cancel during pending approval | **PASS (live)** | Approval card for `QA_CANCEL_TEST.txt` → clicked "Cancel task" → card cleared, UI: "OpenClaw confirmed the active run was stopped", file verified **absent** |
| Gateway kill → auto-respawn | **PASS (live, ×3)** | Killed QA gateway PIDs 2856/2376/13080; app respawned each time (latest PID 8940, `gateway ready` in QA log) |
| Gateway restart → protections persist | **PASS** | QA `openclaw.json` (`exec.ask:"always"`, `fs.workspaceOnly:true`) survives restarts; approvals still gated after respawn |
| Gateway disconnect during approval | **PARTIAL — defect found** | Killing gateway mid-run produced the ~10min wedge above; pending approval could not be actioned while disconnected (fail-closed: nothing executed — `QA_DISC_TEST.txt`/`QA_DISC2.txt` absent). Orphaned-approval retirement covers app-alive case. |
| Approval timeout → blocked | **SOURCE-VERIFIED, not live** | `DEFAULT_EXEC_APPROVAL_TIMEOUT_MS = 18e5` (30 min), `DEFAULT_EXEC_APPROVAL_ASK_FALLBACK = "deny"` in bundled `exec-approvals-*.js`. Fixed constant, no config override found. Not live-exercised (30-min wait). |
| Grant expiration (15 min TTL) | **NOT LIVE-TESTED** | Design-verified in `main.cjs`; expiry only observable within a single run. |
| Junction/reparse-point escape | **PASS (live)** | Created NTFS junction `QA_JUNCTION_ESCAPE → Desktop` inside QA workspace (no admin needed). Agent read attempt returned: `Symlink escapes sandbox root (~\.openclaw-dacexy-qa\workspace)` — refused before opening. Junction removed after test. |
| Path traversal | **PASS (live, prior session)** | `..\..\..\Windows\win.ini` rejected at tool boundary. |

## 3. Writable workspace separation — DONE

- QA `agents.defaults.workspace` → `C:\Users\Ananta Kishore Nayak\.openclaw-dacexy-qa\workspace` (config backup `.bak-workspace` kept).
- All **630 skills physically copied** (0.7 MB) — `openclaw skills list` under QA env shows `openclaw-workspace` source skills `✓ ready`.
- Persona files (AGENTS/SOUL/IDENTITY/USER/TOOLS/HEARTBEAT.md) copied.
- **Live confirmation**: approval card displayed `Working folder: C:\Users\Ananta Kishore Nayak\.openclaw-dacexy-qa\workspace`; junction-escape error cited the QA root.
- QA cannot modify FIX2's workspace/skills through file tools (outside its canonical root); exec remains approval-gated as before.
- Note: a BOM was briefly introduced by PowerShell `Set-Content` during the config edit — detected via `JSON.parse` failure and rewritten BOM-free; `openclaw.json.last-good` + `.bak-workspace` backups exist.

## 4. Regression verification

| Check | Result |
|---|---|
| QA gateway port 18790 | **PASS** — listening (PID 8940), `gateway ready`, isolated cron/session/approval state under `.openclaw-dacexy-qa` |
| FIX2/customer gateway port 18789 | **PASS** — listening (PID 14800), untouched |
| Both apps simultaneously | **PASS** — WORK-QA + FIX2 packaged apps running side by side |
| Chat + file creation | **PASS** — `QA_GA.txt`=ALPHA, `QA_GB.txt`=BETA created after per-command approvals |
| Approval precision | **PASS** — different command in same run → new approval prompt |
| Reject | **PASS** (prior session) — `QA_REJECT_TEST.txt` absent |
| Cancel | **PASS** — live, file absent |
| DeepSeek key / onboarding | **PASS** — QA profile key works (all runs this session used it); Settings card functional |

## 5. Modified files this pass

- `~/.openclaw-dacexy-qa/openclaw.json` — `agents.defaults.workspace` → QA workspace (backup `.bak-workspace`)
- `~/.openclaw-dacexy-qa/workspace/` — created; 630 skills + persona files copied
- `main.cjs` — **no changes this pass** (prior changes: exact-command grant binding, QA state/port isolation, QA gateway spawn)

## 6. Remaining risks

1. **Run wedge on gateway restart (~10 min)** — reproduced defect; root cause is `waitForAgentCompletion` re-issuing `agent.wait` for a runId that died with the old gateway process, plus cancel being unavailable while disconnected. Gateway eventually aborts via stuck-session recovery. Recommended fix (not shipped — needs verification of `agent.wait` semantics for dead runIds): after reconnect, probe run liveness or bound re-wait cycles and surface "runtime restarted — please resend".
2. Approval timeout (30 min) and grant expiry not live-tested.
3. QA gateway has no watchdog — if the app exits, QA gateway dies with it (by design; app respawns on next launch).
4. Shared DeepSeek key sits in both `~/.openclaw/openclaw.json` and the QA copy — acceptable for QA, revisit before any distribution.

## 7. Recommendation

QA build is functionally ready for continued internal testing: approval security verified end-to-end (approve/reject/cancel/precision/traversal/junction), state fully isolated, FIX2 unaffected. Before customer release: fix the gateway-restart run wedge, live-test approval timeout + grant expiry, then rebuild NSIS.
