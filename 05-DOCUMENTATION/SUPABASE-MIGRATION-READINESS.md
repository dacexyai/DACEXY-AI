# SUPABASE MIGRATION — READINESS REPORT (Phase 1 audit complete; no changes made)

Date: 2026-11-29. Scope: `DACEXY-WORK-ONBOARDING/backend` (FastAPI). Production currently 500s on all logins because the Render Postgres is unreachable (`/api/v1/gateway/ready` → `database:unavailable`). No production config changed; frozen FIX2 untouched; NSIS not rebuilt.

---

## PHASE 1 — AUDIT RESULTS

### 1. Driver & ORM
- **SQLAlchemy** (`create_engine`, `sessionmaker`, `QueuePool`) + **Alembic** migrations (9 revisions).
- Driver: standard `postgresql://` URL → psycopg2-family driver (whatever `DATABASE_URL` scheme specifies — confirm exact driver package in `requirements.txt` before cutover; likely `psycopg2-binary` or `psycopg[binary]`).

### 2. Models / tables (8)
`users`, `subscriptions`, `licenses`, `payments`, `usage_logs`, `refresh_sessions`, `webhook_events`, `advisor_messages` — all in `app/models.py`.

### 3. Migration history
`backend/alembic/versions/`: `001_initial_schema` … `009_advisor_memory` (+ `008_restore_migration_chain`). Chain is intact; `alembic upgrade head` is the supported path — **use it on Supabase, do not `create_all`** (prod already expects migrated schema; `auto_create_db` defaults False anyway).

### 4. Auth DB dependencies
- `users` (credentials, profile), `refresh_sessions` (JTI rotation — **atomic conditional UPDATE**, concurrency-safe), `subscriptions` (via `effective_plan`), `licenses`.
- JWT itself is stateless (HS256, `jwt_secret` env) — no DB needed for token verify; `/auth/me`, `/auth/refresh`, `/auth/login`, `/auth/signup` all hit DB.
- Brute-force counter uses Redis w/ memory fallback — **fail-safe, not a blocker** (but see §7).

### 5. DATABASE_URL config
- `app/config.py`: `database_url` from env, default `sqlite:///./dacexy.db`; production validator **rejects SQLite** and requires non-loopback `REDIS_URL` + real `FRONTEND_URL` when `APP_ENV=production`.
- **Action:** set Render env `DATABASE_URL` to the Supabase connection string at cutover. No code change needed — the app already consumes the env var.

### 6. Pooling & SSL
- Postgres branch: `QueuePool pool_size=10, max_overflow=20, pool_pre_ping=True, pool_recycle=3600` — good for Supabase.
- **SSL:** no explicit `sslmode`/`connect_args` for Postgres — Supabase requires SSL (`sslmode=require`). Supabase connection strings include `sslmode=require` in the URI; if using the pooler, append it explicitly. Verify after cutover via `/api/v1/gateway/ready`.

### 7. Postgres-dependent endpoints
All of `/api/v1/auth/*` (signup/login/me/refresh/users), `/api/v1/gateway/ready`, plus chat/usage/license/razorpay routers that touch `users`/`subscriptions`/`payments`/`usage_logs`/`webhook_events`/`advisor_messages`. **Every feature is DB-dependent — the outage takes down the whole backend, not just login.**

### 8. Schema/migration version
Head = revision `009_advisor_memory`. `alembic_version` table tracks it; verify on Supabase after `upgrade head`.

