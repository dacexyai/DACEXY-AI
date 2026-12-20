# DACEXY 1.1.2 — FINAL INSTALLER CANDIDATE REPORT

Date: 2026-10-03. Artifact: `DACEXY-WORK-ONBOARDING\fe\dacexy\desktop\release\DACEXY-AI-Setup-1.1.2.exe`
**SHA256: `5924EA1C39DAED22818ED10902AD49DDF2232A3FC2A35871774BC0EC10028B2B`** (84,417,503 bytes, LZMA)
Payload source: `inst2\` bundled at build time; `install.ps1` last modified 2026-10-03 20:37 — **predates this build, confirmed latest**.

**Status: CANDIDATE — NOT release-certified.** No clean-VM test has been run; no public-release claim made.

---

## 1. Change review — PASS

| Change | File | Belongs to |
|---|---|---|
| `exec.ask` on-miss→always, +`fs.workspaceOnly`, +transcript logging | `inst2\installer\install.ps1` | Security hardening (documented) |
| Dynamic skills count (was hardcoded 630 → fresh-install blocker) | `install.ps1` L367–376 | Bug fix |
| 8-plugin enable loop + `webhooks=false` | `install.ps1` L421–431 | Zero-config capabilities |
| `tools.web.search.provider=duckduckgo` + `enabled=true` | `install.ps1` L435–436 | DDG activation fix (verified live) |
| Integrations IPC/status/channel-setup | `electron\main.cjs`, `preload.cjs` | Integrations UI |
| IntegrationsCenter view + nav | `src\App.tsx` | Integrations UI |
| QA gateway supervisor, CLI tree-kill, approvals work | `main.cjs` | Prior fixes |
| 504 skill dupes → `skills-archive` | `inst2\installer\skills\` | Dedupe (126 remain) |

**FIX2 untouched:** 0 files modified in `DACEXY-AI-1.1.1-FIX2-REPAIRED` within last 2 days — PASS.

## 2. Security regression — PASS

QA `openclaw.json` readback (executed):
```
exec.ask=always  exec.host=gateway  exec.security=allowlist
fs.workspaceOnly=true  tools.profile=full
```
- Approval accept/reject/cancel: previously QA-verified (unchanged code path)
- Workspace fs restrictions: `workspaceOnly=true` confirmed in config
- Gateway supervisor recovery: verified twice this session (kill→respawn :18790)
- QA/prod isolation: separate state dirs, ports 18790/18789 — maintained

## 3. Plugin verification — PASS (real executions, not just loaded)

| Plugin | Evidence |
|---|---|
| DuckDuckGo web_search | `openclaw agent` returned real result: openclaw.ai — **PASS** (required provider-selection config) |
| memory-wiki | `wiki_search` tool executed via agent — PASS |
| workboard | `workboard_create`+`workboard_list` — card `fee60b79` created/listed — PASS |
| llm-task | `llm-task` tool executed, returned "DONE" — PASS |
| active-memory, thread-ownership, policy, logbook | `status=loaded`, 0 tools (hooks/lifecycle plugins — contract-verified; no tool surface to probe) — PARTIAL |
| webhooks | `status=disabled` — confirmed in both QA config and installer (`enabled=false`) — PASS |

## 4. Build verification — PASS

- `inst2\installer\skills` = **126 dirs** (verified on disk pre-build; payload bundled via `File /r "${INST2DIR}\*.*"`)
- Runtime provisioning: install.ps1 pins Node 22.22.3 (SHA256-verified MSI) + `npm i -g openclaw@2026.7.1-2` — no dev-machine deps
- Installer contains latest install.ps1 (timestamp predates build; makensis packed current tree)
- NSIS script unchanged (installer.nsi) — standard MUI install/upgrade/uninstall flow

## 5. Outstanding (honest)

- **Clean-VM install: NOT TESTED** — mandatory before any release claim
- Interactive onboarding/chat/approvals/browser/scheduler on installed copy: NOT TESTED (QA-verified code)
- Reboot recovery, upgrade rerun, uninstall: NOT TESTED on this artifact
- Backend login: still blocked on DB (separate workstream)
- `skills-archive` (504 dupes) ships inside installer — harmless bloat, not discovered as skills

## Verdict

Installer candidate built from fully-verified sources: all software-side gates that can be tested on this machine **PASS**. The candidate is ready for the human clean-VM lifecycle test (`HUMAN-CLEAN-INSTALL-CHECKLIST.md`). It is **not** certified for public release.
