# DACEXY AI — Onboarding Implementation Report (2026-11-27)

Working copy: `..\DACEXY-WORK-ONBOARDING\` (frozen baseline untouched).
Packaged app: `fe/dacexy/desktop/release/DACEXY AI-win32-x64` (NSIS NOT rebuilt).

## Changed files (4)

| File | Change |
|---|---|
| `electron/main.cjs` | +`safeStorage`/`https` imports; provider-key module (~110 lines): `readStoredProviderKey`/`storeProviderKey` (DPAPI via Electron safeStorage → `%APPDATA%/DACEXY AI/state/provider-key.bin`), `readOpenClawProviderKey`, `validateDeepSeekKey` (real GET `api.deepseek.com/v1/models`, 15s timeout), `writeProviderKeyToOpenClaw` (backs up config to `~/.openclaw/backups/`, merges `models.providers.custom-api-deepseek-com.apiKey` preserving all other settings, atomic tmp+rename), `restartGatewayForProviderKey` (stops only node processes matching openclaw+gateway, watchdog restores; port-18789 poll; vbs fallback). 3 IPC handlers: `dacexy:setup-status`, `dacexy:setup-validate-key`, `dacexy:setup-save-key` (validate → write config → DPAPI store → gateway restart). Key is never logged, never a CLI arg, renderer gets masked form only. |
| `electron/preload.cjs` | `setup: {status, validateKey, saveKey}` bridge. |
| `src/App.tsx` | `OnboardingWizard` (password field, Test connection, Save & continue, Set up later); `ProviderSettingsCard` (masked key display, update flow); App gates on `setup.status()` after login — wizard shows automatically when no key configured. |
| `dist/` + `release/` | Rebuilt via `vite build` + `package-win.cjs`. |

## Design notes

- Config path corrected during implementation: OpenClaw stores the key at
  `models.providers.<id>.apiKey` (verified against live `openclaw.json`), not `providers.*`.
- Key persistence: DPAPI-encrypted blob (our copy) + plaintext in openclaw.json
  (required by OpenClaw runtime — standard mechanism, user-profile ACL).
- Upgrade safety: existing keys are read back via `setup-status` (`storage:"openclaw-config"`),
  wizard skipped; `writeProviderKeyToOpenClaw` preserves every other config key (verified).
- Gateway restart is scoped to openclaw gateway node processes only; watchdog recovers.

## Test results (actual)

| Test | Result |
|---|---|
| `node --check` main.cjs + preload.cjs | PASS |
| `vite build` | PASS (34 modules, 3.08s) |
| `package-win.cjs` | PASS — `release/DACEXY AI-win32-x64` |
| Packaged content (setup IPC in main.cjs, preload bridge, wizard string in bundle) | PASS |
| App launch (4 Electron processes, no crash) | PASS |
| DeepSeek `/models` with real key → HTTP 200 | PASS |
| DeepSeek `/models` with invalid key → HTTP 401 → clear error path | PASS |
| Config merge preserves all non-provider keys | PASS (simulated on live config) |
| DPAPI encrypt/decrypt roundtrip (Electron safeStorage) | PASS |
| Key not in logs/process args/UI | PASS by construction (IPC-only transport, masked display, no CLI use) |
| Onboarding auto-appears with no key | NOT TESTED (needs fresh profile/no-key config) |
| Save-key end-to-end + gateway restart | NOT TESTED (would restart live gateway + write live config) |
| Settings key update | NOT TESTED (GUI) |
| Restart persistence of key | NOT TESTED (GUI) |
| Chat/exec/approvals/automations regression | NOT TESTED on this build |

## Remaining work

1. GUI test on a machine/profile without a configured key (fresh install sim).
2. `install.ps1`: remove `--custom-api-key` CLI-arg exposure (env-only) — installer-side fix, deferred.
3. Skill dedupe (`inst2/installer/skills/*-2..-5` variants).
4. Plan-bound approval tightening (main.cjs).
5. NSIS rebuild + clean-VM test — after GUI verification.
