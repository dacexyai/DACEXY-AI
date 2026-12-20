# AUTOMATIC CAPABILITY INSTALLATION PLAN

Date: 2026-12-02. Builds on `OPENCLAW-CAPABILITY-INVENTORY.md` (67 bundled plugins: 59 loaded / 8 disabled) and the QA enablement already executed.

## Already auto-installed by installer (no action needed)

- OpenClaw 2026.7.1-2 runtime + Node 22.22.3 (SHA256-pinned)
- 59 default-loaded plugins: browser, canvas, device-pair, file-transfer, memory-core, ollama, phone-control, talk-voice + all provider plugins (anthropic, google, openai, xai, mistral, deepgram, elevenlabs, etc.)
- 126 unique workspace skills → auto-discovered by OpenClaw
- Gateway + watchdog + scheduled tasks

## To auto-enable in installer (no credentials required — verified in QA)

Add to install.ps1 config-set block (same keys proven live):
```
plugins.entries.duckduckgo.enabled   = true   (web search, free)
plugins.entries.memory-wiki.enabled  = true   (5 wiki tools)
plugins.entries.workboard.enabled    = true   (34 sub-agent/task tools)
plugins.entries.llm-task.enabled     = true
plugins.entries.active-memory.enabled= true
plugins.entries.webhooks.enabled     = true
plugins.entries.thread-ownership.enabled = true
plugins.entries.policy.enabled       = true
plugins.entries.logbook.enabled      = true
```
Telegram plugin enable = yes, but channel needs bot token → setup UI only (already built).

## Credential-gated (cannot auto-configure — by design)

| Capability | Needs | UX |
|---|---|---|
| DeepSeek chat | API key | Onboarding wizard (exists) |
| Telegram channel | Bot token from @BotFather | Integrations page (exists) |
| Voice (talk-voice, deepgram, elevenlabs, azure-speech, xai, volcengine, senseaudio) | Provider API key | Settings → provider card (exists for DeepSeek; extend pattern) |
| Web search alt (brave/google) | Search API key | Optional — duckduckgo needs none |
| Image/video gen (fal, runway, comfy, huggingface, volcengine) | Provider key | Future settings card |
| device-pair / phone-control | Physical paired device | N/A until hardware |
| ollama local LLM | Local Ollama install | Optional fallback provider |
| Slack/Discord/WhatsApp/etc | NOT BUNDLED in 2026.7.1-2 | Requires runtime upgrade or external package — document as unsupported |

## Skills

- Installer already copies all 126 → auto-registered. `skills list` shows ready/needs-setup per skill; ~38 bundled skills need creds/platform — surface this honestly in UI (Integrations page already lists plugin status; add skills tab later).

## Implementation steps (ordered)

1. Add the 9 no-cred `plugins.entries.*` config sets to install.ps1 → rebuild installer → verify `plugins list` shows them loaded on clean install.
2. Extend Integrations page: skills tab (ready/needs-setup counts from `skills list`), per-plugin enable/disable toggles writing `plugins.entries.<id>.enabled` via a new IPC.
3. Keep credential flows in-app only (never CLI args/logs) — pattern already proven with `--use-env`.
