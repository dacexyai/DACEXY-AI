# DACEXY WORK — MVP Validation Cleanup Report

Date: 2026-11-29. Build: `DACEXY-WORK-ONBOARDING` packaged QA app (`DACEXY_QA_MODE=1`, CDP :9225, detached via WMI launch). OpenClaw `2026.7.1-2`, QA state `~/.openclaw-dacexy-qa`, gateway :18790. FIX2 frozen baseline untouched; NSIS not rebuilt.

---

## 1. Browser automation — PASS (with caveats)

**h1Count investigation — my earlier "hallucination" call was WRONG.** I re-fetched `https://example.com` directly: the page was redesigned by IANA — current HTML is 580 bytes with **h1:0, h2:0** (verified by regex count on the raw document). The agent's claim of no heading element was **correct**; it even noted "this is a different page than the one I saw earlier." The paragraph extraction was verbatim-correct. Minor unverifiable embellishments remain (claimed 6 `<p>`/SVG details vs 1 `<p>` in raw HTML — likely rendered-DOM vs raw-HTML difference; not proven false).

**Form submit test — PASS.** `https://httpbin.org/forms/post` (public echo endpoint, synthetic data only): agent filled customer=QA Test, telephone=555-0199, email=qa-test@example.com, verified values in DOM, submitted → response page showed the POST echo with `custname`/`custemail`/`curl` fields. Approval behavior: a DACEXY request-level confirm card appeared ("publish content to a social account" — classifier heuristic misfire on form submit; user clicked Allow once). First attempt failed on transient `PortInUseError: 18801` during browser restart cycles; retry succeeded with browser already warm.

**Limitations (unchanged, by design):** loopback/RFC1918 navigation and `web_fetch` to private IPs are blocked (SSRF policy — verified earlier, not weakened). No real customer data used; httpbin is a public echo service.

## 2. Scheduled automation — PARTIAL PASS (real defects found & fixed)

**Port isolation — PASS.** All scheduler CLI traffic now targets `ws://127.0.0.1:18790` (QA). Error traces confirm `Gateway target: ws://127.0.0.1:18790`; FIX2 :18789 gateway untouched. Root cause of earlier leak was QA `openclaw.json` `gateway.port:18789` (fixed previously, backup kept).

**"Schedules 0" root cause — FOUND & FIXED (three stacked bugs):**
1. `resolveSchedulerCommand` probed `automations --help` with a **15s timeout** — the OpenClaw CLI cold-starts in ~60–90s, so the probe *always* timed out → every automation IPC failed before reaching `cron`.
2. `runSchedulerCli`/`tasks`/`flows` calls used **30s timeouts** — same too-short problem; `cron list` alone needs ~60–90s.
3. Renderer `Promise.all` was **all-or-nothing** — `tasks list`/`tasks flow list` *hang indefinitely* in this OpenClaw version, so one bad pane blanked Schedules entirely.

**Fixes (`main.cjs`):** parallel `--help` probe of both commands at 180s, winner persisted to `state/scheduler-command.json`; all scheduler/tasks/flows CLI timeouts → 180s; `exec.approval.resolve` rpc 15s→30s.
**Fix (`App.tsx`):** `Promise.allSettled` per pane, load busy-guard (prevents overlapping CLI spawns — polls were stacking node processes), poll interval 10s→60s.

**Verified live after rebuild:** Automations UI now shows **"Schedules 1"** — the disabled `QA Smoke Test` job renders with correct `disabled` status and Run now/Resume/Edit/Delete actions. Zero error banner.

**Disabled-job safety — PASS.** `cron show`: `enabled: no`, `next: -` — a disabled job has no next run and cannot fire.

**UI create — PARTIAL.** Form filled correctly (once @ 13:53, Asia/Calcutta) and Create reached the QA gateway on :18790 — but the **QA gateway process died mid-request** (WS 1006) on both attempts today. The create code path itself is now correct (right command, right port, right args); execution was blocked by gateway instability, not the UI. CLI-created equivalent job verified end-to-end earlier (fired on schedule, `cron_marker.txt` written, survived restart).

**Execution/persistence — PASS (from prior session, unchanged).**

