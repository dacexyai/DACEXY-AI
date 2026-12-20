"""Usage tracking and monthly cost protection per plan."""

from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session
from sqlalchemy import func

from app.auth import get_current_user
from app.db import get_db
from app.models import User, UsageLog, Subscription
from app.entitlements import effective_plan, usage_policy

router = APIRouter(prefix="/api/v1/usage", tags=["usage"])


class UsageResponse(BaseModel):
    plan: str
    monthly_limit: int
    calls_used: int
    calls_remaining: int
    monthly_budget_rupees: float
    estimated_cost_per_call_rupees: float
    reserved_cost_rupees: float
    remaining_budget_rupees: float


def get_month_range():
    now = datetime.now(timezone.utc)
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    if now.month == 12:
        month_end = month_start.replace(year=now.year + 1, month=1)
    else:
        month_end = month_start.replace(month=now.month + 1)
    return month_start, month_end


def _usage_snapshot(db: Session, user_id: str, plan: str):
    policy = usage_policy(plan)
    month_start, month_end = get_month_range()
    calls = int(db.query(func.count(UsageLog.id)).filter(
        UsageLog.user_id == user_id,
        UsageLog.created_at >= month_start,
        UsageLog.created_at < month_end,
    ).scalar() or 0)
    reserved_paise = int(db.query(func.coalesce(func.sum(UsageLog.cost_rupees), 0)).filter(
        UsageLog.user_id == user_id,
        UsageLog.created_at >= month_start,
        UsageLog.created_at < month_end,
    ).scalar() or 0)
    remaining_paise = max(0, policy["monthly_budget_paise"] - reserved_paise)
    calls_remaining = remaining_paise // policy["estimated_cost_per_call_paise"]
    return policy, calls, reserved_paise, remaining_paise, calls_remaining


def reserve_usage(db: Session, user: User, plan: str, call_type: str = "skill_execution") -> tuple[int, int, str]:
    """Atomically reserve one conservative usage unit before a provider call."""
    locked_user = db.query(User).filter(User.id == user.id).with_for_update().first()
    if not locked_user:
        raise HTTPException(status_code=401, detail="User not found")

    policy, calls, _, remaining_paise, calls_remaining = _usage_snapshot(db, user.id, plan)
    cost_paise = policy["estimated_cost_per_call_paise"]
    if remaining_paise < cost_paise:
        raise HTTPException(
            status_code=429,
            detail={
                "code": "MONTHLY_USAGE_BUDGET_REACHED",
                "message": "Your monthly DACEXY AI usage budget has been reached. Upgrade your plan or wait for the next billing month.",
                "plan": plan,
                "calls_used": calls,
                "calls_limit": policy["monthly_api_calls"],
                "calls_remaining": 0,
                "remaining_budget_rupees": remaining_paise / 100,
            },
        )

    usage_log = UsageLog(user_id=user.id, api_call_type=call_type, cost_rupees=cost_paise)
    db.add(usage_log)
    db.commit()
    return calls + 1, calls_remaining, usage_log.id


@router.post("/log-call")
def log_api_call(
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    call_type: str = "skill_execution",
):
    subscription = db.query(Subscription).filter(Subscription.user_id == user.id).first()
    plan = effective_plan(subscription)
    used, remaining_calls, _usage_id = reserve_usage(db, user, plan, call_type)
    policy = usage_policy(plan)
    return {
        "status": "logged",
        "call_count": used,
        "calls_limit": policy["monthly_api_calls"],
        "calls_remaining": max(0, remaining_calls - 1),
    }


@router.get("/stats")
def get_usage_stats(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> UsageResponse:
    subscription = db.query(Subscription).filter(Subscription.user_id == user.id).first()
    plan = effective_plan(subscription)
    policy, calls, reserved_paise, remaining_paise, calls_remaining = _usage_snapshot(db, user.id, plan)
    return UsageResponse(
        plan=plan,
        monthly_limit=policy["monthly_api_calls"],
        calls_used=calls,
        calls_remaining=calls_remaining,
        monthly_budget_rupees=policy["monthly_budget_paise"] / 100,
        estimated_cost_per_call_rupees=policy["estimated_cost_per_call_paise"] / 100,
        reserved_cost_rupees=reserved_paise / 100,
        remaining_budget_rupees=remaining_paise / 100,
    )


@router.post("/check-limit")
def check_rate_limit(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    subscription = db.query(Subscription).filter(Subscription.user_id == user.id).first()
    plan = effective_plan(subscription)
    policy, calls, reserved_paise, remaining_paise, calls_remaining = _usage_snapshot(db, user.id, plan)
    return {
        "allowed": remaining_paise >= policy["estimated_cost_per_call_paise"],
        "plan": plan,
        "calls_used": calls,
        "calls_limit": policy["monthly_api_calls"],
        "calls_remaining": calls_remaining,
        "monthly_budget_rupees": policy["monthly_budget_paise"] / 100,
        "reserved_cost_rupees": reserved_paise / 100,
        "remaining_budget_rupees": remaining_paise / 100,
    }
