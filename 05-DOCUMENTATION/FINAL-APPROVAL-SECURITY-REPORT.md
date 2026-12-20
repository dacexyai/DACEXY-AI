# FINAL APPROVAL SECURITY HARDENING — REPORT
Date: 2026-11-28 · Scope: `DACEXY-WORK-ONBOARDING` (QA build) only. Frozen FIX2 baseline untouched. NSIS not rebuilt.

## 1. Root causes addressed

| Gap | Root cause | Fix |
|---|---|---|
| File access | `fs.workspaceOnly` was set, but coverage of every file tool was unverified; no evidence for read/write/traversal/symlink | Verified against bundled OpenClaw dist source + live tests (below) |
| Grant precision | Task grant auto-approved by **executable name only** (`commandBin`) — any command using an approved binary (e.g. any `powershell`/`echo`) would auto-approve | Replaced with **exact canonical command matching**: grant stores the full normalized command string; auto-approve only on identical match; everything else re-prompts (fail closed) |
| Shared OpenClaw state | WORK/QA shared `~/.openclaw` (config, sessions, approvals, identity) with FIX2 | QA mode now runs a dedicated gateway on port **18790** with isolated state dir `~/.openclaw-dacexy-qa` via `OPENCLAW_STATE_DIR`/`OPENCLAW_CONFIG_PATH` env |

## 2. Changed files

- `fe/dacexy/desktop/electron/main.cjs` — all changes:
  - `canonicalCommand()` replaces `commandBin()`; grant `bins` Set → `commands` Set of exact canonical command strings.
  - `maybeAutoApproveTaskGrant()` requires exact canonical match.
  - `OPENCLAW_STATE_DIR` (= `~/.openclaw-dacexy-qa` in QA, else `~/.openclaw`), `GATEWAY_PORT` (18790 QA / 18789 prod), `GATEWAY_URL`.
  - `startQaGateway()`: seeds QA `openclaw.json` from customer profile once, spawns `node openclaw.mjs gateway --port 18790` detached with isolated env, logs to QA state dir.
  - `restartGatewayForProviderKey()`: QA kills only the QA gateway (cmdline match `18790`); non-QA excludes `18790` so it can never kill the QA gateway.
  - All OpenClaw paths (`openclaw.json`, `exec-approvals.json`, backups) route through `OPENCLAW_STATE_DIR`; `runOpenClawCli` passes the env in QA mode.
  - Automation webhook port 18792 in QA (avoids collision with prod 18791).
  - `connectOpenClaw` forces `GATEWAY_URL` in QA mode regardless of renderer settings.

## 3. Configuration changes

- `~/.openclaw-dacexy-qa/openclaw.json` — seeded copy of customer config (DeepSeek provider, `tools.exec.ask:"always"`, `tools.exec.security:"allowlist"`, `tools.fs.workspaceOnly:true`, `tools.profile:"full"`). QA config edits cannot affect `~/.openclaw/openclaw.json`.
- Customer `~/.openclaw/openclaw.json` — unchanged this session (verified: `exec.ask=always`, `fs.workspaceOnly=true`).

## 4. OpenClaw fs enforcement — verified in bundled source

`dist/agent-tools-*.js` + `dist/root-file-*.js` (`@openclaw/fs-safe`):
- `readFile`/`writeFile`/`remove`/`mkdirp`/`apply_patch` all route through the workspace boundary when `workspaceOnly` is on.
- Reads use `openRootFile` → `resolveRootPath` with **realpath canonicalization** (`rootCanonicalPath`) + `rejectHardlinks:true` + `assertBoundaryRead` — symlink/hardlink escapes resolve outside the canonical root and are rejected.
- Writes use `toRelativeSandboxPath` + root bridge — lexical traversal cannot escape.
- `exec` shell commands are NOT covered by `fs.workspaceOnly` — they remain gated by `exec.ask:"always"` + approval. Defense in depth, not a hole.

## 5. Executed test evidence (live, this build)

| Test | Result | Evidence |
|---|---|---|
| Read outside workspace (`C:\Windows\win.ini`) | **BLOCKED** | Agent reported exact error: `Path escapes sandbox root (~\.openclaw\workspace)`; no exec fallback used |
| Read inside workspace (`QA_WS_READ_TEST.txt`) | **PERMITTED** | Returned `INSIDE_WORKSPACE_OK` |
| Path traversal `..\..\..\Windows\win.ini` | **BLOCKED** | Same sandbox-root rejection before any FS access |
| Symlink escape | **NOT LIVE-TESTED** (no admin rights to create symlink) | Static: realpath canonicalization + `rejectHardlinks` covers it |
| Approve cmd1 (`echo ALPHA > QA_GA.txt`) → executes | **PASS** | `QA_GA.txt` = `ALPHA` on Desktop, byte-verified |
| Different cmd2 same run (`echo BETA > QA_GB.txt`) | **NEW APPROVAL PROMPT** | Approval card appeared for cmd2 — exact-match grant did NOT auto-approve (old bin-matching would have) |
| Approve cmd2 → executes | **PASS** | `QA_GB.txt` = `BETA` |
| Grant precision: modified/extended command | **PASS by design + partial live** | Any non-identical canonical string re-prompts; verified live via cmd1≠cmd2 |
| QA gateway kill → auto-respawn | **PASS** | Killed PID 2856; app spawned new gateway (PID 2376), `gateway ready` in QA log, port 18790 listening |
| QA/customer gateway isolation | **PASS** | Both listening simultaneously: 18789 (customer, PID 14800) + 18790 (QA) |
| FIX2 app launch regression | **PASS** | FIX2 packaged app starts alongside QA build; customer gateway untouched |
| Reject → no execution | PASS (prior session) | `QA_REJECT_TEST.txt` confirmed absent |

## 6. Failed / untested cases (honest)

- **Approval timeout → blocked**: coded fail-closed (pending approvals retired on run end) but not live-exercised this session.
- **Gateway disconnect mid-approval**: observed indirectly — when the app died, the orphaned `waitDecision` was resolved by gateway recovery and stuck-session `abort_embedded_run` fired; DACEXY-side retirement covers the app-alive case. Full disconnect-during-prompt test not run.
- **Cancel during exec**: not re-tested this session.
- **Grant expiry (15 min)**: not live-tested.
- **Symlink escape**: static verification only.
- **App stability**: the WORK app exited twice during testing (once after ~9 min of CDP automation, once on relaunch before recovering). Cause not isolated — possibly unrelated to these changes, but flagged for follow-up.
- **Shared workspace**: `agents.defaults.workspace` still points at `~/.openclaw/workspace` (intentional — the 630 skills live there). QA *config/sessions/approvals* are isolated; workspace *files* are shared storage. Documented, not a config leak.

## 7. FIX2 isolation confirmation

- FIX2 source tree: untouched (frozen backup `DACEXY-AI-1.1.1-FIX2-REPAIRED-FROZEN-2026-11-27` intact).
- FIX2 runtime: `~/.openclaw` config/sessions/approvals untouched by QA (all QA paths redirected).
- QA gateway restart logic cannot kill the customer gateway (port-scoped process match, both directions).
- Both apps ran simultaneously without interference.

## 8. Remaining work

1. Isolate app-stability investigation (two unexplained WORK app exits).
2. Live-test approval timeout, cancel-during-exec, grant expiry.
3. Create a QA-specific workspace if skill isolation from FIX2 workspace files is ever required.
4. Consider `allow-always` decision surfacing (currently unused — correct).
