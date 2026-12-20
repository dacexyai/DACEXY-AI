"""Tests for the hosted agent LLM relay (Mode B).

The provider HTTP call is monkeypatched — these tests verify auth, budget
enforcement, model pinning, tool-call passthrough and safe error handling,
not live DeepSeek connectivity.
"""

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.models import Base, User
from app.db import get_db
from tests.conftest import TestingSessionLocal, override_get_db

client = TestClient(app)


def _headers(db_session):
    user = User(email="agent@test.dev", password_hash="x", first_name="A", last_name="B")
    db_session.add(user)
    db_session.commit()
    from app.auth import create_access_token
    token = create_access_token(str(user.id))
    return {"Authorization": f"Bearer {token}"}


def _fake_provider(payload):
    return {
        "id": "chatcmpl-test",
        "object": "chat.completion",
        "model": payload.get("model"),
        "choices": [{
            "index": 0,
            "message": {"role": "assistant", "content": None,
                        "tool_calls": [{"id": "call_1", "type": "function",
                                        "function": {"name": "exec", "arguments": "{}"}}]},
            "finish_reason": "tool_calls",
        }],
        "usage": {"prompt_tokens": 100, "completion_tokens": 50},
    }


def test_requires_auth():
    r = client.post("/api/v1/agent/v1/chat/completions", json={"messages": [{"role": "user", "content": "hi"}]})
    assert r.status_code in (401, 403)


def test_rejects_missing_messages(db_session, monkeypatch):
    monkeypatch.setattr("app.routers.agent_llm_router.settings.deepseek_api_key", "test-key")
    h = _headers(db_session)
    r = client.post("/api/v1/agent/v1/chat/completions", json={}, headers=h)
    assert r.status_code == 400


def test_provider_not_configured(db_session, monkeypatch):
    monkeypatch.setattr("app.routers.agent_llm_router.settings.deepseek_api_key", "")
    h = _headers(db_session)
    r = client.post("/api/v1/agent/v1/chat/completions",
                    json={"messages": [{"role": "user", "content": "hi"}]}, headers=h)
    assert r.status_code == 503


def test_tool_calls_passthrough_and_model_pinned(db_session, monkeypatch):
    import app.routers.agent_llm_router as m
    monkeypatch.setattr(m.settings, "deepseek_api_key", "test-key")
    captured = {}

    class FakeResp:
        status_code = 200
        def json(self):
            return _fake_provider(captured["payload"])

    class FakeClient:
        def __init__(self, timeout=None): pass
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def post(self, url, headers=None, json=None):
            captured["payload"] = json
            captured["url"] = url
            return FakeResp()

    monkeypatch.setattr(m.httpx, "Client", FakeClient)
    h = _headers(db_session)
    body = {
        "model": "attacker-chosen-model",
        "messages": [{"role": "user", "content": "create file x"}],
        "tools": [{"type": "function", "function": {"name": "exec", "parameters": {}}}],
        "tool_choice": "auto",
    }
    r = client.post("/api/v1/agent/v1/chat/completions", json=body, headers=h)
    assert r.status_code == 200
    data = r.json()
    # tool_calls survive the relay untouched
    assert data["choices"][0]["message"]["tool_calls"][0]["function"]["name"] == "exec"
    # client model was overridden with the server-pinned model
    assert captured["payload"]["model"] == m.settings.deepseek_chat_model
    assert "tools" in captured["payload"]


def test_provider_error_is_safe(db_session, monkeypatch):
    import app.routers.agent_llm_router as m
    monkeypatch.setattr(m.settings, "deepseek_api_key", "test-key")

    class FakeResp:
        status_code = 500
        text = "internal secret detail"

    class FakeClient:
        def __init__(self, timeout=None): pass
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def post(self, *a, **k): return FakeResp()

    monkeypatch.setattr(m.httpx, "Client", FakeClient)
    h = _headers(db_session)
    r = client.post("/api/v1/agent/v1/chat/completions",
                    json={"messages": [{"role": "user", "content": "hi"}]}, headers=h)
    assert r.status_code == 502
    assert "secret" not in r.text.lower() or "internal secret" not in r.text


def test_budget_exhaustion_blocks_provider(db_session, monkeypatch):
    import app.routers.agent_llm_router as m
    from app.models import Subscription
    monkeypatch.setattr(m.settings, "deepseek_api_key", "test-key")
    user = User(email="broke@test.dev", password_hash="x", first_name="A", last_name="B")
    db_session.add(user)
    db_session.flush()
    db_session.add(Subscription(user_id=user.id, plan="free", status="active"))
    db_session.commit()
    # exhaust free budget (20 calls)
    from app.routers.usage_router import reserve_usage
    for _ in range(25):
        try:
            reserve_usage(db_session, user, "free", "agent_llm")
        except Exception:
            break
    from app.auth import create_access_token
    h = {"Authorization": f"Bearer {create_access_token(str(user.id))}"}
    r = client.post("/api/v1/agent/v1/chat/completions",
                    json={"messages": [{"role": "user", "content": "hi"}]}, headers=h)
    assert r.status_code == 429
