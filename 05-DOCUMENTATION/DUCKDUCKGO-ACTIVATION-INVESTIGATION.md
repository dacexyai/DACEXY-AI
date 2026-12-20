# DUCKDUCKGO ACTIVATION INVESTIGATION

Date: 2026-10-03. Runtime: OpenClaw 2026.7.1-2 (0790d9f). QA-only changes; FIX2 untouched; installer NOT rebuilt.

## ROOT CAUSE — FOUND & FIXED (documented config, not guessed)

`dist\extensions\duckduckgo\openclaw.plugin.json` declares `"activation": {"onStartup": false}` → plugin **loads** but its `registerWebSearchProvider` only runs when the provider is **selected in config**. With no selection, `resolveWebSearchCandidates` returns empty → `web_search is disabled or no provider is available`.

**Supported config (from `onboard-search--eFR5kSD.js` `applySearchProviderSelection`):**
```
tools.web.search.provider = "duckduckgo"
tools.web.search.enabled   = true
```
Setting the provider also auto-enables the plugin entry (`enablePluginInConfig`) — matching the wizard's behavior.

## EXECUTED EVIDENCE

1. `openclaw config set tools.web.search.provider duckduckgo` → "Updated. No gateway restart needed."
2. `openclaw config set tools.web.search.enabled true` → same.
3. Agent probe: `openclaw agent --agent main -m "Search the web for 'OpenClaw AI assistant'…"` →
   **PASS** — returned real result: *"OpenClaw — Open-Source AI Assistant — https://openclaw.ai/"*

## CHANGE MADE

- QA config `~/.openclaw-dacexy-qa/openclaw.json`: +`tools.web.search.{provider,enabled}` (QA only).
- `inst2\installer\install.ps1`: added the same two `config set` lines after the plugin block (production path, NOT yet built).

## "13-FILE DIFF (+609/-3)" INVESTIGATION

No git repo present; could not reproduce that exact stat. WORK-vs-FIX2 file comparison shows the real deltas are concentrated in 3 code files: `main.cjs` (+460 lines: QA supervisor, CLI tree-kill, integrations IPC, approval work), `preload.cjs` (+12: integrations API), `App.tsx` (+217: Integrations view + fixes), `styles.css` (+2). Remaining delta files are reports/scripts (`dedupe-skills.js`, ~10 `.md` reports, `inst2` skills-archive move). **No unrelated or unnecessary source modifications found** — every code change maps to a documented fix (gateway supervision, integrations UI, security hardening, skills dedupe). If the 13-file diff refers to a specific tool output the user saw, it most plausibly counts these same files plus generated `dist/` artifacts.

## RESULTS

| Item | Status |
|---|---|
| Root cause identified | PASS |
| Documented config applied (QA) | PASS |
| Real web_search result via agent | PASS |
| install.ps1 production path updated | PASS (source only) |
| Installer rebuilt | NOT TESTED (per instruction — deferred) |
| webhooks | remains disabled (unchanged) |
| Security settings | unchanged (ask=always, workspaceOnly, allowlist) |
