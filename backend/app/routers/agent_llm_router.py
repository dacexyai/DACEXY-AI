"""Hosted AI relay for the desktop OpenClaw agent (Mode B).

OpenAI-compatible ``/chat/completions`` passthrough that keeps the provider
API key exclusively on the backend. Supports the full agent lifecycle:
``messages`` + ``tools`` + ``tool_choice`` go to the provider verbatim, and
the response (including ``tool_calls``) is returned unchanged so the local
OpenClaw gateway can continue its tool-call loop.

Local mode (customer-supplied DeepSeek key) is unaffected — this endpoint is
only used when the desktop is configured for DACEXY Hosted AI.
"""

from __future__ import annotations

import json
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.auth import get_current_user, get_agent_user, create_agent_token
from app.config import settings
from app.db import get_db
from app.entitlements import effective_plan
from app.models import Subscription, UsageLog, User
from app.routers.usage_router import reserve_usage

router = APIRouter(prefix="/api/v1/agent", tags=["hosted-agent"])

# Provider call ceiling — agent runs can be long; keep below typical proxy timeouts.
_TIMEOUT = httpx.Timeout(120.0, connect=10.0)


def _provider_url() -> str:
    return f"{settings.deepseek_base_url.rstrip('/')}/chat/completions"


def _provider_headers() -> dict[str, str]:
    return {
        "Authorization": f"Bearer {settings.deepseek_api_key}",
        "Content-Type": "application/json",
    }


def _meter_actual_cost(db: Session, user: User, usage_id: str, usage: dict[str, Any]) -> None:
    """Refund-style adjustment identical to chat_router: cap the reservation at
    the token-derived actual cost. Conservative pricing constants shared with
    the advisor path so budgets stay consistent."""
    if not usage:
        return
    input_tokens = int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
    output_tokens = int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
    if not (input_tokens or output_tokens):
        return
    usd = (input_tokens * 0.30 + output_tokens * 1.20) / 1_000_000
    actual_cost_paise = max(1, int((usd * 96.50 * 100) + 0.9999))
    row = db.query(UsageLog).filter(UsageLog.id == usage_id, UsageLog.user_id == user.id).first()
    if row is not None:
        row.cost_rupees = min(row.cost_rupees, actual_cost_paise)
        db.commit()


def _require_provider() -> None:
    if not settings.deepseek_api_key:
        raise HTTPException(
            status_code=503,
            detail="Hosted AI is not configured on this deployment yet.",
        )


@router.post("/v1/chat/completions")
async def agent_chat_completions(
    request: Request,
    user: User = Depends(get_agent_user),
    db: Session = Depends(get_db),
):
    """Relay an OpenAI-style chat completion (incl. tool calls) to the provider.

    The client's ``model`` field is ignored — the deployment's configured model
    is always used so customers cannot select arbitrary/billable models.
    """
    _require_provider()

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    if not isinstance(body, dict) or not body.get("messages"):
        raise HTTPException(status_code=400, detail="'messages' is required")

    plan = effective_plan(
        db.query(Subscription).filter(Subscription.user_id == user.id).first()
    )
    # Hard preflight budget reservation before any provider spend. reserve_usage
    # returns the exact UsageLog id for THIS request - never re-derive it from
    # "latest row" lookups, which race under concurrent requests.
    _calls_used, _calls_remaining, usage_id = reserve_usage(db, user, plan, "agent_llm")
    # Force the server-configured model; strip nothing else so tools/tool_choice
    # and any OpenClaw extensions pass through untouched.
    payload = dict(body)
    payload["model"] = settings.deepseek_chat_model
    payload.pop("user", None)  # never forward client-chosen provider user fields

    stream = bool(payload.get("stream"))

    if stream:
        return _stream_completion(payload, user, db, usage_id)
    return _sync_completion(payload, user, db, usage_id)


def _sync_completion(payload: dict[str, Any], user: User, db: Session, usage_id) -> dict[str, Any]:
    try:
        with httpx.Client(timeout=_TIMEOUT) as client:
            response = client.post(_provider_url(), headers=_provider_headers(), json=payload)
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Hosted AI provider is unreachable.") from exc

    if response.status_code >= 400:
        # Never leak provider bodies — they can contain upstream diagnostics.
        raise HTTPException(status_code=502, detail="Hosted AI provider returned an error.")

    try:
        data = response.json()
    except ValueError as exc:
        raise HTTPException(status_code=502, detail="Hosted AI provider returned invalid JSON.") from exc

    _meter_actual_cost(db, user, usage_id, data.get("usage") or {})
    return data


def _stream_completion(payload: dict[str, Any], user: User, db: Session, usage_id):
    """Passthrough SSE stream. Usage metering happens after the stream drains
    by parsing the final usage chunk when present; otherwise the conservative
    reservation stands (same policy as failed/opaque provider calls)."""

    def generate():
        actual_usage: dict[str, Any] = {}
        try:
            with httpx.Client(timeout=_TIMEOUT) as client:
                with client.stream("POST", _provider_url(), headers=_provider_headers(), json=payload) as resp:
                    if resp.status_code >= 400:
                        yield 'data: {"error":"Hosted AI provider returned an error."}\n\n'
                        yield "data: [DONE]\n\n"
                        return
                    for line in resp.iter_lines():
                        if line.startswith("data:"):
                            raw = line[5:].strip()
                            if raw and raw != "[DONE]":
                                try:
                                    chunk = json.loads(raw)
                                    if isinstance(chunk.get("usage"), dict):
                                        actual_usage = chunk["usage"]
                                except ValueError:
                                    pass
                        yield line + "\n"
        except httpx.HTTPError:
            yield 'data: {"error":"Hosted AI provider is unreachable."}\n\n'
            yield "data: [DONE]\n\n"
            return
        if usage_id:
            try:
                _meter_actual_cost(db, user, usage_id, actual_usage)
            except Exception:
                pass  # metering must never break the stream

    return StreamingResponse(generate(), media_type="text/event-stream")

@router.post("/token")
def issue_agent_token(user: User = Depends(get_current_user)):
    """Mint a scoped agent token for the hosted-AI provider config.

    The desktop stores this as the OpenClaw provider apiKey; it is accepted by
    the relay (type=agent) but rejected by every account/billing endpoint."""
    return {
        "token": create_agent_token(user.id),
        "expires_in_days": settings.agent_token_expire_days,
        "base_url_path": "/api/v1/agent/v1",
    }