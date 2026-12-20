# CUSTOMER AUTHENTICATION — ROOT CAUSE REPORT

Date: 2026-11-29. Target: `https://dacexy-ai.onrender.com` (production backend). Backend source inspected: `DACEXY-WORK-ONBOARDING/backend/` (FastAPI + SQLAlchemy).

---

## ROOT CAUSE — CONFIRMED BY EXECUTED PROBE

**The production database is unreachable. Every login attempt 500s inside `db.query(User)` before credential verification even runs.**

### Executed evidence

| Probe | Result |
|---|---|
| `GET /api/v1/health` | **200** — process alive, no DB needed |
| `POST /api/v1/auth/login` malformed email | **422** — Pydantic validation works (fails before DB) |
| `POST /api/v1/auth/login` valid-format, **nonexistent user** | **HTTP 500** — decisive: a nonexistent user never reaches `verify_password`, `create_access_token`, `create_refresh_token`, or `_user_out`; the only remaining fallible step is the DB query itself |
| `GET /api/v1/gateway/ready` | **`{"status":"not_ready","database":"unavailable"}`** — the app's own readiness probe confirms `engine.connect()` fails |

### Code-path analysis (`auth_router.py` login, lines 181–201)

For a nonexistent user the handler executes: `_check_brute_force` (in-memory dict + `cache_manager` — verified fail-safe in `cache.py`: every Redis error is swallowed, returns `None`) → `db.query(User).filter(...).first()` → **raises** → unhandled → FastAPI returns bare 500. The 401 "Invalid email or password" path is never reached because the query itself throws.

`config.py`/`db.py` are consistent: `database_url` comes from `DATABASE_URL` env; Postgres gets a pooled engine with `pool_pre_ping`. `init_db()`/`auto_create_db` defaults are off — **no code defect found in the login path**; the failure is environmental.

## Most likely underlying causes (ranked, need Render access to confirm)

1. **`DATABASE_URL` unset/misconfigured on Render** → engine points at nothing reachable.
2. **Database service down or suspended** (Render free-tier Postgres expires/sleeps; also common: DB deleted or plan lapsed).
3. **Network/auth failure** — wrong credentials, IP allowlist, or SSL mode mismatch in the stored URL.
4. Schema drift is *less* likely — a missing table/column would also 500, but `ready` reports connection-level `unavailable`, and `init_db` uses `create_all` anyway.

## What could NOT be verified (missing evidence — no guessing)

- **Render dashboard logs/env** — no access from this machine. The exact exception text (connection refused vs auth failed vs DNS) is only in Render logs.
- Whether `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET` are actually set on the service.
- Whether migrations (`alembic upgrade head`) were ever run on the production DB.
- Real-credential login success/failure (no test account credentials available; and I did not create one — signup would write to the prod DB).

## Smallest safe fix — requires Render access, NOT a code change

1. In Render dashboard → the `dacexy-ai` service → check `DATABASE_URL` is set and points at a live Postgres instance.
2. Check the Postgres instance status (free-tier DBs suspend; may need restart/upgrade).
3. Check service logs for the actual SQLAlchemy error at login time.
4. Optionally run `alembic upgrade head` against the prod DB if schema drift is confirmed.

**Optional hardening (separate, low-risk):** wrap the login handler's DB call so infrastructure failures return **503 "Service temporarily unavailable"** instead of a bare 500 — improves diagnosability but does not fix the outage. Not applied: backend deploys via Render, and no code defect was proven.

## Test results executed

- health 200, malformed→422, nonexistent-user→500, ready→`database:unavailable` — all live against production.
- NOT tested: real login (no creds), signup (would write prod DB), refresh flow, `/me` (needs token — moot while DB is down).

## Release blockers

1. **Production DB unreachable — login is 100% broken for all customers.** This is the single blocker; QA mode masks it internally but customers cannot sign in.
2. No evidence passwords/tokens are exposed in logs (none observed; login errors return generic messages).
3. QA bypass remains isolated (`DACEXY_QA_MODE` env only, cannot be enabled from UI) — preserved.

## Recommendation

Do not ship or demo login until `GET /api/v1/gateway/ready` returns `"database":"ok"`. The fix is infrastructure (Render env/DB), not code — escalate to whoever owns the Render account.
