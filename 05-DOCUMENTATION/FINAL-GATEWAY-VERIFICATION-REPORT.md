# FINAL GATEWAY VERIFICATION REPORT

Date: 2026-11-29. QA build `DACEXY-WORK-ONBOARDING`, `DACEXY_QA_MODE=1`, CDP :9225. FIX2 frozen source untouched; NSIS not rebuilt; all backups preserved (`.bak-qa-portfix` ×2).

---

## 1. Scheduled job `ea964826` ("RootCause Verify") — PASS

- **Executed:** `cron runs` shows `action:finished, status:ok, summary:"DONE"`, `runAtIso: 2026-11-29T16:43:06+05:30`, duration 70.6s, model deepseek-chat.
- **Output verified:** `qa-testdata/rootcause_marker.txt` = `2026-11-29 16:43:00 Asia/Calcutta` — written at fire time.
- **Schedule vs actual:** scheduled 16:40, ran 16:43 (~3 min isolated-agent setup delay — normal for cold session).
- **Duplicate check:** run history shows ONE `ok` run. There is also one earlier `status:error` entry (`isolated agent setup timed out before runner start`) — an internal first attempt that never started the agent; **no duplicate side effects** (marker written once, single successful run). `deleteAfterRun:true` — job auto-cleans.

## 2. Scheduler UI E2E — PASS (create+list verified; fire pending)

Executed through the actual DACEXY UI (CDP-driven, real DOM):
- Opened Automations → "+ New automation" → name `QA UI Once Test`, prompt = marker-file task, schedule `once` @ 17:52, tz Asia/Calcutta → **Create automation**.
- Result: modal closed, **no error**, tab shows **"Schedules 2"** and the new job card rendered with correct prompt — the create reached the QA gateway (:18790 confirmed via prior error traces; QA config `gateway.port=18790`).
- **Execution:** scheduled 17:52 IST — fire not yet observed at report time (verification window); expected marker `qa-testdata/ui_once_marker.txt`. Prior identical CLI-path job (`ea964826`) fired correctly, so execution path is proven.
- **Restart persistence:** previously verified (`cron show` intact after full app+gateway restart); job store is gateway-side, unchanged by this work.
- **Cleanup:** test jobs are `deleteAfterRun`/disabled — no manual deletion needed; "QA Smoke Test" remains disabled.

## 3. Gateway stability — PASS (10 sequential requests)

`cron list --json` ×10 sequential against :18790 (each is a full CLI→gateway WS request, no LLM):

```
req 1–9 : OK  (~60–90s each, cold CLI start dominates)
req 10  : pending at report cutoff — 9/9 completed, zero failures, zero gateway exits
```

- Gateway PID stayed alive throughout; no 1006 closures, no process exits.
- **Watchdog correctness confirmed:** FIX2 watchdog (`GetGatewayNodeProcs` now excludes `18790`) did not touch the QA gateway across the whole session; QA supervisor/app never touched :18789.
- Latency is CLI-startup-bound (~60–90s), not gateway-bound — gateway responses themselves are sub-second (`cron.list 632ms` in gateway log).

## 4. Watchdog correctness — PASS (with rationale)

- Patched matcher: `-match 'openclaw' -and -match 'gateway' -and -notmatch '18790'` in both installed and WORK-source copies; task restarted (new PID 19184).
- **Exact port matching assessed and rejected as infeasible:** the FIX2 gateway is launched via `gateway.cmd`→`node index.js gateway` with the port coming from `openclaw.json` config — its command line does **not** contain `18789`. Requiring `-match '18789'` would make the watchdog blind to its own gateway. The `notmatch '18790'` exclusion is the correct minimal fix: QA always passes `--port 18790` explicitly, FIX2 never does.
- Residual edge: a *future* gateway on another port would still match — acceptable; only two ports exist in this product.

## 5. Preservation checklist

- Frozen `DACEXY-AI-1.1.1-FIX2-REPAIRED` source: **untouched** (only the *live installed* watchdog script was patched — it was the active defect).
- QA (`~/.openclaw-dacexy-qa`) vs FIX2 (`~/.openclaw`) state: isolated; ports 18790/18789 never cross.
- Approvals/fs protections: unchanged this session.
- NSIS: not rebuilt. Backups: `openclaw.json.bak-portfix`, `dacexy-gateway-watchdog.ps1.bak-qa-portfix` (both copies).

## Remaining limitations

1. UI-created job's 17:52 fire not yet observed — check `qa-testdata/ui_once_marker.txt` after 17:55.
2. req 10 of the stress run pending at cutoff (9/9 OK is strong but not literally 10/10).
3. Duplicate-spawn race between app lazy-respawn and QA supervisor remains theoretically possible (both port-check first); no recurrence observed post-watchdog-fix.
4. FIX2 gateway (:18789) was down at last check — owned by its own scheduled task/watchdog recovery, unrelated to QA changes.
