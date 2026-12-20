# HUMAN CLEAN-INSTALL TEST CHECKLIST — DACEXY 1.1.2

Artifact: `release\DACEXY-AI-Setup-1.1.2.exe`
Expected SHA256: `A65674E239ED071E45435B76BC6DF6593D64FFDD38DF4386984843AB5ADFA69B`
Environment: clean Windows 10/11 VM (complete OOBE first) OR elevated disposable user. Record PASS/FAIL/NOT TESTED + evidence for every row.

## Pre-flight
- [ ] `Get-FileHash .\DACEXY-AI-Setup-1.1.2.exe -Algorithm SHA256` matches expected
- [ ] VM has no prior DACEXY/OpenClaw/Node installs

## Install
- [ ] Run installer (normal double-click) → completes without errors → exit code 0
- [ ] `%LOCALAPPDATA%\Programs\DACEXY AI` (or chosen dir) contains `DACEXY AI.exe` + `inst2`
- [ ] `~\.openclaw\openclaw.json` exists; verify `tools.exec.ask=always`, `tools.fs.workspaceOnly=true`, `tools.exec.host=gateway`, `tools.exec.security=allowlist`
- [ ] `~\.openclaw\workspace\skills` contains ~126 skill folders
- [ ] Scheduled tasks exist: `OpenClaw Gateway`, `DACEXY OpenClaw Gateway Watchdog`
- [ ] Port 18789 accepts connections (`Test-NetConnection 127.0.0.1 -Port 18789`)

## First launch
- [ ] App opens → onboarding wizard appears (no login in fresh profile is EXPECTED to require sign-in OR QA bypass only if QA build — prod shows real login; if backend DB still down, login will 500 — KNOWN ISSUE, mark FAIL/blocked not installer fault)
- [ ] DeepSeek key entry → validate → save → gateway restart completes
- [ ] Main chat UI loads, agent status = connected

## Agent tests (each = 1 DeepSeek call)
- [ ] Chat: "Reply with exactly: PONG" → PONG
- [ ] File creation: "Create qa_test.txt containing HELLO on the desktop" → approval prompt appears → Approve → file exists with HELLO
- [ ] Approval reject: repeat different filename → Reject → file must NOT exist
- [ ] Approval cancel: repeat → Cancel → task stops, no file
- [ ] Browser: "Open https://example.com and tell me the page title" → returns "Example Domain"
- [ ] Integrations page: nav → plugins list loads (59 loaded), Telegram card shows setup form
- [ ] Automations: create once-schedule 3 min out → fires → marker/output verified → job disappears (deleteAfterRun)

## Reboot
- [ ] Reboot VM → wait 2 min → launch app → agent reconnects WITHOUT manual gateway start
- [ ] `Test-NetConnection 127.0.0.1 -Port 18789` = True before app launch (watchdog auto-start)
- [ ] Workspace files + saved key still present (no re-onboarding)

## Upgrade
- [ ] Re-run same installer → exit 0 → app launches → config preserved (ask=always still set)

## Uninstall (LAST — disposable env only)
- [ ] Run `Uninstall.exe` → completes
- [ ] `C:\DACEXY-TEST-INSTALL`-equivalent dir removed; Desktop/Start Menu shortcuts gone
- [ ] Scheduled tasks `OpenClaw Gateway` + `DACEXY OpenClaw Gateway Watchdog` removed
- [ ] `~\.openclaw\workspace` and credentials **still exist** (customer data preserved — verify, do not delete)
- [ ] FIX2 note: on THIS dev machine uninstall would remove shared provisioning — only run in disposable env

## Known non-blocking issues to record, not fail
- Login may 500 if backend DB still down (separate migration workstream)
- install.ps1 first run is slow (~30-60 min on modest hardware)
- "needs setup" skills (~38) require credentials — expected
