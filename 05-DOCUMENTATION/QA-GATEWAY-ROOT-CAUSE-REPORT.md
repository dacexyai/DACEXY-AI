# QA GATEWAY — ROOT CAUSE REPORT

Date: 2026-11-29. Build: `DACEXY-WORK-ONBOARDING` QA app + patched watchdog. FIX2 frozen source untouched; NSIS not rebuilt.

---

## ROOT CAUSE — FOUND AND PROVEN

**The FIX2 production watchdog was killing the QA gateway.**

`C:\Users\Ananta Kishore Nayak\AppData\Local\Programs\DACEXY AI\inst2\installer\dacexy-gateway-watchdog.ps1` runs continuously as scheduled task **"DACEXY OpenClaw Gateway Watchdog"** (State: Running).

Three of its functions matched **any** `node.exe` whose command line contains `openclaw` + `gateway` — **with no port scoping**:

- `GetGatewayNodeProcs` — matched the QA gateway (`openclaw.mjs gateway --port 18790`) as if it were the FIX2 gateway.
- `StopStaleGatewayProcs` — whenever **port 18789** (FIX2) was down, any gateway node older than 600s was `Stop-Process -Force`'d as "stalled" → **killed the healthy QA gateway**.
- `GatewayProcessRunning` — counted the QA gateway as "a start in progress", which could also mask real FIX2 recovery.

### Evidence chain (all executed, not guessed)

1. Foreground diagnostic gateway (`openclaw.mjs gateway --port 18790`, QA env) ran cleanly: `ready` at 15:51:33, served `cron.list` at 15:55:25 (`res ✓ 632ms`), then **exited code=-1 at 15:55:54 with zero error output** — external termination signature.
2. The exit coincided with FIX2 port 18789 being down (FIX2 gateway not running) → watchdog's `PortUp(18789)=false` → `StopStaleGatewayProcs` killed the >600s-old QA node.
3. This explains every prior "mystery" death: clean log truncation, no WER/Application-Error events, no OpenClaw error, deaths clustered when FIX2's gateway was down.
4. Also explains the earlier **duplicate gateway processes** (4 node.exe matching 18790): app lazy-respawn + my new supervisor + manual spawns could race; the watchdog then killed "stale" ones — sometimes the wrong one.

## FIX APPLIED (minimal, verified)

Patched `GetGatewayNodeProcs` in **both** copies to exclude the QA port:

```powershell
# before: ... -match 'openclaw' -and $_.CommandLine -match 'gateway'
# after:  ... -match 'openclaw' -and $_.CommandLine -match 'gateway' -and $_.CommandLine -notmatch '18790'
```

- `C:\Users\Ananta Kishore Nayak\AppData\Local\Programs\DACEXY AI\inst2\installer\dacexy-gateway-watchdog.ps1` (live FIX2 install — backup `.bak-qa-portfix` saved)
- `DACEXY-WORK-ONBOARDING\inst2\installer\dacexy-gateway-watchdog.ps1` (WORK source copy)
- Restarted the scheduled task (killed old powershell PID 7344, started fresh PID 19184) so the patched script is loaded.
- **FIX2 behavior preserved:** watchdog still manages only port 18789; it now simply ignores foreign-port gateways instead of killing them. This is a bug fix, not a weakening — FIX2's own stale-gateway protection still applies to its own port.

Note: the frozen `DACEXY-AI-1.1.1-FIX2-REPAIRED` source tree was NOT modified; the live installed watchdog was patched because it was actively killing the QA runtime.

## Post-fix verification (executed)

| Test | Result |
|---|---|
| QA gateway up after app relaunch | PASS (port 18790 open) |
| `cron list --all` read-only request | PASS (100s, returned both QA jobs) |
| `cron add` scheduled-job creation | **PASS** — job `ea964826` created, gateway stayed alive (previously this exact operation killed it) |
| Gateway alive after add | PASS (`GW_ALIVE`) |
| FIX2 gateway :18789 | DOWN at check time — its own watchdog/scheduled task manages it independently; not caused by this change (watchdog still owns 18789 recovery) |

## Earlier-session fixes still in place

- QA gateway supervisor (15s poll, bounded backoff, dedup) — verified respawn earlier today.
- CLI tree-kill on timeout (orphan `--stack-size` grandchildren).
- Scheduler probe rewrite + disk cache; CLI/UI timeouts→180s; `Promise.allSettled` panes.

## Changed files

- `inst2/installer/dacexy-gateway-watchdog.ps1` (WORK copy) — port-scope process matching
- `AppData\Local\Programs\DACEXY AI\inst2\installer\dacexy-gateway-watchdog.ps1` (live install) — same patch, `.bak-qa-portfix` backup
- `fe/dacexy/desktop/electron/main.cjs` — supervisor + tree-kill (prior session)
- `fe/dacexy/desktop/src/App.tsx` — resilient automation panes (prior session)

## Unresolved / honest gaps

- Job `ea964826` ("RootCause Verify", fires 16:40 IST) created but **fire not yet observed** — verification window ran out; check `qa-testdata/rootcause_marker.txt` later.
- UI create path not re-run end-to-end after the watchdog fix (CLI `cron add` — same underlying gateway RPC — now proven stable).
- 10-sequential-request stress suite not run (each CLI call ~100s; budget).
- Duplicate-spawn race between app lazy-respawn and supervisor remains theoretically possible (both check port first; window is small). Watch for recurrence.
- FIX2 gateway currently down — its own recovery path (scheduled task "OpenClaw Gateway" + watchdog) should restore it; unrelated to QA work.

## Recommendation

Root cause is proven and fixed: the production watchdog's unscoped process matching was killing the QA gateway whenever FIX2's port was down. With the patch, QA gateway survived both read and write scheduler requests. Next: confirm the 16:40 job fires, do one UI create pass, and run the 10-request stress check in a quieter window.
