"""Hostile security, authentication, JWT, CORS, and tenant-isolation tests."""

from __future__ import annotations

import base64
import json
import os
from datetime import timedelta

import pytest

from backend import main as main_module
from backend.security import (
    TokenError,
    create_access_token,
    decode_access_token,
    get_jwt_secret,
    hash_password,
    verify_password,
)
from tests.conftest import register_and_get_headers


def test_unauthenticated_api_routes_are_blocked(client):
    assert client.get("/api/dashboard").status_code == 401
    assert client.get("/api/transactions").status_code == 401
    assert client.get("/api/transactions/export").status_code == 401
    assert client.get("/api/prediction").status_code == 401
    assert client.get("/api/category-rules").status_code == 401
    assert client.get("/api/budgets").status_code == 401
    assert client.get("/api/goals").status_code == 401
    assert (
        client.post(
            "/api/transactions/import",
            json={"csv_text": "date,description,amount\n2026-04-20,Coffee,5.00"},
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/transactions",
            json={"date": "2026-04-20", "description": "Coffee", "amount": 5.0},
        ).status_code
        == 401
    )


def test_query_param_authorization_cannot_bypass_header_auth(client):
    headers = register_and_get_headers(client, "headercheck@example.com")
    raw_token = headers["Authorization"]
    # Passing token via query string must never authenticate.
    res = client.get("/api/dashboard", params={"authorization": raw_token})
    assert res.status_code == 401


def test_strict_cross_tenant_isolation_across_all_endpoints(client):
    alice = register_and_get_headers(client, "alice@example.com")
    bob = register_and_get_headers(client, "bob@example.com")

    # Alice creates transaction, rule, and budget.
    tx_res = client.post(
        "/api/transactions",
        headers=alice,
        json={
            "date": "2026-04-20",
            "description": "Alice Secret Rent",
            "amount": 2500.00,
            "txn_type": "expense",
            "category": "Housing",
        },
    )
    assert tx_res.status_code == 201
    alice_tx_id = tx_res.json()["id"]

    rule_res = client.post(
        "/api/category-rules",
        headers=alice,
        json={"keyword": "aliceonly", "category": "Private"},
    )
    assert rule_res.status_code == 201
    alice_rule_id = rule_res.json()["id"]

    budget_res = client.post(
        "/api/budgets",
        headers=alice,
        json={"category": "Housing", "monthly_limit": 3000.00},
    )
    assert budget_res.status_code == 201
    alice_budget_id = budget_res.json()["id"]

    goal_res = client.post(
        "/api/goals",
        headers=alice,
        json={"name": "Emergency Fund", "target_amount": 10000.00, "current_amount": 2500.00},
    )
    assert goal_res.status_code == 201
    alice_goal_id = goal_res.json()["id"]

    # Bob's dashboard MUST show zero totals, zero categories, zero transactions, zero budgets, zero goals.
    bob_dash = client.get("/api/dashboard", headers=bob)
    assert bob_dash.status_code == 200
    body = bob_dash.json()
    assert body["balance"] == 0.0
    assert body["total_expense"] == 0.0
    assert body["categories"] == []
    assert body["recent"] == []
    assert body["budgets"] == []
    assert body["goals"] == []

    # Bob cannot read, update, contribute to, or delete Alice's resources.
    assert client.get("/api/transactions", headers=bob).json() == []
    assert client.get("/api/category-rules", headers=bob).json() == []
    assert client.get("/api/budgets", headers=bob).json() == []
    assert client.get("/api/goals", headers=bob).json() == []
    assert client.delete(f"/api/transactions/{alice_tx_id}", headers=bob).status_code == 404
    assert (
        client.put(
            f"/api/transactions/{alice_tx_id}",
            headers=bob,
            json={"date": "2026-04-20", "description": "Hijack", "amount": 1.0},
        ).status_code
        == 404
    )
    assert client.delete(f"/api/category-rules/{alice_rule_id}", headers=bob).status_code == 404
    assert client.delete(f"/api/budgets/{alice_budget_id}", headers=bob).status_code == 404
    assert (
        client.post(f"/api/goals/{alice_goal_id}/contribute", headers=bob, json={"amount": 10.0}).status_code
        == 404
    )
    assert client.delete(f"/api/goals/{alice_goal_id}", headers=bob).status_code == 404

    # Bob's CSV export must NOT contain Alice's data.
    csv_res = client.get("/api/transactions/export", headers=bob)
    assert csv_res.status_code == 200
    assert "Alice Secret Rent" not in csv_res.text


def test_password_strength_and_email_normalization(client):
    # Too short
    assert (
        client.post(
            "/auth/register", json={"email": "weak@example.com", "password": "abc1"}
        ).status_code
        == 422
    )
    # Missing digits
    assert (
        client.post(
            "/auth/register", json={"email": "nodigit@example.com", "password": "OnlyLetters"}
        ).status_code
        == 422
    )
    # Case-insensitive email uniqueness
    res1 = client.post(
        "/auth/register", json={"email": "User@Example.COM", "password": "ValidPass123"}
    )
    assert res1.status_code == 201
    res2 = client.post(
        "/auth/register", json={"email": "user@example.com", "password": "ValidPass123"}
    )
    assert res2.status_code == 409

    # Login works with mixed casing
    login_res = client.post(
        "/auth/login", data={"username": "USER@example.com", "password": "ValidPass123"}
    )
    assert login_res.status_code == 200


