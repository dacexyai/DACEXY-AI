# DACEXY 1.1.2 — FINAL MVP EXECUTION PLAN

Date: 2026-12-02. Scope: finish existing product → supervised customer pilot. No new features. FIX2 frozen.

## A. RELEASE BLOCKERS (with exact locations)

| # | Blocker | Location / Evidence | Owner |
|---|---|---|---|
| B1 | **Clean-VM install never executed** — all install evidence is same-machine with pre-existing `~/.openclaw` state | `release\DACEXY-AI-Setup-1.1.2.exe` SHA256 `A65674E2…FA69B` | HUMAN (VM/clean profile) |
| B2 | **Backend login 500** — production DB unreachable | `/api/v1/gateway/ready` → `database:unavailable`; Render Postgres down/suspended | HUMAN (Render dashboard) — then Supabase cutover per `SUPABASE-MIGRATION-READINESS.md` (Session pooler :5432, `sslmode=require`) |
| B3 | **Installer rebuild pending** — install.ps1 changed (exec.ask→always, +workspaceOnly, +skills-count fix, +8-plugin enable, −webhooks) AFTER last build | `inst2\installer\install.ps1` lines ~1-8, 367-376, 408-430 | AGENT (makensis ~15min) then HUMAN re-test |
| B4 | **Reboot recovery untested** on installed copy | watchdog `AtLogOn` trigger — mechanism proven, post-install reboot not exercised | HUMAN (VM) |
| B5 | **Uninstall untested** — `uninstall.ps1` removes shared scheduled tasks; safe on clean single-install machine only | `inst2\installer\uninstall.ps1` (14 lines, audited) | HUMAN (VM only — never on this machine) |
| B6 | Interactive items on installed copy: onboarding UI, DeepSeek key entry, chat, approvals accept/reject/cancel, browser, Integrations page, scheduled task fire | identical code QA-verified; not re-run on install dir | HUMAN (VM) or AGENT via CDP on test install |
| B7 | install.ps1 runtime ~60–90min first install (serial `openclaw` CLI cold starts) | `inst2\installer\install.ps1` — cosmetic "skills" label now dynamic | AGENT optional polish; not a blocker |

## B. SOFTWARE ISSUES — locations

| Issue | File:Line | Severity |
|---|---|---|
| install.ps1 slow serial CLI calls | `inst2\installer\install.ps1` `Run()` calls (~20 `openclaw` invocations) | LOW |
| No per-plugin live workflow tests (loaded≠proven for 8 newly enabled) | — | MED — test via chat prompts on QA build |
| `webhooks` plugin unverified bind → disabled | `install.ps1` explicit `enabled=false` | RESOLVED (safe default) |
| Skills label fixed; `skills-archive` (504 dupes) ships inside installer payload (harmless bloat ~0.5MB) | `inst2\installer\skills-archive\` | LOW |

## C. ALREADY PASSED (executed evidence)

- Silent install exit=0 (2nd run); runtime provisioning complete (OpenClaw 2026.7.1-2 + Node 22.22.3, dist + 271 deps)
- Gateway :18789 up post-install; watchdog task registered; shortcuts + Uninstall.exe present
- Security config verified in installed `openclaw.json`: `exec.ask=always`, `fs.workspaceOnly=true`, `exec.host=gateway`, `exec.security=allowlist`, `profile=full`
- QA plugin state verified live: 8 plugins `loaded`, `webhooks=disabled`
- Gateway kill→supervisor respawn (QA :18790) — PASS twice
- FIX2 watchdog cross-kill bug found + patched (`.bak-qa-portfix` backups preserved)
- Approval allow/reject/cancel, exec approvals, fs workspace boundary, cron create/fire/persist — all QA-verified earlier
- Skills dedupe: 630→126 unique, archive reversible
- Integrations UI (Telegram setup, plugin list) — CDP-verified on QA build
- Desktop app launches from install dir alongside QA build

## D. OUTSTANDING TESTS

Human/VM: fresh-profile install, onboarding, DeepSeek key, chat, file creation, browser, approvals (3 modes), Integrations page, scheduled fire, **reboot recovery**, upgrade rerun, uninstall data-safety.
Agent-doable now: per-plugin workflow probes on QA build (duckduckgo search, memory-wiki write/read, workboard task) — cheap, no rebuild needed.

## E. MINIMUM PATH TO CUSTOMER PILOT

1. **AGENT:** optional — 3 plugin workflow probes on QA (30 min). Rebuild installer with current install.ps1 (~15 min). **Do NOT rebuild before step 2 decision if avoiding churn — install.ps1 changes are additive-safe; rebuild IS required to ship them.**
2. **HUMAN:** clean-VM run of `HUMAN-CLEAN-INSTALL-CHECKLIST.md` (~60 min). If PASS → pilot candidate.
3. **HUMAN:** Render dashboard → confirm/fix DB → Supabase migration per readiness doc → verify `/api/v1/gateway/ready` = ok → login works. Without this, pilot customers cannot log in (unless pilot uses QA-bypass — NOT for customers).
4. **AGENT:** update `RELEASE-CHANGELOG.md` + `FINAL-SHA256-MANIFEST.txt` after rebuild.
5. Ship pilot = installer + checklist + known-issues note (login requires backend; BYOK DeepSeek key required).

## F. FINAL RELEASE CHECKLIST

- [ ] Installer rebuilt post-install.ps1 changes — SHA256 recorded
- [ ] Clean-VM: install exit=0 — PASS required
- [ ] `openclaw.json` readback: ask=always, workspaceOnly=true — PASS required
- [ ] Onboarding + DeepSeek key + chat reply — PASS required
- [ ] Approval accept → file created; reject → no file; cancel → stops — PASS required
- [ ] Browser automation returns page title — PASS required
- [ ] Scheduled task fires + marker — PASS required
- [ ] Reboot → gateway auto-starts + app reconnects — PASS required
- [ ] Upgrade rerun exit=0, config preserved — PASS required
- [ ] Uninstall removes app+tasks, preserves workspace/credentials — PASS required
- [ ] Backend login 200 on valid creds (post-DB fix) — PASS required for pilot
- [ ] FIX2 untouched — PASS (verify `C:\Users\Ananta Kishore Nayak\Downloads\DACEXY-AI-1.1.1-FIX2-REPAIRED` unchanged)

**Pilot-ready = all boxes PASS. Currently: ~60% verified, 40% requires clean-VM + backend DB.**
