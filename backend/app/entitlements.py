"""Single source of truth for subscription plans and entitlements."""

PLAN_ALIASES = {"starter": "free", "pro": "business", "premium": "enterprise"}
VALID_PLANS = {"free", "business", "enterprise"}
PAID_PLANS = {"business", "enterprise"}

# Cost protection is expressed in paise (INR 100 paise = ₹1). Each request
# reserves a conservative estimated cost before execution. The current ₹1
# reservation is intentionally above the expected cost of the shipped advisor
# request envelope at current DeepSeek pricing, so the budget is a hard subsidy
# ceiling rather than an optimistic token-cost guess.
# The budgets are the maximum monthly DACEXY-side AI spend we are willing to
# subsidize per account: ₹20 free, ₹200 Business/Pro, ₹1,000 Enterprise.
PLAN_USAGE = {
    "free": {"monthly_budget_paise": 2_000, "estimated_cost_per_call_paise": 100},
    "business": {"monthly_budget_paise": 20_000, "estimated_cost_per_call_paise": 100},
    "enterprise": {"monthly_budget_paise": 100_000, "estimated_cost_per_call_paise": 100},
}

for _plan, _values in PLAN_USAGE.items():
    _values["monthly_api_calls"] = _values["monthly_budget_paise"] // _values["estimated_cost_per_call_paise"]


def canonical_plan(plan: str | None) -> str:
    value = (plan or "free").strip().lower()
    value = PLAN_ALIASES.get(value, value)
    return value if value in VALID_PLANS else "free"


def effective_plan(subscription) -> str:
    """Return the plan the account is actually entitled to right now.

    A canceled/paused/past-due paid subscription never retains paid limits.
    """
    if subscription is None or subscription.status != "active":
        return "free"
    return canonical_plan(subscription.plan)


def has_paid_entitlement(subscription) -> bool:
    return effective_plan(subscription) in PAID_PLANS


def usage_policy(plan: str | None) -> dict:
    """Return a defensive copy of the monthly cost-protection policy."""
    return dict(PLAN_USAGE.get(canonical_plan(plan), PLAN_USAGE["free"]))
