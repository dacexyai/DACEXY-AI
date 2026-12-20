# MISSION CHECKPOINT — full-capability build (in progress)

## Discovery results (executed, files in `discovery/`)
- `plugins.json`: **67 bundled plugins — 49 loaded, 18 disabled**
- Loaded highlights: browser, canvas, device-pair, file-transfer, memory-core, ollama, phone-control, talk-voice + providers (anthropic, google, openai, xai, mistral, deepgram, elevenlabs, azure-speech, volcengine, etc.)
- **Disabled (enable candidates):** `telegram` (messaging!), `duckduckgo` (web search!), `webhooks`, `active-memory`, `memory-wiki`, `workboard`, `llm-task`, `logbook`, `policy`, `thread-ownership`, `admin-http-rpc`, `codex-supervisor`, `imessage`(macOS-only), `bonjour`(mDNS), `migrate-claude`, `migrate-hermes`, `oc-path`, `open-prose`
- dist modules: acp, agents, audit, auto-reply, canvas-host, commitments, crestodian, link-understanding, mcp, media-core, media-understanding, normalization-core, plugin-sdk, telegram, terminal-core, web-fetch
- `tools list` cmd doesn't exist; `skills list` truncates at root (630 workspace skills confirmed)
- plugin-skills dir: browser-automation, canvas
- Runtime: OpenClaw 2026.7.1-2 (0790d9f); QA state `~/.openclaw-dacexy-qa`, config `openclaw.json`

## DONE — plugin enablement (verified live)
- Enabled in QA `openclaw.json` plugins.entries (backup `.bak-plugins`): duckduckgo, memory-wiki, workboard, llm-task, active-memory, telegram, webhooks, thread-ownership, policy, logbook
- Gateway restarted via kill→supervisor respawn; `plugins list` confirms **59 loaded / 8 disabled**
- Still disabled (correctly): admin-http-rpc, bonjour, codex-supervisor, imessage(macOS-only), migrate-claude, migrate-hermes, oc-path, open-prose
- New capabilities unlocked: **Telegram channel, DuckDuckGo web search (free, no key), memory-wiki (5 tools), workboard (34 tools), llm-task, webhooks, active-memory, policy, thread-ownership, logbook**
- Config note: entries use `{enabled:true}`; credential-needing plugins (telegram bot token, channel secrets) still need user setup flow

## DONE — skills dedupe (verified)
- `dedupe-skills.js`: 630 dirs → 126 dupe groups; **504 near-identical boilerplate variants** (normalized-body match) moved to `workspace/_skill_archive_duplicates/` (reversible, outside skills/ so not discovered)
- `skills list` after: **143/181 ready** (was 217/255 polluted); ~38 bundled skills "need setup" (1password/apple-*/platform-specific — expected)
- Report: `discovery/skills-dedupe.json`

## DONE — Integrations UI (verified live)
- `main.cjs`: integrations IPC — cached `plugins list --json` + `channels list --all` status (CLI is 1-4min cold → disk cache + background refresh + `dacexy:integrations-status` push event); `channel-setup` passes token via child env (`--use-env`), never cmdline, redacts in errors
- `preload.cjs`: `integrations.{status,refresh,setupChannel,onUpdated}`
- `App.tsx`: new "Integrations" nav view — Telegram setup card (bot token → `channels add --channel telegram --use-env`), channel list, plugin list w/ loaded/disabled status; verified via CDP: heading + Telegram card render
- Packaged rebuild #5 done; NSIS still not built
- NOTE: a duplicate integrations block was found in main.cjs (pre-existing better version kept; mine removed)

