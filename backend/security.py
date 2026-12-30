"""Authentication, password hashing, JWT (RFC 7519 HS256), and rate limiting for Finance App."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import secrets
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from typing import Any, Deque, Dict, Optional

logger = logging.getLogger("finance_app.security")

JWT_ALGORITHM = "HS256"
JWT_ISSUER = "finance-app"
PBKDF2_ITERATIONS = 600_000
PBKDF2_SALT_BYTES = 16
PBKDF2_DKLEN = 32

_WEAK_SECRETS = {
    "",
    "dev-secret-change-me",
    "secret",
    "changeme",
    "change-me",
    "password",
    "test",
}

_EPHEMERAL_DEV_SECRET: Optional[str] = None


class TokenError(Exception):
    """Raised when a JWT fails structural, signature, or claim verification."""


def get_jwt_secret() -> str:
    """Return the JWT signing secret, failing fast in production if weak or unset."""
    global _EPHEMERAL_DEV_SECRET
    app_env = os.environ.get("APP_ENV", "development").strip().lower()
    configured = os.environ.get("JWT_SECRET", "").strip()

    if configured:
        if configured.lower() in _WEAK_SECRETS or len(configured) < 32:
            if app_env in {"production", "prod"}:
                raise RuntimeError(
                    "JWT_SECRET must be at least 32 random characters in production."
                )
            logger.warning(
                "JWT_SECRET is weak or shorter than 32 chars; acceptable only in non-production."
            )
        return configured

    if app_env in {"production", "prod"}:
        raise RuntimeError("JWT_SECRET environment variable must be set in production.")

    if _EPHEMERAL_DEV_SECRET is None:
        _EPHEMERAL_DEV_SECRET = secrets.token_urlsafe(48)
        logger.warning(
            "JWT_SECRET not set; generated an ephemeral per-process secret for %s mode.",
            app_env,
        )
    return _EPHEMERAL_DEV_SECRET


def get_token_expire_minutes() -> int:
    raw = os.environ.get("ACCESS_TOKEN_EXPIRE_MINUTES", "60")
    try:
        minutes = int(raw)
    except ValueError:
        return 60
    return max(5, min(minutes, 1440))


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(segment: str) -> bytes:
    if not segment or not isinstance(segment, str):
        raise TokenError("Empty token segment")
    padding = "=" * (-len(segment) % 4)
    try:
        return base64.urlsafe_b64decode((segment + padding).encode("ascii"))
    except Exception as exc:
        raise TokenError("Malformed base64url segment") from exc


def create_access_token(
    subject: str | int,
    expires_delta: Optional[timedelta] = None,
    secret: Optional[str] = None,
) -> str:
    """Mint a standards-compliant RFC 7519 HS256 JWT."""
    now = datetime.now(timezone.utc)
    ttl = expires_delta or timedelta(minutes=get_token_expire_minutes())
    expire = now + ttl

    header = {"alg": JWT_ALGORITHM, "typ": "JWT"}
    payload = {
        "sub": str(subject),
        "iss": JWT_ISSUER,
        "iat": int(now.timestamp()),
        "exp": int(expire.timestamp()),
        "jti": secrets.token_urlsafe(16),
    }

    header_b64 = _b64url_encode(
        json.dumps(header, separators=(",", ":"), sort_keys=True).encode("utf-8")
    )
    payload_b64 = _b64url_encode(
        json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    )
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")

    key = (secret or get_jwt_secret()).encode("utf-8")
    signature = hmac.new(key, signing_input, hashlib.sha256).digest()
    return f"{header_b64}.{payload_b64}.{_b64url_encode(signature)}"


def decode_access_token(token: str, secret: Optional[str] = None) -> Dict[str, Any]:
    """Strictly verify an HS256 JWT and return its validated payload."""
    if not token or not isinstance(token, str):
        raise TokenError("Missing token")

    parts = token.split(".")
    if len(parts) != 3:
        raise TokenError("Invalid JWT segment count")

    header_b64, payload_b64, sig_b64 = parts
    try:
        header = json.loads(_b64url_decode(header_b64).decode("utf-8"))
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except TokenError:
        raise
    except Exception as exc:
        raise TokenError("Invalid JWT JSON") from exc

    if not isinstance(header, dict) or not isinstance(payload, dict):
        raise TokenError("JWT header/payload must be JSON objects")

    # Strictly pin algorithm and token type to prevent alg:none or key-confusion attacks.
    if header.get("alg") != JWT_ALGORITHM or header.get("typ") != "JWT":
        raise TokenError("Unsupported JWT header")

    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    key = (secret or get_jwt_secret()).encode("utf-8")
    expected_sig = hmac.new(key, signing_input, hashlib.sha256).digest()
    actual_sig = _b64url_decode(sig_b64)

    if not hmac.compare_digest(actual_sig, expected_sig):
        raise TokenError("Invalid JWT signature")

    if payload.get("iss") != JWT_ISSUER:
        raise TokenError("Invalid JWT issuer")

    exp = payload.get("exp")
    if not isinstance(exp, (int, float)):
        raise TokenError("Missing or invalid exp claim")

    now_ts = int(time.time())
    if now_ts >= int(exp):
        raise TokenError("Token has expired")

    nbf = payload.get("nbf")
    if nbf is not None and (not isinstance(nbf, (int, float)) or now_ts < int(nbf)):
        raise TokenError("Token not yet valid")

    sub = payload.get("sub")
    if not isinstance(sub, str) or not sub.strip():
        raise TokenError("Missing sub claim")

    return payload


def validate_password_strength(password: str) -> None:
    """Enforce baseline password complexity."""
    if len(password) < 8:
        raise ValueError("Password must be at least 8 characters long.")
    if len(password) > 128:
        raise ValueError("Password must be at most 128 characters long.")
    if not any(ch.isalpha() for ch in password) or not any(ch.isdigit() for ch in password):
        raise ValueError("Password must contain at least one letter and one number.")


def hash_password(password: str) -> str:
    """Hash a password using OWASP-recommended PBKDF2-HMAC-SHA256 (600k iterations)."""
    salt = secrets.token_bytes(PBKDF2_SALT_BYTES)
    derived = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt, PBKDF2_ITERATIONS, dklen=PBKDF2_DKLEN
    )
    salt_b64 = _b64url_encode(salt)
    hash_b64 = _b64url_encode(derived)
    return f"$pbkdf2-sha256-v2${PBKDF2_ITERATIONS}${salt_b64}${hash_b64}"


def _ab64_decode_legacy(data: str) -> bytes:
    """Decode passlib's adapted base64 (`.` instead of `+`, no `=` padding)."""
    standard = data.replace(".", "+")
    padding = "=" * (-len(standard) % 4)
    return base64.b64decode((standard + padding).encode("ascii"))


