# ZERO-CONFIGURATION GAP REPORT

Date: 2026-12-02.

## Works today (one-click, verified)

EXE → silent install → Node+OpenClaw+gateway+watchdog+skills+plugins auto-provisioned → app launches → onboarding → DeepSeek key → chat/tasks/approvals/automations. No terminal/PowerShell/manual config for the customer.

## Gaps ranked

| # | Gap | Severity | Effort | Blocker? |
|---|---|---|---|---|
| 1 | Customer must supply DeepSeek API key | HIGH (only mandatory human step) | Hosted proxy = backend work | YES for true zero-config |
| 2 | 9 no-cred plugins not enabled in prod installer (QA-only so far) | MED | ~10 config-set lines in install.ps1 + rebuild | No — easy fix |
| 3 | Integrations page not in prod build? | MED | Verify packaged build includes it (built after QA enablement — likely yes) | Verify |
| 4 | Channel adapters beyond Telegram absent from runtime | MED | Runtime upgrade or accept Telegram-only | Partial — document |
| 5 | ~38 bundled skills need creds/platform | LOW | UI "needs setup" labeling (partially exists) | No |
| 6 | install.ps1 slow (~60-90min first run) | LOW-MED | Batch config sets / skip doctor | UX polish |
| 7 | Uninstall removes shared provisioning | LOW (correct on single-install machines) | Per-machine audit — done, safe on clean installs | No |
| 8 | Backend login 500 (DB down) | HIGH for accounts feature | Supabase migration (decided, not started) | Blocks hosted-AI option |
| 9 | Interactive items unverified on installed copy | MED | Clean-VM test (human) | Release gate |

## Impossible without user involvement (by design)

- External account credentials (Telegram bot token, voice/search provider keys, OAuth) — must be user-supplied; we provide secure in-app setup only.
- Per-command execution approvals — security requirement, cannot be zero-click.
- Physical device pairing (phone-control, device-pair).

## Recommended path to true zero-config

1. Ship BYOK 1.1.2 after clean-VM certification (closest to zero-config possible today).
2. Add installer auto-enable for the 9 no-cred plugins (quick win).
3. When backend DB is migrated: add hosted-AI proxy → optional "Sign in, no key needed" mode; keep BYOK as alternative.
