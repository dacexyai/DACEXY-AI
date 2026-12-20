"""Authenticated web business-advisor chat endpoint."""

from datetime import datetime, timezone
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.auth import get_current_user
from app.config import settings
from app.db import get_db
from app.entitlements import effective_plan, usage_policy
from app.models import User, UsageLog, Subscription, AdvisorMessage

router = APIRouter(prefix="/api/v1/chat", tags=["chat"])

# Web-chat quota. Free accounts get exactly thirty assistant requests per UTC
# calendar month. Paid plans are not constrained by this free quota.
# Business Advisor usage is protected by the same monthly cost budget as other AI API calls.

MAX_INPUT_CHARS = 4000  # Reduced from 8000
MAX_HISTORY_MESSAGES = 8  # Reduced from 12
MAX_HISTORY_CHARS = 8000  # Reduced from 24000


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=6000)


class ChatBody(BaseModel):
    message: str = Field(min_length=1, max_length=MAX_INPUT_CHARS)
    history: list[ChatMessage] = Field(default_factory=list, max_length=MAX_HISTORY_MESSAGES)


def _limit_for_plan(plan: str) -> int:
    return usage_policy(plan)["monthly_api_calls"]


def _advisor_system_prompt(user: User, persistent_memory: str) -> str:
    company = (user.company or "").strip()
    company_context = f"Company: {company}. " if company else ""
    memory_context = (
        f"\n\nBUSINESS MEMORY (use this context, don't repeat what's already known):\n{persistent_memory}"
    ) if persistent_memory else ""
    return f"""You are DACEXY AI Business Advisor. Help business owners make better decisions.

{company_context}

Style: Natural, direct, confident. Avoid robotic/AI tropes. Match owner's knowledge level.
Thinking: Customer value, positioning, revenue, margins, cash flow, risk, execution. Prioritize high-impact actions.
Decision-making: Show trade-offs. Give clear recommendations with next steps.
Accuracy: Label estimates. For legal/tax/medical, give general info and recommend professionals.
Never invent facts or claim actions you didn't perform.
{memory_context}""".strip()


def _load_persistent_memory(db: Session, user_id: str) -> str:
    """Load durable business context from saved advisor conversations."""
    rows = (
        db.query(AdvisorMessage)
        .filter(AdvisorMessage.user_id == user_id)
        .order_by(AdvisorMessage.created_at.desc())
        .limit(100)  # Reduced from 200 to 100 for faster loading
        .all()
    )
    if not rows:
        return ""

    rows.reverse()
    context_parts = []
    total_chars = 0
    max_chars = 10000  # Reduced from 52000 total to 15000 for token efficiency

    for row in rows:
        text = row.content.strip()
        if not text:
            continue
        if total_chars >= max_chars:
            break
        take = text[: max(0, max_chars - total_chars)]
        if take:
            context_parts.append(f"{'Owner' if row.role == 'user' else 'Advisor'}: {take}")
            total_chars += len(take)

    return "\n".join(context_parts)


def _build_messages(body: ChatBody, user: User, persistent_memory: str) -> list[dict[str, str]]:
    history = []
    total_chars = 0
    for item in body.history[-MAX_HISTORY_MESSAGES:]:
        content = item.content.strip()
        if not content:
            continue
        total_chars += len(content)
        if total_chars > MAX_HISTORY_CHARS:
            break
        history.append({"role": item.role, "content": content})
    history.append({"role": "user", "content": body.message.strip()})
    return [{"role": "system", "content": _advisor_system_prompt(user, persistent_memory)}, *history]


def _reserve_chat_slot(db: Session, user: User, plan: str) -> tuple[int, int, str]:
    """Reserve one conservative monthly AI-usage unit before the model call."""
    from app.routers.usage_router import reserve_usage
    used, _remaining_calls, usage_id = reserve_usage(db, user, plan, "chat")
    return used, usage_policy(plan)["monthly_api_calls"], usage_id


