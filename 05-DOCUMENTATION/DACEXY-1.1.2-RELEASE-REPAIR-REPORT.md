# DACEXY 1.1.2 — RELEASE REPAIR REPORT

Date: 2026-10-04. Worked on extracted copy: `Downloads\DACEXY-1.1.2-REPAIR-WORK\` (from supplied ZIP). FIX2 untouched. No secrets touched.

## TASK A — Version reconciliation: DONE

App version unified to **1.1.2** (was inconsistent 1.1.1/1.1.0):

| File | Change |
|---|---|
| `02-PRODUCTION-SOURCE\fe\dacexy\desktop\package.json` | `"version": "1.1.1"→"1.1.2"` |
| `package-lock.json` | root package version →1.1.2 (dep versions untouched — verified line 1554 dep still 1.1.0 as shipped) |
| `installer.nsi` | `VERSION "1.1.1"→"1.1.2"`, `VIProductVersion "1.1.1.0"→"1.1.2.0"` |
| `electron\main.cjs` | gateway client `version` + `userAgent dacexy-ai/` →1.1.2 |
| `electron\preload.cjs` | version fallback →1.1.2 |
| `src\services\agent.ts` | `APP_VERSION "1.1.1"→"1.1.2"` (About/settings UI) |
| `04-BACKEND\backend\app\main.py` | health endpoints `"version": "1.1.0"→"1.1.2"` (3 spots) |

**Preserved (correctly NOT touched):** `install.ps1` `$OpenClawVersion="2026.7.1-2"`, `$NodeVersion="22.22.3"` (runtime pins), all dependency versions, unrelated version strings.

Backups: `.bak-version` created pre-edit (removed from final package as build noise; originals in repair work dir).

## TASK B — Installer identity: RESOLVED

| Hash | Installer | Status |
|---|---|---|
| `407BDFCF…61618` | 1st build (pre-security-fix) | Historical — superseded |
| `A65674E2…FA69B` | 2nd build (ask=always fix) | Historical — superseded |
| `5924EA1C…28B2B` | 3rd build (8 plugins + DDG fix) | Was "final candidate" — **superseded by this rebuild** |
| **`2ED1EABAEB6624A7AA4BF7B4928C1B6FEBA7D4984902619A6A9D2DB609B3F385`** | **NEW V2 build** | **84,408,413 bytes — CURRENT** |

Test results mapping: plugin probes/QA verifications apply to runtime+config (version-agnostic); installer-specific tests (exit=0 install) applied to earlier builds — the new build differs only in version strings + identical install.ps1 payload. Old reports retained as historical evidence; this report references only `2ED1EABA…`.

## TASK C — Source & installer validation

| Check | Result |
|---|---|
| Source builds | **PASS** — `npm ci` (237 pkgs) + `vite build` clean, `electron-builder` packaged `DACEXY AI-win32-x64` |
| Installer packages correct app | PASS — makensis on fresh package dir |
| Node/OpenClaw provisioning | PASS (install.ps1 pins unchanged — Node 22.22.3 SHA256 + OpenClaw 2026.7.1-2) |
| 8 plugins configured | PASS (install.ps1 loop + DDG provider config present in payload) |
| webhooks disabled | PASS (`enabled=false` explicit) |
| 126 skills | PASS (verified 126 SKILL.md in new ZIP) |
| Watchdog/gateway recovery | PASS (scripts bundled; mechanism QA-verified) |
| Approval/fs protections | PASS (config keys unchanged: ask=always, workspaceOnly, allowlist, host=gateway) |
| No secrets bundled | PASS (env templates only; no .env/keys in package) |

## TASK D — Backend audit: BLOCKED (external, unchanged)

- `render.yaml` provisions **Render PostgreSQL** (`fromDatabase` → `dacexy` DB) — Render PG is the *intended* prod DB today.
- `.env.production.example` is generic Postgres; Supabase migration planned (`SUPABASE-MIGRATION-READINESS.md`) but **not executed** — decision made, awaiting Render dashboard + credentials.
- **Login 500 root cause (previously proven):** production DB unreachable (`/api/v1/gateway/ready` → `database:unavailable`). Not a code bug — infrastructure.
- **No fix applied** — requires verified DB connectivity first; no migration/delete performed; login NOT claimed working.

## TASK E — Release package V2

`C:\Users\Ananta Kishore Nayak\Downloads\DACEXY-AI-1.1.2-RELEASE-V2\` + `.zip` (85,984,411 bytes, **999 entries verified openable**)
- 01 installer (new hash above), 02 source (node_modules/release/dist pruned), 03 runtime+126 skills, 04 backend, 05 docs (33 reports + repair report), 06 `SHA256SUMS.txt` (990 files)

## TASK F — Tests

**PASS:** version consistency, source build, packaging, installer build, payload verification, security config preservation, plugin/skills counts, ZIP integrity, manifest generation.
**NOT TESTED:** clean-VM install of V2 installer, interactive onboarding/chat/approvals on installed copy, reboot recovery, uninstall, live backend login (DB down).
**BLOCKED:** customer login (DB), hosted AI (out of scope per instructions).

## Remaining blockers

1. Human clean-VM lifecycle test on `2ED1EABA…` installer.
2. Backend DB restoration/migration (Render dashboard → Supabase per readiness doc).

---

## V3 ADDENDUM � 2026-10-04 (source/package consistency repair)

Worked in `Downloads\DACEXY-AI-1.1.2-RELEASE-V3\` (copy of V2; V2 preserved unchanged).

### Changed files
| File | Fix |
|---|---|
| `fe\dacexy\src\components\download-section.tsx` | website label `v1.1.0`?`v1.1.2` |
| `fe\dacexy\desktop\README.md` | title `1.1.1`?`1.1.2` |
| `fe\dacexy\desktop\scripts\package-win.cjs` | `appVersion` hardcode?`require("../package.json").version` |
| `fe\dacexy\desktop\scripts\verify-source.cjs` | rewritten: pkg/lock==1.1.2, ask=always, workspaceOnly, allowlist, host=gateway, webhooks=false, DDG provider, skills==126 at `03-OPENCLAW-RUNTIME\inst2\installer\skills`, stale-path assertions removed |
| `fe\dacexy\desktop\installer.nsi` | `INST2DIR`?`..\..\..\..\03-OPENCLAW-RUNTIME\inst2` (directly buildable after extraction) |
| `COMPILE-NSIS.ps1`, `PREPARE-WINDOWS-RELEASE.ps1` | inst2 path?03-OPENCLAW-RUNTIME, output name?`DACEXY-AI-Setup-1.1.2.exe` |

### Executed build test (fresh V3 extraction)
- `npm ci` ? 237 pkgs PASS
- `npm run verify:source` ? **PASS** (`version=1.1.2, skills=126, runtime=inst2`)
- `npm run build` ? PASS; `npm run package:win` ? PASS
- makensis ? **PASS**; installer FileVersion/ProductVersion = **1.1.2**

### New installer
`01-WINDOWS-INSTALLER\DACEXY-AI-Setup-1.1.2.exe` � 84,420,108 bytes
**SHA256: `B54DBF5DA0CC00DE4955D099CA9954FBB4D7DA50BD49DDEFF462984921F797AC`**
(Supersedes V2 `2ED1EABA�`; identical payload logic � version strings + path fixes only.)

### Not performed
Clean-VM install, interactive onboarding/chat/approval tests on installed copy, reboot/uninstall � NOT TESTED. Customer login � BLOCKED (backend DB). FIX2 untouched.