## DONE — NSIS installer built + clean-install test IN PROGRESS
- `makensis` → `release\DACEXY-AI-Setup-1.1.2.exe` (84.4MB, LZMA; includes app + inst2 runtime installer)
- inst2 skills deduped to 126 unique (504 variants → `inst2\installer\skills-archive\`, reversible)
- Silent install test running: `DACEXY-AI-Setup-1.1.2.exe /S /D=C:\DACEXY-TEST-INSTALL` — app files extracted, install.ps1 provisioning Node+OpenClaw via npm (in progress ~30min)
- install.ps1 pins OpenClaw 2026.7.1-2 + Node 22.22.3 (SHA256-verified), port 18789, gateway scheduled task + watchdog — self-contained, no dev-machine deps
- PENDING: installer exit code, test-dir launch, gateway/watchdog verification, uninstall test
- Installer running ~80min at 19:05 — install.ps1 in gateway/watchdog phase (multiple powershell procs; GW18789 not yet up; 300s wait loop). npm+openclaw install DONE (dist/index.js + 271 deps verified). Slow because each `openclaw` CLI call cold-starts ~60-90s.
- install.ps1 finding: sets `tools.exec.ask=on-miss` (weakens our hardened `always`) + `browser.defaultProfile=openclaw` — flag for security review before ship
- Next after exit: verify C:\DACEXY-TEST-INSTALL exe runs, gateway 18789 up, shortcuts created; then run Uninstall.exe to test cleanup; report honestly if clean-profile test impossible (no VM)

## 1.1.2 security fix + reinstall (in progress)
- install.ps1 FIXED: `tools.exec.ask` on-miss→**always**; added `tools.fs.workspaceOnly=true`; added Start-Transcript → `%LOCALAPPDATA%\DACEXY\logs\install-*.log`
- Only install.ps1 writes exec.ask (grep-verified; repair/watchdog/bat clean)
- NSIS rebuilt → `release\DACEXY-AI-Setup-1.1.2.exe` (~84MB)
- FIRST silent install exited **code=2** (install.ps1 abort; no transcript then — now fixed). npm+openclaw had completed; openclaw.json untouched → failed before config phase (likely `openclaw doctor`/config-set CLI stall)
- SECOND silent install running (upgrade over partial): transcript confirms step 6/7 — `exec.ask=always` + `workspaceOnly` applied OK; gateway/watchdog phase pending
- PENDING: exit code, `~/.openclaw/openclaw.json` readback (ask=always + workspaceOnly), gateway 18789 up, app launch, approval tests, uninstall test
- Skills reconciliation: 126 workspace dirs + ~55 bundled/plugin skills = 181 discovered; 143 ready (38 need setup). Installer prints "630" — hardcoded label, cosmetic only

## Next steps (priority)
2. Analyze plugins.json fully for channelIds/webSearchProviderIds per plugin (esp. telegram, google, slack-if-present)
3. Skills dedupe analysis (workspace-skills.txt vs duplicates)
4. Build Integrations UI in App.tsx only for real implementations
5. Security regression, NSIS installer last

## Rules reminders
WORK tree only; FIX2 frozen; no OpenClaw upgrade; preserve exec.ask=always + fs.workspaceOnly + approvals + QA isolation; backups before changes; no fake PASS.

## 2026-10-03 � Final candidate probes
- install.ps1 verified: ask=always(L409), workspaceOnly(L412), 8-plugin loop(L429), webhooks=false(L431), dynamic skills(L368-375)
- FIX2 untouched (no files modified <3d)
- Plugin probes via `openclaw agent --agent main -m` (QA env OPENCLAW_STATE_DIR/CONFIG_PATH ? .openclaw-dacexy-qa):
  - memory-wiki wiki_search: PASS (real tool call, clean result)
  - workboard_create+workboard_list: PASS (card fee60b79 created+listed)
  - web_search/duckduckgo: FAIL � "no provider available". ROOT CAUSE: plugin manifest `activation.onStartup=false` ? loaded but provider not registered. Needs provider selection config (likely tools.web.search.provider=duckduckgo) or activation flag � INVESTIGATE next
- plugins list contracts: memory-wiki=5 tools, workboard=34, llm-task=1; duckduckgo/active-memory/thread-ownership/policy/logbook=0 tools (hooks/providers not tools � expected)
- QA gateway manually started on 18790 (node openclaw.mjs gateway --port 18790 + QA env) � supervisor NOT running (QA app not launched)
- PENDING: fix web_search provider config ? retest ? security regression ? rebuild installer ? SHA256 manifest ? FINAL-CANDIDATE-REPORT
