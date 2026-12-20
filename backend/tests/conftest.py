"""Pytest configuration and fixtures."""

import os

# Deterministic, non-production settings for the test suite. These must be set
# before any app module is imported because Settings is instantiated at import.
os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("DATABASE_URL", "sqlite:///:memory:")
os.environ.setdefault("JWT_SECRET", "pytest-only-jwt-secret-0123456789abcdef0123456789")
os.environ.setdefault("RAZORPAY_KEY_ID", "rzp_test_pytest_key_id")
os.environ.setdefault("RAZORPAY_KEY_SECRET", "pytest-razorpay-key-secret")
os.environ.setdefault("RAZORPAY_WEBHOOK_SECRET", "pytest-razorpay-webhook-secret")

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db import get_db, Base
from app.main import app

# Use in-memory SQLite for testing
SQLALCHEMY_DATABASE_URL = "sqlite:///:memory:"

engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)

TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def override_get_db():
    """Override get_db dependency for testing."""
    try:
        db = TestingSessionLocal()
        yield db
    finally:
        db.close()


@pytest.fixture(scope="function")
def db_session():
    """Create a test database session."""
    # Create tables
    Base.metadata.create_all(bind=engine)
    
    db = TestingSessionLocal()
    yield db
    
    # Cleanup
    db.close()
    Base.metadata.drop_all(bind=engine)


@pytest.fixture(scope="function", autouse=True)
def setup_test_app(db_session):
    """Setup test app with test database."""
    app.dependency_overrides[get_db] = override_get_db
    # Reset process-global security state so rate limits and brute-force
    # counters from one test cannot leak into the next.
    try:
        from app.middleware import rate_limiter
        rate_limiter.requests.clear()
    except Exception:
        pass
    try:
        from app.routers import auth_router
        auth_router.login_attempts.clear()
    except Exception:
        pass
    yield
    app.dependency_overrides.clear()
