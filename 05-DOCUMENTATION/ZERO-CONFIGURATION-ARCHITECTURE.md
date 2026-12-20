# ZERO-CONFIGURATION ARCHITECTURE — DACEXY 1.1.2 AUDIT

Date: 2026-12-02. Artifact audited: `release\DACEXY-AI-Setup-1.1.2.exe` SHA256 `A65674E2…FA69B`. No code changed.

## What already works (zero-config today)

| Requirement | Status | Evidence |
|---|---|---|
| One EXE, no manual Node/Python/OpenClaw | **YES** | install.ps1 pins Node 22.22.3 (SHA256-verified MSI) + `npm i -g openclaw@2026.7.1-2`; no user action |
| Auto runtime/gateway/watchdog provisioning | **YES** | install.ps1: config sets, gateway scheduled task "OpenClaw Gateway", watchdog task "DACEXY OpenClaw Gateway Watchdog" (AtLogOn + health loop) |
| Skills auto-install | **YES** | 126 deduped skills copied to `~/.openclaw/workspace/skills` |
| Gateway auto-start/recovery | **YES** | watchdog + app supervisor (QA) / scheduled task (prod) |
| DPAPI credential storage | **YES** | safeStorage `provider-key.bin`, onboarding wizard |
| No terminal/PowerShell for customer | **YES** | NSIS runs install.ps1 silently (`/S` supported) |
| Plugin auto-enable | **PARTIAL** | 59 plugins load by default; QA-only extras (telegram, duckduckgo, etc.) enabled via config — **not yet in installer payload for prod** |
| Capability status UI | **PARTIAL** | Integrations view exists (QA build) — shows plugin/channel status, Telegram setup |
| First-launch → main app | **YES** | MUI_FINISHPAGE_RUN launches exe; onboarding wizard on clean profile |

## What blocks true zero-config

1. **DeepSeek API key is mandatory** — customer must paste a key in onboarding. No key = no agent. *This is the single biggest zero-config gap.* Options: (a) keep BYOK (current), (b) DACEXY-hosted proxy with login token (backend exists but DB is down — see migration workstream), (c) bundled local model (ollama plugin exists but needs install + weak hardware reqs).
2. **Interactive approval prompts are by design** — cannot be zero-click without weakening security (forbidden). First task always prompts once — acceptable "one click" per command class.
3. **Onboarding wizard itself** — required for key entry; already minimal.
4. **Plugin enablement for prod** — installer should write the same `plugins.entries` enables we did in QA (telegram needs token anyway; duckduckgo/memory-wiki/workboard/llm-task/active-memory/webhooks/thread-ownership/policy/logbook are no-cred → can auto-enable).
5. **Uninstall safety on shared provisioning** — uninstall.ps1 removes scheduled tasks + npm-global OpenClaw shared with FIX2; on a clean single-install machine this is correct, but must be audited per-machine (done — removes only its own tasks + `openclaw gateway uninstall`).

## Architecture verdict

Current 1.1.2 is ~90% zero-config: the only mandatory human step is **the DeepSeek API key** (and per-command approvals, which are a security feature, not a config burden). Everything else — Node, OpenClaw, gateway, watchdog, skills, plugins, shortcuts — already auto-provisions.
