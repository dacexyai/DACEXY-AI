"""Usage tracking and rate limiting tests."""

from fastapi.testclient import TestClient
from app.main import app
from app.entitlements import usage_policy

client = TestClient(app)


def get_token():
    """Helper to get auth token."""
    res = client.post("/api/v1/auth/signup", json={
        "first": "T", "last": "U", "email": f"t_{id(object())}@x.com", "company": "C", "password": "TestPassword123!"
    })
    return res.json()["access_token"]


def test_log_api_call():
    """Test logging an API call."""
    token = get_token()
    res = client.post(
        "/api/v1/usage/log-call",
        headers={"Authorization": f"Bearer {token}"},
        params={"call_type": "skill_execution"}
    )
    assert res.status_code == 200
    assert res.json()["status"] == "logged"


def test_get_usage_stats():
    """Test getting usage statistics."""
    token = get_token()
    res = client.get(
        "/api/v1/usage/stats",
        headers={"Authorization": f"Bearer {token}"}
    )
    assert res.status_code == 200
    data = res.json()
    assert "plan" in data
    assert "calls_used" in data
    assert "monthly_limit" in data


def test_check_rate_limit():
    """Test rate limit check."""
    token = get_token()
    res = client.post(
        "/api/v1/usage/check-limit",
        headers={"Authorization": f"Bearer {token}"}
    )
    assert res.status_code == 200
    data = res.json()
    assert "allowed" in data
    assert "plan" in data


def test_plan_usage_budgets():
    assert usage_policy("free")["monthly_budget_paise"] == 2000
    assert usage_policy("free")["monthly_api_calls"] == 20
    assert usage_policy("business")["monthly_budget_paise"] == 20000
    assert usage_policy("business")["monthly_api_calls"] == 200
    assert usage_policy("enterprise")["monthly_budget_paise"] == 100000
    assert usage_policy("enterprise")["monthly_api_calls"] == 1000


def test_free_plan_budget_protection():
    """Free usage is capped at the ₹20 monthly subsidy budget."""
    token = get_token()
    
    # Check initial stats
    res = client.get(
        "/api/v1/usage/stats",
        headers={"Authorization": f"Bearer {token}"}
    )
    data = res.json()
    assert data["plan"] == "free"
    assert data["monthly_limit"] == 20
    assert data["monthly_budget_rupees"] == 20.0
    assert data["remaining_budget_rupees"] == 20.0


def test_usage_stats_overage_cost():
    """Test overage cost calculation."""
    token = get_token()
    
    res = client.get(
        "/api/v1/usage/stats",
        headers={"Authorization": f"Bearer {token}"}
    )
    
    data = res.json()
    assert "remaining_budget_rupees" in data
    assert data["remaining_budget_rupees"] <= 20.0
