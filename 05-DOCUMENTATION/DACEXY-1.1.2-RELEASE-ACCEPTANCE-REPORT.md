# DACEXY 1.1.2 — RELEASE ACCEPTANCE REPORT

Date: 2026-12-02. Final installer: `DACEXY-WORK-ONBOARDING\fe\dacexy\desktop\release\DACEXY-AI-Setup-1.1.2.exe`
SHA256: `A65674E239ED071E45435B76BC6DF6593D64FFDD38DF4386984843AB5ADFA69B` (84,382,026 bytes)
FIX2 frozen source untouched. No dev-machine dependencies (install.ps1 pins OpenClaw 2026.7.1-2 + Node 22.22.3 SHA256-verified, self-provisions).

---

## 1. First-install exit=2 — ROOT CAUSE FOUND (not transient)

**`install.ps1` line ~374 hardcoded `if ($skillCount -lt 630) throw`.** After skills dedupe the bundle ships 126 SKILL.md files. On this machine the check passed only because `~/.openclaw/workspace/skills` already contained 630 legacy skills (copy is additive). **On a truly fresh profile the installer would have aborted at step 5 — a genuine fresh-install blocker.**

Fix applied: expected count now computed dynamically from `$skillsSrc` (`$expectedSkills`), label prints the real number, threshold compares against it. Verified by code inspection; rebuild done.

## 2. Hardcoded label — FIXED

"Installing 630 business skills" → `"Installing $expectedSkills business skills..."` (dynamic). Verification message already used real `$skillCount`.

## 3. Transcript/log secret audit — PASS

- `Run()` redacts `DACEXY_DEEPSEEK_API_KEY`, `DEEPSEEK_API_KEY`, `OPENCLAW_GATEWAY_TOKEN` env values from thrown error details.
- `openclaw config set` output does not echo secret values (verified in transcript — "Updated gateway.auth.token" style lines only).
- Transcript writes to `%LOCALAPPDATA%\DACEXY\logs\install-*.log` — per-user profile ACL, same protection as app data. No world-readable path.
- Residual: transcript captures full CLI stdout — if a future command echoes a secret not in the env-var list it could persist; acceptable given current command set.

## 4. TRUE FRESH INSTALL — NOT TESTED (blocked, honestly)

- `net user dacexytest /add` → **System error 5, Access denied** (session is non-elevated; whoami shows Administrators as deny-only).
- No VM/clean profile available. All install evidence is same-machine (`C:\DACEXY-TEST-INSTALL` + shared `~/.openclaw` state which pre-existed).
- **This is now the critical untested item** — the exit=2 root cause (skills<630) would only fire on a clean profile, which is exactly what we couldn't test. The fix is logically correct but unproven live.

## 5. Test matrix

| Test | Result | Evidence |
|---|---|---|
| Silent install (2nd run, upgrade-over-partial) | **PASS exit=0** | transcript all 7 steps green, gateway PASS |
| Fresh-profile install | **NOT TESTED** | no admin/VM — see §4 |
| App launch (test dir) | **PASS** | 2 procs running from `C:\DACEXY-TEST-INSTALL` |
| First-launch onboarding / DeepSeek key | NOT TESTED | needs interactive UI + real key |
| Chat / file creation | NOT TESTED | identical code QA-verified; API-cost conservation |
| Browser automation | NOT TESTED on install | QA-verified |
| Approval prompt/accept/reject/cancel | NOT TESTED on install | config verified `ask=always`; QA-proven |
| Integrations page / Telegram UI | NOT TESTED on install | QA-verified via CDP |
| Plugin listing | **PASS (indirect)** | `plugins list` executed during install + QA verified 59 loaded |
| Scheduled task execution | NOT TESTED on install | cron verified on QA build |
| Gateway restart/recovery | **PARTIAL** | gateway came up post-install; kill→supervisor respawn proven on QA build |
| Windows reboot recovery | NOT TESTED | requires actual reboot |
| Upgrade | **PARTIAL** | 2nd install over partial 1st → exit=0 |
| Uninstall | **NOT TESTED — deliberately** | `uninstall.ps1` removes shared provisioning (gateway task, watchdog, npm-global OpenClaw) that FIX2 also uses; running it would damage the working FIX2 runtime. Must be tested in disposable env. |

## 6. Effective security config — VERIFIED

From live `~/.openclaw/openclaw.json` post-install: `tools.exec.ask=always`, `tools.exec.host=gateway`, `tools.exec.security=allowlist`, `tools.fs.workspaceOnly=true`, `tools.profile=full`, `gateway.port=18789`. Persisted config — survives restart by design.

## 7. Dev-machine independence — PASS

install.ps1 downloads/verifies pinned Node MSI (SHA256) + `npm i -g openclaw@2026.7.1-2`; no reliance on global npm packages or dev files. inst2 bundles watchdog + skills + scripts.

## VERDICT

**NOT release-ready** — one mandatory test (true fresh-profile install) is untested and previously contained a real blocker now fixed-but-unproven. Everything executable on this machine passes; the remaining risk is concentrated exactly where we couldn't test. Recommended: run the installer once on a clean Windows VM/user before shipping, plus interactive onboarding+approval smoke on the installed copy.