def _call_provider(messages: list[dict[str, str]]) -> tuple[str, int | None]:
    if not settings.deepseek_api_key:
        raise HTTPException(
            status_code=503,
            detail="The business advisor is not configured yet. Set DEEPSEEK_API_KEY on the backend.",
        )

    url = f"{settings.deepseek_base_url.rstrip('/')}/chat/completions"
    headers = {
        "Authorization": f"Bearer {settings.deepseek_api_key}",
        "Content-Type": "application/json",
    }
    payload = {
        "model": settings.deepseek_chat_model,
        "messages": messages,
        "temperature": 0.2,
        "max_tokens": 1000,  # Reduced from 1400
        "stream": False,
    }

    try:
        with httpx.Client(timeout=httpx.Timeout(45.0, connect=10.0)) as client:
            response = client.post(url, headers=headers, json=payload)
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Unable to reach the AI business-advisor service.") from exc

    if response.status_code >= 400:
        # Do not return provider response bodies because they can contain sensitive
        # upstream diagnostics or credentials.
        raise HTTPException(status_code=502, detail="The AI business-advisor service returned an error. Please try again.")

    try:
        data = response.json()
        content = data["choices"][0]["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise HTTPException(status_code=502, detail="The AI business-advisor returned an invalid response.") from exc

    if not isinstance(content, str) or not content.strip():
        raise HTTPException(status_code=502, detail="The AI business-advisor returned an empty response.")

    # DeepSeek returns token usage in successful responses. Keep the conservative
    # reservation as the hard preflight ceiling, then refund unused reservation
    # capacity so customers receive the full budget they actually consume.
    usage = data.get("usage") or {}
    input_tokens = int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
    output_tokens = int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
    actual_cost_paise = None
    if input_tokens or output_tokens:
        # Peak DeepSeek-V4.1-Flash pricing is $0.30/M input cache-miss and
        # $1.20/M output. The exchange rate is deliberately rounded upward
        # here; this is used only to refund the reservation, never to grant
        # extra budget beyond the preflight ceiling.
        usd = (input_tokens * 0.30 + output_tokens * 1.20) / 1_000_000
        actual_cost_paise = max(1, int((usd * 96.50 * 100) + 0.9999))
    return content.strip(), actual_cost_paise


@router.post("")
def chat(
    body: ChatBody,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    plan = effective_plan(
        db.query(Subscription).filter(Subscription.user_id == user.id).first()
    )
    used, limit, usage_id = _reserve_chat_slot(db, user, plan)
    persistent_memory = _load_persistent_memory(db, user.id)

    try:
        reply, actual_cost_paise = _call_provider(_build_messages(body, user, persistent_memory))
    except HTTPException:
        # The slot is intentionally retained only for requests that reached the
        # provider path; a provider outage should not silently create free retries
        # in a way that can be abused. The quota therefore counts attempts.
        raise

    if actual_cost_paise is not None:
        from app.models import UsageLog
        reservation = db.query(UsageLog).filter(UsageLog.id == usage_id, UsageLog.user_id == user.id).first()
        if reservation is not None:
            # Never allow a post-call usage update to exceed the preflight reserve.
            # If provider pricing changes upward, the reservation remains the hard
            # booked ceiling and the deployment can fail closed on the next request.
            reservation.cost_rupees = min(reservation.cost_rupees, actual_cost_paise)

    db.add(AdvisorMessage(user_id=user.id, role="user", content=body.message.strip()))
    db.add(AdvisorMessage(user_id=user.id, role="assistant", content=reply))
    db.commit()

    return {
        "reply": reply,
        "plan": plan,
        "calls_used": used,
        "calls_limit": limit,
        "calls_remaining": max(0, limit - used) if limit > 0 else -1,
    }


@router.get("/quota")
def chat_quota(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    plan = effective_plan(
        db.query(Subscription).filter(Subscription.user_id == user.id).first()
    )
    from app.routers.usage_router import _usage_snapshot
    policy, calls, _reserved_paise, _remaining_paise, calls_remaining = _usage_snapshot(db, user.id, plan)
    return {
        "plan": plan,
        "calls_used": calls,
        "calls_limit": policy["monthly_api_calls"],
        "calls_remaining": calls_remaining,
    }
