# CREDENTIALS & AUTHORIZATION DESIGN

Date: 2026-12-02. No secrets handled; design only.

## Current model (working, keep)

- **DeepSeek key**: entered once in onboarding → validated → stored via Electron `safeStorage` (DPAPI) in `provider-key.bin` under QA/prod app-data dir. Never in renderer logs/CLI args.
- **OpenClaw gateway token**: generated locally by install.ps1, stored in `~/.openclaw/openclaw.json`, used for WS auth loopback-only.
- **Telegram bot token**: entered in Integrations UI → passed to `channels add --use-env` via child-process env (never cmdline) → stored by OpenClaw in its own profile.
- **Exec approvals**: `exec.ask=always`, per-command canonical grants, 15-min TTL, session/run-bound, fail-closed — unchanged.

## The one real zero-config gap: customer AI key

Requirement asks: can DACEXY offer a centrally managed AI service so customers need no API key?

**Feasible design (requires backend, blocked on DB migration):**
1. Customer logs into DACEXY account (auth exists; backend DB currently down → Supabase migration pending).
2. Desktop app calls `POST /api/v1/chat/proxy` with JWT → backend holds the DeepSeek/OpenAI key server-side → streams completion back.
3. Key never touches the desktop; revocable per-account; usage metered via existing `usage_logs`.
4. Fallback: keep BYOK onboarding as option B for privacy/offline.

**Blockers:** production DB unreachable (login 500 — Supabase migration decided but not executed); needs backend endpoint + rate limiting + cost controls. This is the correct long-term answer but cannot ship until backend is healthy.

**Interim honest position:** BYOK onboarding stays — it IS the zero-config experience minus one paste-field. Do not fake a hosted service.

## Rules preserved

- No invented/hardcoded/secretly-obtained credentials.
- External account auth always explicit user action (OAuth/token paste in-app).
- Inbound channel messages must never auto-escalate privileges — approvals still gate exec regardless of source (verify `exec.approval` path is channel-agnostic — it is, gateway-level).
- RLS note: backend uses direct Postgres (RLS N/A); if Supabase Data API ever exposed to clients, enable RLS then.
