from datetime import datetime, timedelta, timezone
import secrets

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from jose import jwt, JWTError
from passlib.context import CryptContext
from sqlalchemy.orm import Session

from app.config import settings
from app.db import get_db
from app.models import User, RefreshSession

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
bearer_scheme = HTTPBearer()


def hash_password(password: str) -> str:
    return pwd_context.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    return pwd_context.verify(password, password_hash)


def create_access_token(user_id: str) -> str:
    expire = datetime.now(timezone.utc) + timedelta(minutes=settings.jwt_expire_minutes)
    payload = {"sub": user_id, "exp": expire, "type": "access"}
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def create_agent_token(user_id: str) -> str:
    """Longer-lived token for the hosted-AI agent relay only.

    Scoped to type="agent" so it cannot be used on account/billing endpoints,
    and expires much sooner than a refresh token while still surviving a
    realistic agent work session without per-request re-auth."""
    expire = datetime.now(timezone.utc) + timedelta(days=settings.agent_token_expire_days)
    payload = {"sub": user_id, "exp": expire, "type": "agent"}
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def create_refresh_token(user_id: str, db: Session | None = None) -> str:
    now = datetime.now(timezone.utc)
    expire = now + timedelta(days=settings.refresh_token_expire_days)
    jti = secrets.token_hex(16)
    payload = {"sub": user_id, "exp": expire, "type": "refresh", "jti": jti}
    if db is not None:
        db.add(RefreshSession(user_id=user_id, jti=jti, expires_at=expire))
        db.flush()
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def decode_token(token: str) -> dict:
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
        return payload
    except JWTError:
        raise HTTPException(status_code=401, detail="Invalid or expired token")


def verify_token_type(payload: dict, expected_type: str) -> None:
    token_type = payload.get("type")
    if token_type != expected_type:
        raise HTTPException(status_code=401, detail=f"Invalid token type. Expected {expected_type}")


def get_current_user(
    creds: HTTPAuthorizationCredentials = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    payload = decode_token(creds.credentials)
    verify_token_type(payload, "access")
    user_id = payload["sub"]
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=401, detail="User not found")
    return user


def get_agent_user(
    creds: HTTPAuthorizationCredentials = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    """Auth for the hosted-AI relay. Accepts short-lived access tokens (desktop
    live sessions) and dedicated agent tokens minted by /api/v1/agent/token."""
    payload = decode_token(creds.credentials)
    token_type = payload.get("type")
    if token_type not in ("access", "agent"):
        raise HTTPException(status_code=401, detail="Invalid token type")
    user_id = payload["sub"]
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=401, detail="User not found")
    return user
