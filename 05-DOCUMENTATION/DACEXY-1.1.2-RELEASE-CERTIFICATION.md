# DACEXY 1.1.2 — RELEASE CERTIFICATION

Date: 2026-12-02. Artifact: `DACEXY-WORK-ONBOARDING\fe\dacexy\desktop\release\DACEXY-AI-Setup-1.1.2.exe`
SHA256: `A65674E239ED071E45435B76BC6DF6593D64FFDD38DF4386984843AB5ADFA69B`

---

## STATUS: **BLOCKED — human action required**

The only remaining release gate is a genuine clean-Windows lifecycle test. This session **cannot** create the required environment:

- `net user dacexytest /add` → **System error 5, Access denied** (non-elevated token; Administrators group is deny-only)
- No Hyper-V/VM access; no second Windows installation
- Same-machine install (`C:\DACEXY-TEST-INSTALL`) shares `~/.openclaw` state — explicitly disqualified as clean-install proof

Per instructions, this is reported as BLOCKED rather than claimed.

## What IS verified (same-machine, executed)

| Item | Result |
|---|---|
| Installer SHA256 | `A65674E2…FA69B` — matches post-fix build |
| Silent install | PASS exit=0 (runtime provisioning: OpenClaw 2026.7.1-2 + Node 22.22.3 SHA256-verified, gateway :18789 up, watchdog task registered) |
| Security config in installed `openclaw.json` | `exec.ask=always`, `exec.host=gateway`, `exec.security=allowlist`, `tools.fs.workspaceOnly=true`, `tools.profile=full` |
| App launch from install dir | PASS (runs alongside QA build, no conflict) |
| First-install exit=2 root cause | FIXED — hardcoded `skillCount<630` throw replaced with dynamic `$expectedSkills` from payload (126) |
| Skills payload | 126 unique dirs in `inst2\installer\skills`; 504 dupes archived outside discovery path |
| Transcript logging | PASS — secrets redacted, user-profile ACL |
| Dev-machine independence | PASS — pinned runtime, no global npm/dev deps |

## What is NOT verified (requires clean env)

Fresh-profile install, first-launch onboarding, DeepSeek key entry, chat, file creation, browser automation, approval accept/reject/cancel on installed copy, Integrations page, scheduled-task execution, **Windows reboot recovery**, upgrade, and **uninstall** (uninstall.ps1 removes shared scheduled tasks — must only run in disposable env; verified by source audit that it does not delete workspace/credentials).

## Human test instructions (≈45–60 min)

**Option A — clean VM (preferred):**
1. Windows 10/11 VM, complete OOBE, install only GPU/basic drivers.
2. Copy `DACEXY-AI-Setup-1.1.2.exe` (verify SHA256 above) → run → note exit code.
3. Launch app → complete onboarding → enter DeepSeek key → send "create a file called TEST.txt on the desktop" → approve the prompt → verify file.
4. Test reject (same prompt, click Reject → file must NOT appear) and Cancel.
5. Automations tab → create a once-schedule 3 min out → verify marker file.
6. Reboot VM → launch app → confirm gateway reconnects (status dot) without manual steps.
7. Re-run installer (upgrade) → confirm exit=0.
8. Run `Uninstall.exe` → confirm app+tasks removed; `~\.openclaw\workspace` + credentials remain.

**Option B — elevated disposable user (no VM):**
1. Elevated PowerShell: `net user dacexytest P@ssw0rd2026! /add`
2. `runas /user:dacexytest "DACEXY-AI-Setup-1.1.2.exe"` (or log in as that user) → steps 3–8 above.
3. Afterwards `net user dacexytest /delete`.

## Outstanding limitations (independent of clean test)

- install.ps1 is slow (~60–90 min first run on this hardware — serial `openclaw` CLI cold starts); cosmetic "skills" label fixed but runtime length remains.
- Channels beyond Telegram are not bundled in this OpenClaw build (documented in Integrations UI).
- Production backend login still blocked on Supabase/Render DB migration (separate workstream, not started).

## Certification statement

DACEXY 1.1.2 is **not certified release-ready**. All locally executable evidence is positive and the one known fresh-install blocker is fixed in source, but the mandatory clean-environment lifecycle test remains outstanding. Do not ship until the human test above passes.
