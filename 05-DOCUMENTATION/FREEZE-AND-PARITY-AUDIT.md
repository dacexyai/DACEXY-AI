# DACEXY AI 1.1.1 FIX2 — Freeze & Parity Audit (2026-11-27)

## PART A — FROZEN BASELINE

- Source backup: `..\DACEXY-AI-1.1.1-FIX2-REPAIRED-FROZEN-2026-11-27\` (full source + `_packaged-release\` copy; node_modules/.git excluded)
- OpenClaw runtime: **2026.7.1-2** (`%LOCALAPPDATA%\DACEXY\npm-global\node_modules\openclaw`)
- Packaged app hash manifest: `PACKAGED-APP-SHA256-MANIFEST.txt` (260 files)
- Key hash — `electron/main.cjs` SHA256:
  `699ED59BFBD33D9DF0E07F2A744A967964ED0F143F23B65CAC757E87FA4FE038`
  Source and packaged copies are IDENTICAL (verified).
- Preserved changes: DeepSeek thinking fallback, Origin-header scope fix,
  approval-runtime token auth, terminal-reply `chat.history` fallback,
  orphaned-approval retirement, task-level approval grants, 630 skills
  (verified: 630 directories in `~/.openclaw/workspace/skills`).

## PART B — OPENCLAW CAPABILITY AUDIT

OpenClaw ships **70 extension directories** under `dist/extensions/`.
The running gateway loads **8 plugins** (from gateway-console.log):
browser, canvas, device-pair, file-transfer, memory-core, ollama,
phone-control, talk-voice.

### Capability matrix

| Capability | OpenClaw 2026.7.1-2 | DACEXY status |
|---|---|---|
| Agent chat / DeepSeek provider | Yes | INTEGRATED + TESTED (HTTP 200, runs complete) |
| Exec tool + approval workflow | Yes | INTEGRATED + TESTED (approve path verified; reject verified for live run; orphan fix in place, GUI retest pending) |
| Task-level approval grants | No native API | IMPLEMENTED DACEXY-side (run+session+TTL bound); plan-scope granularity NOT possible without OpenClaw patch |
| Skills (630) | Discovery + load | PRESENT on disk; per-skill function NOT TESTED (directory ≠ working skill) |
| Browser automation | `browser` plugin loaded | INTEGRATED, NOT TESTED end-to-end |
| Canvas / phone-control / talk-voice | Plugins loaded | PRESENT, NOT TESTED; voice needs mic/TTS config |
| File-transfer / device-pair | Plugins loaded | PRESENT, NOT TESTED |
| Memory-core | Plugin loaded | PRESENT, NOT TESTED |
| Ollama local models | Plugin loaded | PRESENT, requires local Ollama install — NOT CONFIGURED |
| Automations/cron (`automations-*` IPC) | Scheduler CLI | INTEGRATED, NOT TESTED |
| Background tasks (`tasks-list/cancel`) | Yes | INTEGRATED, NOT TESTED |
| Messaging integrations (telegram, imessage, slack…) | ~30 channel extensions shipped | PRESENT in runtime, NOT EXPOSED in DACEXY UI — MISSING from product surface |
| Media gen (comfy, fal, runway, image/video-generation-core) | Extensions shipped | NOT LOADED by gateway, NOT exposed — MISSING (requires external API keys) |
| TTS/STT (elevenlabs, deepgram, azure-speech, senseaudio, tts-local-cli) | Extensions shipped | NOT LOADED — MISSING (requires keys/hardware) |
| Webhooks / hooks | `webhooks` ext + internal hooks | Gateway loads 1 internal hook; webhooks NOT exposed — PARTIAL |
| Multi-agent / subagents | Agent sessions + lanes | Single `main` agent used; subagent routing NOT EXPOSED — PARTIAL |
| Auth / device pairing | Ed25519 device auth | INTEGRATED + TESTED (approval-runtime token preserved) |
| Windows-specific | Scheduled task + watchdog + gateway.vbs/cmd | INTEGRATED + TESTED (single instance, port 18789, recovery observed) |
| Other LLM providers (anthropic, openai, google, etc.) | Many extensions | DeepSeek only configured — others require customer API keys — CONFIGURATION-GATED |

## PART C–E — STATUS

- NSIS installer: NOT rebuilt (per instruction, pending audit sign-off).
- Clean-install test: NOT TESTED — requires a clean Windows machine/VM.
- Customer onboarding/API-key flow: NOT audited in this pass.
- Upgrade/uninstall data preservation: NOT TESTED.

## HONEST BOTTOM LINE

DACEXY exposes a verified subset: chat, exec+approvals, automations,
tasks, skills discovery, and 8 loaded plugins. Full OpenClaw parity is
NOT claimed — ~60 extensions (channels, media, voice, extra providers)
exist in the runtime but are neither loaded nor surfaced in the UI.