### 9. Existing production data recovery
- **Unknown / likely unrecoverable.** Render Postgres is unreachable; if the instance is suspended (not deleted), data persists and can be recovered via Render dashboard → connect/pg_dump. **Dashboard action required:** check whether the DB instance still exists before assuming data loss. Do NOT create the Supabase schema until recovery attempt is done.
- If DB is truly gone: there is no customer data to migrate (signup may never have worked in prod — login 500'd since at least this session). Confirm via Render logs whether any signup ever succeeded.

### 10. Postgres-specific SQL needing adjustment
- Only raw SQL found: `SELECT 1` (health) — portable.
- `auth_router.refresh` uses SQLAlchemy `update()` ORM construct — portable.
- **No Postgres-specific DDL/DML found.** Supabase is plain Postgres — schema ports cleanly. Watch for: `gen_random_uuid()`/`uuid` defaults in migrations (Supabase supports `pgcrypto`/`uuid-ossp`; enable extension if migration requires it), and `BYTEA`/JSONB columns if any (models use standard types — verify in migration files during cutover).

---

## PHASE 2 — SUPABASE COMPATIBILITY PLAN

**Two projects:** `dacexy-prod`, `dacexy-qa` — separate DBs, separate `DATABASE_URL`s. QA backend (if ever deployed) points at QA project; production Render service points only at prod project.

**Connection method decision (verify, don't guess):**
- Render outbound is **IPv4** (Render does not provide IPv6 egress) → Supabase **direct connection (`db.<ref>.supabase.co:5432`) will NOT work** from Render.
- **Use Supabase Session pooler** (Supabase dashboard → Connect → "Session pooler", port 5432, user `postgres.<project-ref>`) — transaction pooling (6543) is **unsafe for SQLAlchemy** (prepared statements/transactions break; `pool_pre_ping` helps but session state leaks). Session mode preserves session semantics.
- SSL: pooler requires `sslmode=require` — include in URL.

**Driver:** keep whatever `requirements.txt` pins; psycopg2 works with Supabase pooler. If `psycopg` v3 is used, same URL format.

## PHASE 3 — DATA SAFETY SEQUENCE

1. **Recover check first:** Render dashboard → confirm Postgres instance state; if alive, `pg_dump` full backup BEFORE touching anything. Store dump outside both clouds.
2. Create `dacexy-prod` Supabase project → note pooler URL (never commit it).
3. `alembic upgrade head` against empty Supabase DB (fresh schema, no data mixing).
4. If old DB recoverable: `pg_dump --data-only` → `pg_restore`/`psql` into Supabase → **verify row counts per table** (`users`, `subscriptions`, `licenses`, `payments`, `usage_logs`, `refresh_sessions`, `webhook_events`, `advisor_messages`) and FK integrity.
5. **Never** run `create_all`/`drop` on prod; never seed fake users.
6. QA project: same `alembic upgrade head`, zero customer data — used only for QA backend testing.

## PHASE 4 — AUTH TEST PLAN (post-cutover, staging first)

Against QA Supabase first, then prod:
- `GET /api/v1/gateway/ready` → `database:ok`
- Signup → 200 + tokens; duplicate email → 409
- Valid login → 200 + access+refresh tokens; `/auth/me` with token → 200
- Invalid password → 401; 5 failures → 429 brute-force
- Refresh rotation → old JTI revoked (concurrent refresh → one 401)
- Restart backend → tokens still verify (JWT stateless; refresh sessions persist in DB)
- User isolation: user A's `/me` never returns user B's data
- No Supabase service-role key or DB URL anywhere in desktop bundle/logs (verify `PACKAGED-APP-SHA256-MANIFEST` grep)

**RLS:** backend uses direct Postgres connection as `postgres` role — **RLS does not apply** to this path (RLS only affects Supabase Data API/PostgREST, which the backend does not use). If any future feature exposes Supabase REST directly to the client, enable RLS + policies then; for now, keep all DB access backend-only (already the design). Document this decision.

## REQUIRED DASHBOARD ACTIONS (human)

1. Render: check Postgres instance status; export/backup if recoverable; note current `DATABASE_URL` presence.
2. Supabase: create `dacexy-prod` + `dacexy-qa` projects; copy **Session pooler** connection strings (port 5432).
3. Render env: set `DATABASE_URL`=<prod pooler URL with `sslmode=require`> at cutover only.

## MIGRATION SEQUENCE (exact)

1. Backup old DB (if alive) → verify dump restores locally.
2. `dacexy-qa`: `alembic upgrade head` → run Phase-4 auth tests against a QA backend instance.
3. `dacexy-prod`: `alembic upgrade head` → data restore (if any) → row-count verification.
4. Point Render `DATABASE_URL` at prod pooler → restart service → `/ready` check → login smoke test.
5. Rollback plan: keep old `DATABASE_URL` value recorded (in password manager, not repo) for instant revert.

## CODE CHANGES REQUIRED

**None required for connectivity** — `DATABASE_URL` env already drives everything. Optional hardening (separate PR): catch DB exceptions in auth router → return 503 instead of bare 500.

## RISKS

- **Render→Supabase egress**: session pooler adds ~latency per connection; `pool_size=10` is fine, monitor cold starts.
- **Prepared statements**: if driver is psycopg2, fine; if psycopg3, ensure `prepare_threshold` compatible — test on QA first.
- **IPv6 assumption**: if Render ever gains IPv6, direct connection becomes possible — re-evaluate then; session pooler remains safe regardless.
- **Data loss**: if Render DB is unrecoverable, any real customer accounts are gone — signup must be re-tested post-migration; communicate accordingly.
- Supabase free-tier pauses after inactivity — production needs paid tier or accept cold-start delay.

## STOP POINT

Audit complete; **no migration executed, no production config touched**. Awaiting: Render DB status confirmation + Supabase project creation, then Phase-2 connection verification on QA before any prod cutover.
