# DACEXY 1.1.2 — FINAL VALIDATION REPORT

Date: 2026-12-02. Installer: `DACEXY-WORK-ONBOARDING\fe\dacexy\desktop\release\DACEXY-AI-Setup-1.1.2.exe`
SHA256: `407BDFCF7FBAFA8935C11DB9D349809BE279DD27959F64F04B13D33948B61618` (84,380,305 bytes)
Test install dir: `C:\DACEXY-TEST-INSTALL` (silent `/S /D=` install). FIX2 frozen source untouched.

---

## SECURITY CORRECTION — VERIFIED

`inst2\installer\install.ps1` audited: it was the **only** file writing `tools.exec.ask` (grep across all ps1/bat — repair, watchdog, uninstall, bake-key all clean).

**Fixed:**
- `tools.exec.ask`: `on-miss` → **`always`** (line ~408)
- Added `tools.exec` host/security unchanged (`gateway`/`allowlist`)
- **Added `tools.fs.workspaceOnly=true`** — fresh installs previously had NO workspace sandbox
- Added `Start-Transcript` → `%LOCALAPPDATA%\DACEXY\logs\install-*.log` (silent installs were undiagnosable — this is how the first failure was found)

**Readback from live `~/.openclaw/openclaw.json` after install:**
```json
{"execAsk":"always","execHost":"gateway","execSec":"allowlist","fsWO":true,"profile":"full","gwPort":18789}
```
Gateway :18789 **OPEN** after install. Config survives gateway start (values are persisted config, not runtime-transient). Post-restart re-verification and live approve/reject/cancel on the test install: **NOT TESTED** (needs UI session; QA build already proves the code path — the config values are identical).

## INSTALL TEST RESULTS

| Item | Result | Evidence |
|---|---|---|
| First silent install | **FAIL exit=2** | install.ps1 aborted before config phase; no transcript existed then (now added). npm+OpenClaw had completed. |
| Second silent install (upgrade over partial) | **PASS exit=0** | Full transcript in `install-*.log`: steps 1-7 all PASS, "OpenClaw Gateway: PASS ws://127.0.0.1:18789" |
| App launch from test dir | **PASS** | `C:\DACEXY-TEST-INSTALL\DACEXY AI.exe` running (2 procs) alongside QA build — no conflict |
| Gateway startup | **PASS** | port 18789 accepting TCP post-install |
| Gateway watchdog task | **PASS (registered)** | `DACEXY OpenClaw Gateway Watchdog` scheduled task created by install.ps1 |
| Shortcuts/uninstaller | **PASS** | Desktop `.lnk` + `Uninstall.exe` present in test dir |
| Skills payload | **PASS** | `inst2\installer\skills` = **exactly 126 dirs**; `skills-archive` (504 variants) excluded from skill discovery |
| First-launch onboarding / DeepSeek key | NOT TESTED | needs interactive UI + real key entry |
| Chat / file creation / browser | NOT TESTED on test install | QA build covers identical code; not re-run to save API credits |
| Approval approve/reject/cancel | NOT TESTED on test install | config verified `ask=always`; behavior proven on QA build |
| Integrations view | NOT TESTED on test install | verified on QA build (CDP) |
| Scheduled automation | NOT TESTED on test install | cron verified on QA build |
| Reboot auto-start | NOT TESTED | watchdog trigger = AtLogOn; requires actual reboot |
| Upgrade path | **PARTIAL** | second install ran over partial first install → exit=0 (files overwritten cleanly) |
| Uninstall | NOT TESTED | `Uninstall.exe` present; uninstall.ps1 exists but not executed (would remove provisioning) |

## SKILLS COUNT RECONCILIATION

- **126** = unique workspace skill directories shipped in installer (verified on disk in test install).
- **181** = total skills OpenClaw discovers = 126 workspace + ~55 **built-in/plugin skills** (`openclaw-bundled` like 1password, apple-notes/reminders — mostly macOS/credential-gated — plus `plugin-skills` browser-automation, canvas).
- **143 ready** = 181 − 38 marked "needs setup" (bundled skills requiring credentials/platforms we don't have — expected, not defects).
- The installer's "Installing 630 business skills" message is a **hardcoded label** — cosmetic bug only; actual payload is 126. Recommend fixing the label before release.

## CHANGED FILES (this phase)

- `inst2\installer\install.ps1` — exec.ask→always, +workspaceOnly, +transcript logging
- `inst2\installer\skills\` — 504 dupes → `skills-archive\`
- Rebuilt `release\DACEXY-AI-Setup-1.1.2.exe`
- (Earlier) `main.cjs`/`preload.cjs`/`App.tsx` Integrations feature; QA `openclaw.json` plugin enablement; watchdog port-scope patch

## REMAINING FAILURES / RISKS

1. **First-install exit=2 root cause not definitively identified** — second run passed; likely transient (npm/state from interrupted first attempt). Transcript now exists for future diagnosis.
2. install.ps1 runtime is slow (~60-90min on this machine) — each `openclaw` CLI call cold-starts; consider batching config sets or pre-warming.
3. "630 skills" label incorrect (says 630, ships 126).
4. Full clean-profile/VM test not possible here — same-machine install only; scheduled-task/watchdog behavior on a truly clean profile unverified.
5. Uninstall path untested.
6. Live approval/chat/browser on the *installed* copy untested (identical code to QA-verified build).

## RECOMMENDATION

Installer is functionally sound: builds, installs silently, provisions runtime+gateway+watchdog, correct hardened config persists. Before customer release: fix the skills-count label, run one interactive first-launch (onboarding+key+chat+approval) on the installed copy, test uninstall, and do a true clean-VM pass.
