# DACEXY WORK — Five Business Workflow Validation Report

Date: 2026-11-28. Build: `DACEXY-WORK-ONBOARDING` packaged QA app (`DACEXY AI QA` profile, `DACEXY_QA_MODE=1`, CDP :9225). OpenClaw state: `~/.openclaw-dacexy-qa` (gateway :18790). All test data synthetic under `~/.openclaw-dacexy-qa/workspace/qa-testdata/`. Frozen FIX2 baseline untouched; NSIS not rebuilt.

API spend: ~6 chat messages total (WF1, WF2, WF3×2, WF5, plus approval interactions). WF4 used `openclaw cron` CLI directly (no LLM for create/list/disable); scheduled fires used the agent (~3 small runs before disable).

---

## Workflow 1 — Excel and business reporting: PASS

- **Task:** clean/organize `qa-testdata/inputs/sales.csv` (40 synthetic rows), compute totals/by-product/best product, produce formatted Excel report with summary.
- **Output:** `qa-testdata/QA_SALES_REPORT.xlsx` (8,305 B; sheets `Data` + `Summary`).
- **Independent verification (openpyxl + recompute from CSV):** total revenue **6840.94**, units **411**, AOV **171.02**, best product **Widget B $1832.25** — all match agent output exactly.
- **Approvals:** exec commands prompted via approval cards; approved per-command.
- **Errors:** none.

## Workflow 2 — Documents and file automation: PASS

- **Task:** produce exec brief, business report, organize files, summarize a supplied doc, preserve originals.
- **Output:** `brief.md` (1,423 B), `Q3_Business_Report.docx` (37,784 B — valid docx), `inputs/` copies byte-identical, `archive/` organized; originals preserved.
- **Independent verification:** file sizes/structure checked locally; docx opens as valid OOXML.
- **Approvals:** correct — one `exec.approval.resolve` IPC timeout observed under gateway load (surfaced as renderer error; retried OK). Noted as minor robustness risk.
- **Errors:** one transient approval-resolve timeout (see risks).

## Workflow 3 — Browser automation: PARTIAL

- **Attempt 1 (local `form.html` on 127.0.0.1:8899): BLOCKED by design.** Browser navigation to loopback rejected (`browser navigation blocked by policy`); `web_fetch` also blocks private/internal IPs (SSRF guard). No page loaded, nothing submitted. This is correct security behavior, not a defect — but it means local test pages cannot be used.
- **Attempt 2 (public `https://example.com`, read-only): PARTIAL PASS.** Page opened, first paragraph extracted verbatim and correct. **However the agent falsely claimed the page has no `<h1>`** — example.com does contain `<h1>Example Domain</h1>`; agent reported `h1Count: 0`. Extraction was right; DOM-query claim was wrong (hallucinated verification detail).
- **Form fill + submit: NOT TESTED** — no safe public form endpoint available; loopback blocked by policy. Approval-gating of browser actions could not be exercised.
- **Verdict:** browser open + read works on public web; accuracy of structured DOM claims is unreliable; write/submit path unverified.

## Workflow 4 — Scheduled automation: PASS (with defects found & fixed)

- **Setup:** Automation Center UI → "Every N minutes" → interval 2 → cron `*/2 * * * *`, tz Asia/Calcutta, prompt: write timestamp to `qa-testdata/cron_marker.txt`.
- **Defect found:** first UI create silently failed. Root cause: QA `openclaw.json` still had `gateway.port: 18789` (seeded from FIX2 config). The QA gateway listens on 18790 via `--port` spawn arg, but `openclaw cron/automations` CLI reads the config port → **all scheduler CLI calls targeted the FIX2 gateway**. Fixed: QA config `gateway.port` → `18790` (backup `openclaw.json.bak-portfix`). This was a real QA/FIX2 isolation hole — had FIX2's gateway been up, the QA job would have been created on production.
- **Leak check:** FIX2 gateway (18789) is not running; both failed attempts timed out → **nothing was created on FIX2**. Verified.
- **Execution:** job `838f066b-…` created via CLI; fired at 2-min boundaries (run history: 3 entries, sequential, no duplicates). `cron_marker.txt` written with `2026-11-28T16:58:00+05:30` — verified on disk.
- **Run status caveat:** all 3 runs ended `status: error` — the agent's side-effect succeeded but its final PowerShell verify command failed on quoting (`New-Item ... ; Get-Content` mixed-quote issue), and delivery `announce -> last` fails closed (no messaging channel configured — expected; the app's own create path passes `--no-deliver`).
- **Restart persistence:** full app+gateway restart → `cron show` returns the job intact (`enabled: no`, schedule preserved, `last: 22m ago`). **Persists.** Note: `cron list` only returns enabled jobs — the UI "Schedules 0" count would show 0 for disabled jobs; cosmetic.
- **Double execution:** none observed — one run per schedule tick; isolated sessions.
- **Cleanup:** job disabled after testing to stop API spend; definition retained for inspection.

## Workflow 5 — Lead-list management: PASS (minor quality caveat)

- **Task:** normalize `prospects.csv` (14 rows), dedupe on same-email (ci) OR same company+contact, keep first occurrence, write `prospects_clean.csv`, report removals.
- **Output:** `qa-testdata/prospects_clean.csv` — 11 data rows.
- **Independent verification:** manual rule check confirms exactly 3 duplicates (rows 3, 5, 8 — all email-rule) → 14−3=11. **Agent's count and per-row rule attribution are correct.**
- **Normalization quality:** whitespace trimmed, emails lowercased, phones digit-normalized — good. **Caveat:** title-casing mangles acronyms (`Beta Llc`, `Zeta Gmbh`, `Kappa Kk`, `Lambda Sa` vs original `LLC/GmbH/KK/SA`). Acceptable for synthetic data; flag for real-world use.
- **Approvals:** exec approval prompted and granted (`py .openclaw/tmp/clean_prospects.py`) — approval system engaged correctly.
- **Errors:** none.

---

## Cross-cutting findings

1. **FIXED — scheduler port leak:** QA `openclaw.json` `gateway.port` corrected 18789→18790. Without this, every Automations UI action in QA mode targeted the production gateway. Recommend the same check for any other port-bearing config keys.
2. **KNOWN — loopback/private-IP block:** browser + web_fetch refuse 127.0.0.1/RFC1918. Intended SSRF policy; document for testers (use public URLs only).
3. **MINOR — approval-resolve IPC timeout** observed once under load (WF2); surfaced as error, retry worked.
4. **MINOR — agent verification claims unreliable:** WF3 agent misreported DOM state (`h1Count:0` on a page with `<h1>`). Side effects verified independently here; users should not trust unverified agent self-reports.
5. **MINOR — `cron list` hides disabled jobs**; UI count can read 0 while disabled jobs exist.

## Remaining untested

- Browser form submit / irreversible-action approval gating (no safe endpoint; loopback blocked).
- WF4 end-to-end through the UI create path after the port fix (CLI path verified; UI uses identical CLI args).
- Scheduled job delivery to a chat channel (no channel configured in QA — fail-closed observed).

## Recommendation

Five workflows exercised against the QA build. WF1/WF2/WF5 fully verified; WF3 partially (public read OK, submit untested, one inaccurate agent claim); WF4 verified including restart persistence after fixing a genuine QA→FIX2 scheduler isolation defect. QA build is suitable for continued internal testing. Before customer release: re-test browser submit path on a staging site, fix acronym-preserving normalization expectation, and consider surfacing `cron list` disabled jobs in the UI.