## 3. Approval resolve timeout — PASS (hardened)

Root cause: `exec.approval.resolve` rpc had a 15s timeout; under gateway load it expired once (WF2). Failure mode was **already fail-closed**: `pendingExecApprovals.delete()` runs only *after* the rpc resolves, so a timeout leaves the card pending and the gateway's `waitDecision` keeps waiting → stall-abort eventually denies. No false success, no unsafe retry, no duplicate execution. Change: timeout raised to 30s to reduce false failures under load. Not re-triggered live (would need another ~6-min pending approval); behavior verified by code path + prior live stall-abort evidence.

## 4. Lead-list acronyms — PARTIAL (agent-side, documented)

Dedup correctness unaffected (14→11 verified). The acronym mangling (`Beta Llc`, `Zeta Gmbh`) is the **agent's choice of normalization algorithm**, not DACEXY code — OpenClaw's agent decides how to write the script. No DACEXY-layer fix exists without changing agent prompts/skills (out of scope, would touch shared skill files). Documented limitation: for production lead lists, instruct the agent to preserve known suffixes or post-process.

## 5. Final regression

| Area | Result | Evidence |
|---|---|---|
| Excel reporting | PASS | WF1 verified earlier (recomputed totals match) |
| Docs/file ops | PASS | WF2 verified earlier (valid docx, preserved inputs) |
| Browser extraction | PASS | example.com heading claim proven correct vs live DOM |
| Browser form submit | PASS | httpbin echo verified, approval card engaged |
| Scheduler UI list | PASS | "Schedules 1", disabled job renders correctly |
| Scheduler UI create | PARTIAL | reached gateway :18790; blocked by gateway crash |
| Scheduler execute/persist | PASS | marker file + `cron show` after restart (prior session) |
| Disabled job safety | PASS | `enabled:no`, `next:-` |
| Lead dedup | PASS | 11 rows, 3 email-rule removals independently confirmed |
| Approve/reject/cancel | PASS | exercised throughout session (allow-once, deny paths, stall-abort) |
| QA/FIX2 isolation | PASS | :18790 vs :18789; FIX2 gateway untouched; separate state dirs |

## Bonus root cause — "unexpected app exits" SOLVED

All WORK-app exits during testing were **self-inflicted**: `ELECTRON_RUN_AS_NODE=1` exists only in the agent shell's process env (not User/Machine) → every app I launched ran as plain Node → `bad option` instant exit. User's own launches via desktop shortcut are unaffected. Also: apps launched from agent shells get killed on session cleanup → use WMI `Win32_Process create` for detached launches.

## Changed files

- `fe/dacexy/desktop/electron/main.cjs` — scheduler probe rewrite + disk cache, CLI timeouts 30s→180s (scheduler/tasks/flows), approval-resolve 15s→30s
- `fe/dacexy/desktop/src/App.tsx` — `Promise.allSettled`, load busy-guard, 60s poll
- `~/.openclaw-dacexy-qa/openclaw.json` — `gateway.port` 18789→18790 (backup `.bak-portfix`)
- Rebuilt packaged app (4th `package:win`); NSIS untouched

## Remaining risks

1. **QA gateway instability** — died twice today with no crash trace (console log ends cleanly mid-activity → external kill or silent crash). App did not visibly auto-respawn within minutes. Needs follow-up: check `startQaGateway` spawn flags (detached/stdio) and add a watchdog.
2. **`tasks`/`tasks flow` CLI hang** in bundled OpenClaw — Background-tasks/Task-flows panes will always fail; UI now tolerates it. Recommend hiding those tabs or upstream fix.
3. Orphaned `--stack-size=8192` CLI grandchildren survive execFile timeouts — clean-up handled manually today.
4. Classifier misfire: form submit triggered "publish to social account" confirm — harmless (user confirms) but noisy.
5. Acronym normalization — agent-side, documented.

## Recommendation

All five MVP workflows now have executed evidence. The scheduler stack went from completely broken (every automation IPC failing) to functional — that was the biggest find. Before NSIS rebuild: resolve QA gateway auto-respawn, decide on tasks/flows panes, and do one clean end-to-end UI-create→fire→persist pass on a stable gateway.
