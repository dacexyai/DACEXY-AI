# Dacexy Backend

## Run locally
pip install -r requirements.txt --break-system-packages
cp .env.example .env   # fill in Razorpay keys
uvicorn app.main:app --reload --port 8000

## What it does
- Auth: /api/v1/auth/signup, /api/v1/auth/login, /api/v1/auth/me (JWT)
- Billing: /api/v1/billing/create-order (Razorpay Order API),
  /api/v1/billing/verify-payment (signature verification),
  /api/v1/billing/webhook (payment event handling)
- License: /api/v1/license/mine (show key on dashboard), /api/v1/license/verify
  (called by the DESKTOP APP, not the browser)

## Important: how the agent connects
OpenClaw's Gateway binds to loopback (127.0.0.1:18789) on the user's own PC by
design/security default. This cloud backend can NOT reach it remotely.
So: desktop app validates the license key against /api/v1/license/verify, then
talks to its own local Gateway directly. The website handles accounts, billing and the Business Advisor API; the desktop agent execution path remains local.