def verify_password(plain: str, stored_hash: str) -> bool:
    """Verify a password in constant time (supports v2 format and legacy passlib pbkdf2-sha256)."""
    if not plain or not stored_hash:
        return False

    parts = stored_hash.split("$")
    # Format: $scheme$iterations$salt$digest -> ['', scheme, iterations, salt, digest]
    if len(parts) != 5:
        return False

    _, scheme, iter_str, salt_enc, digest_enc = parts
    try:
        iterations = int(iter_str)
        if iterations < 10_000 or iterations > 5_000_000:
            return False
        if scheme == "pbkdf2-sha256-v2":
            salt = _b64url_decode(salt_enc)
            expected = _b64url_decode(digest_enc)
        elif scheme == "pbkdf2-sha256":
            salt = _ab64_decode_legacy(salt_enc)
            expected = _ab64_decode_legacy(digest_enc)
        else:
            return False
    except Exception:
        return False

    derived = hashlib.pbkdf2_hmac(
        "sha256", plain.encode("utf-8"), salt, iterations, dklen=len(expected)
    )
    return hmac.compare_digest(derived, expected)


# Precomputed dummy hash to equalize timing when a login email does not exist.
DUMMY_PASSWORD_HASH = hash_password("DummyTimingEqualizer1234!")


class SlidingWindowRateLimiter:
    """Simple thread-safe sliding-window in-memory rate limiter for auth endpoints."""

    def __init__(self, max_requests: int = 20, window_seconds: int = 60) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: Dict[str, Deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def is_allowed(self, key: str) -> bool:
        if os.environ.get("RATE_LIMIT_ENABLED", "1").strip().lower() in {"0", "false", "no"}:
            return True
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            bucket = self._hits[key]
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()
            if len(bucket) >= self.max_requests:
                return False
            bucket.append(now)
            return True

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()
