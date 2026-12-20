# DACEXY 1.1.2 — CLEAN WINDOWS VALIDATION REPORT

Date: 2026-12-02. Artifact verified: `release\DACEXY-AI-Setup-1.1.2.exe`
SHA256: `A65674E239ED071E45435B76BC6DF6593D64FFDD38DF4386984843AB5ADFA69B` — **matches** the post-fix build. FIX2 untouched.

---

## TASK 1 — Skill count logic — PASS (verified by inspection)

`install.ps1` lines 367–375:
```powershell
$skillsSrc = Join-Path $PSScriptRoot "skills"                          # installer payload dir
$expectedSkills = @(Get-ChildItem $skillsSrc -Recurse -Filter "SKILL.md").Count
Step 5 $total "Installing $expectedSkills business skills..."
Copy-Item -Recurse -Force (Join-Path $skillsSrc "*") $skillsDst        # → ~/.openclaw/workspace/skills
$skillCount = @(Get-ChildItem $skillsDst -Recurse -Filter "SKILL.md").Count
if ($skillCount -lt $expectedSkills) { throw ... }
```
- `$expectedSkills` derives **only from the installer payload** (`inst2\installer\skills`, verified = 126 SKILL.md dirs on disk) — never from the pre-existing customer workspace. The earlier `-lt 630` throw is gone.
- On a clean profile `$skillsDst` starts empty → copies exactly the 126 bundled skills → `$skillCount`=126 ≥ `$expectedSkills`=126 → **passes**. Logic is correct; live proof pending a clean env (see Task 2).

## TASK 2 — Isolated test environment — NOT AVAILABLE

- `net user dacexytest /add` → **Access denied** (session non-elevated).
- No Hyper-V/VM access confirmed; no second Windows install on this machine.
- Same-machine install (`C:\DACEXY-TEST-INSTALL`) previously ran against **shared** `~/.openclaw` state — explicitly not counted as clean.

## TASK 3 — Installation — PARTIAL (same-machine evidence only)

| Check | Result |
|---|---|
| Silent install exit code | PASS exit=0 (2nd run; 1st run exit=2 root-caused to skills<630 throw — now fixed) |
| App files in test dir | PASS (`DACEXY AI.exe`, resources, inst2) |
| Runtime provisioning | PASS (OpenClaw 2026.7.1-2 + Node 22.22.3 verified installed, dist/index.js + 271 deps) |
| Gateway startup | PASS (:18789 accepting TCP post-install) |
| Watchdog registration | PASS (`DACEXY OpenClaw Gateway Watchdog` scheduled task created) |
| Security config | PASS (`exec.ask=always`, `fs.workspaceOnly=true`, `exec.host=gateway`, `exec.security=allowlist`, `profile=full`) |
| Clean-profile variant | **NOT TESTED** |

## TASK 4 — Interactive tests — NOT TESTED

Onboarding, DeepSeek key, chat, file creation, browser, approval prompt/accept/reject/cancel, Integrations page, Telegram UI, scheduled execution — all require an interactive session on the installed copy. Identical code is QA-verified; not re-run here (API-cost + time). **None claimed.**

## TASK 5 — Reboot recovery — NOT TESTED

Requires actual reboot of a disposable environment. Watchdog trigger is `AtLogOn` + continuous health loop — mechanism verified in source and on the live FIX2 install, but not exercised post-install here.

## TASK 6 — Uninstall audit — DONE (source-level); execution NOT TESTED

`uninstall.ps1` (14 lines) removes:
- Scheduled tasks: `DACEXY OpenClaw Gateway Watchdog`, `OpenClaw Gateway Watchdog`, `DACEXY OpenClaw Compatibility Bridge`, `DACEXY Bridge Watchdog`
- Node processes matching gateway command lines
- `openclaw gateway stop` + `gateway uninstall`

**Shared-resource finding:** it does **NOT** delete `~/.openclaw/workspace`, credentials, `openclaw.json`, sessions, or skills — customer data preserved by design. **However**, the scheduled tasks and npm-global OpenClaw are *shared* with FIX2 on this machine — running uninstall here would break FIX2's runtime. Correctly **not executed**; must be tested only in disposable env.

## TASK 7 — Verdict

**NOT release-certified.** The installer builds correctly, provisions a working runtime with hardened security config, and the fresh-install blocker (skills<630) is fixed in source with logically-verified count logic. But the decisive test — a true clean-profile/VM install — could not be executed (no admin rights, no VM). All interactive/reboot/uninstall items remain unproven on the installed artifact.

**Mandatory before release:** one clean-VM (or elevated disposable-user) run of `DACEXY-AI-Setup-1.1.2.exe` covering install → onboarding → chat → approval → scheduled task → reboot → uninstall.
