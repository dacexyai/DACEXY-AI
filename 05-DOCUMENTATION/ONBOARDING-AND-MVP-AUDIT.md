# DACEXY AI — Onboarding Audit + Business Automation MVP (2026-11-27)

Baseline: FROZEN-2026-11-27 backup untouched. OpenClaw 2026.7.1-2.

## PHASE 1 — CUSTOMER ONBOARDING AUDIT

| Check | Result | Evidence |
|---|---|---|
| Install without dev tools | PARTIAL | NSIS runs `inst2/installer/install.ps1` silently; bundles app+runtime scripts. OpenClaw install path (`npm i openclaw@2026.7.1-2`) needs network; failure recovery exists but untested on clean VM |
| DeepSeek API key entry | **FAIL** | No GUI anywhere. `App.tsx`/`auth.ts` have zero key-entry code. Key only via `DACEXY_DEEPSEEK_API_KEY`/`DEEPSEEK_API_KEY` env vars read by install.ps1 (lines 317-353). NSIS `ExecWait` passes **no env** → fresh customer gets runtime with "no provider key supplied" and dead AI |
| Secure credential storage | PARTIAL | Key stored **plaintext** in `~/.openclaw/openclaw.json` (`providers.custom-api-deepseek-com.apiKey`) — OpenClaw's standard mechanism, user-profile ACL'd, but not DPAPI/encrypted |
| Key in process args | **FAIL (minor)** | install.ps1 line ~332 passes `--custom-api-key $providerKey` on the openclaw CLI command line → visible in process list during install. Should use env var only |
| Gateway startup/health | PASS (this machine) | Scheduled task + watchdog + port 18789 verified; cold-start stalls observed are vendor-side |
| Config validation/recovery | PASS | `Protect-OpenClawConfig` backs up + restores `openclaw.json` from `.bak-*` on corruption |
| Reopen without setup | PASS (if key set) | Config persists in user profile; app reuses it |
| Upgrade preservation | PASS | install.ps1: "Existing provider configuration preserved; no new API key supplied" |
| Key redaction in logs | PASS | Exec args redact credential-bearing commands; gateway logs mask secrets. openclaw.json itself remains plaintext on disk |
| No Windsurf/PowerShell needed | **FAIL** | Today a customer MUST set an env var and rerun setup — requires PowerShell knowledge |

**Verdict: a customer cannot complete onboarding today.** Missing: in-app
first-run wizard → write provider apiKey into openclaw.json (or env),
then trigger gateway restart.

## PHASE 2 — BUSINESS AUTOMATION MATRIX

Loaded plugins: browser, canvas, device-pair, file-transfer, memory-core,
ollama, phone-control, talk-voice. Plus exec/files/scheduler/tasks.

| Workflow | Capabilities present | Missing | Tested? |
|---|---|---|---|
| Lead gen + spreadsheets | exec, file ops, 630 skills incl. `crm-*` (many `-2..-5` duplicates — dedupe needed) | None for CSV/XLSX via exec | NOT TESTED |
| Email check/categorize/draft | None — no mail extension loaded | IMAP/SMTP or Gmail/M365 integration + credentials | NOT TESTED / MISSING |
| Customer follow-ups | Same as email | Same | MISSING |
| Excel reports / sales data | exec + skills; no dedicated Office ext | Excel COM/pywin32 path unverified | NOT TESTED |
| Social media content + scheduling | Content drafting via agent; no social ext loaded | Platform APIs (Meta/X/LinkedIn) + credentials | PARTIAL / MISSING scheduling |
| Calendar/meetings | None loaded | Calendar API + credentials | MISSING |
| Browser admin work | `browser` plugin loaded | Per-site credentials/session | NOT TESTED |

## PHASE 3 — MVP TOP 5 (recommended)

1. **Spreadsheet & report automation** (CSV/XLSX read-write-verify) — exec+files only, zero external keys.
2. **File/document workflow automation** (rename, merge, extract, deliver) — exec+file-transfer.
3. **Browser-based data entry & lookups** — loaded browser plugin; highest perceived "employee" value.
4. **Scheduled recurring reports** — automations-* IPC already integrated (daily sales summary etc.).
5. **Lead-list hygiene** (dedupe, enrich, segment spreadsheets) — uses existing crm-* skills after dedupe.

Deferred (need credentials/integrations): email, calendar, social scheduling.

## PHASE 4 — APPROVAL/SECURITY REVIEW

Implemented: one approval → bounded grant (sessionKey+runId+15min TTL+cap 100)
auto-approving subsequent exec calls; reject revokes all pending; run-end/
cancel revokes grant + retires orphans. Each call still individually resolved
→ OpenClaw policy/allowlist/audit preserved.

**Documented limitation:** grant is run-scoped, NOT plan-scoped — any exec the
agent issues inside the approved run is auto-approved, including scope creep.
**Recommended pre-release design:** capture the approved command set/hash at
grant time; auto-approve only calls matching approved patterns (or a declared
plan summary shown to the user); deviation → new prompt. Requires either a
command-pattern allowlist in `maybeAutoApproveTaskGrant` (main.cjs, ~30 lines)
or an OpenClaw-side task token (vendor patch — not recommended now).

## PHASE 5 — FILES NEEDING CHANGES

| File | Change |
|---|---|
| `fe/dacexy/desktop/src/App.tsx` (+ new onboarding component) | First-run API-key wizard UI |
| `fe/dacexy/desktop/electron/preload.cjs` | Expose `setProviderKey`/`getSetupStatus` IPC |
| `fe/dacexy/desktop/electron/main.cjs` | IPC handlers: validate key → write `~/.openclaw/openclaw.json` provider apiKey (preserve other config, backup first) → restart gateway; redact key from all logs |
| `inst2/installer/install.ps1` | Stop passing `--custom-api-key` on CLI args (use env); optional: accept key file instead of env |
| `inst2/installer/skills/` | Dedupe `*-2..-5` skill variants before release count claims |
| `installer.nsi` | No change needed (install.ps1 already invoked) |

## REMAINING WORK (ordered)

1. Onboarding wizard (UI+IPC+config write) — BLOCKER for customer release.
2. Plan-bound approval tightening (main.cjs only).
3. Skill dedupe + per-skill smoke test.
4. E2E tests for MVP workflows 1-5.
5. NSIS rebuild + clean-VM install test + SHA256 manifest.