def test_jwt_tamper_and_algorithm_confusion_defense(client):
    secret = os.environ["JWT_SECRET"]
    valid = create_access_token(1, secret=secret)
    decoded = decode_access_token(valid, secret=secret)
    assert decoded["sub"] == "1"

    # 1. alg:none attack
    header_none = (
        base64.urlsafe_b64encode(json.dumps({"alg": "none", "typ": "JWT"}).encode())
        .rstrip(b"=")
        .decode()
    )
    payload_b64 = valid.split(".")[1]
    forged_none = f"{header_none}.{payload_b64}."
    with pytest.raises(TokenError):
        decode_access_token(forged_none, secret=secret)

    # 2. Tampered payload
    h, p, s = valid.split(".")
    tampered_payload = (
        base64.urlsafe_b64encode(
            json.dumps({"sub": "999", "iss": "finance-app", "exp": 9999999999}).encode()
        )
        .rstrip(b"=")
        .decode()
    )
    with pytest.raises(TokenError):
        decode_access_token(f"{h}.{tampered_payload}.{s}", secret=secret)

    # 3. Expired token
    expired = create_access_token(1, expires_delta=timedelta(seconds=-10), secret=secret)
    with pytest.raises(TokenError):
        decode_access_token(expired, secret=secret)

    # 4. Non-integer sub returns clean 401 (never 500)
    non_int_sub_token = create_access_token("not-a-number", secret=secret)
    res = client.get("/auth/me", headers={"Authorization": f"Bearer {non_int_sub_token}"})
    assert res.status_code == 401


def test_production_rejects_missing_or_weak_jwt_secret(monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("JWT_SECRET", "dev-secret-change-me")
    with pytest.raises(RuntimeError):
        get_jwt_secret()

    monkeypatch.delenv("JWT_SECRET", raising=False)
    with pytest.raises(RuntimeError):
        get_jwt_secret()


def test_password_hashing_and_verification():
    hashed = hash_password("MySecurePass42")
    assert hashed.startswith("$pbkdf2-sha256-v2$600000$")
    assert verify_password("MySecurePass42", hashed) is True
    assert verify_password("WrongPass42", hashed) is False
    assert verify_password("", hashed) is False


def test_security_headers_and_cors_policy(client):
    res = client.get("/health", headers={"Origin": "https://evil.example"})
    assert res.status_code == 200
    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["x-frame-options"] == "DENY"
    assert res.headers["referrer-policy"] == "strict-origin-when-cross-origin"
    # Untrusted origin must NOT receive Access-Control-Allow-Origin.
    assert "access-control-allow-origin" not in res.headers

    trusted = client.get("/health", headers={"Origin": "http://localhost:3000"})
    assert trusted.headers.get("access-control-allow-origin") == "http://localhost:3000"


def test_change_password_enforces_current_password_and_strength(client):
    headers = register_and_get_headers(client, "pwchange@example.com", password="OldPassword1")

    # Wrong current password rejected
    assert (
        client.post(
            "/auth/change-password",
            headers=headers,
            json={"current_password": "WrongPassword1", "new_password": "NewPassword2"},
        ).status_code
        == 400
    )

    # Weak new password rejected
    assert (
        client.post(
            "/auth/change-password",
            headers=headers,
            json={"current_password": "OldPassword1", "new_password": "weak"},
        ).status_code
        == 422
    )

    # Valid change succeeds
    ok = client.post(
        "/auth/change-password",
        headers=headers,
        json={"current_password": "OldPassword1", "new_password": "NewPassword2"},
    )
    assert ok.status_code == 200

    # Old password fails, new password works
    assert (
        client.post(
            "/auth/login", data={"username": "pwchange@example.com", "password": "OldPassword1"}
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/auth/login", data={"username": "pwchange@example.com", "password": "NewPassword2"}
        ).status_code
        == 200
    )


def test_auth_rate_limiting(client, monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_ENABLED", "1")
    main_module.auth_rate_limiter.reset()
    original_max = main_module.auth_rate_limiter.max_requests
    main_module.auth_rate_limiter.max_requests = 3
    try:
        for _ in range(3):
            res = client.post(
                "/auth/login", data={"username": "nobody@example.com", "password": "BadPassword1"}
            )
            assert res.status_code == 401
        blocked = client.post(
            "/auth/login", data={"username": "nobody@example.com", "password": "BadPassword1"}
        )
        assert blocked.status_code == 429
    finally:
        main_module.auth_rate_limiter.max_requests = original_max
        main_module.auth_rate_limiter.reset()
