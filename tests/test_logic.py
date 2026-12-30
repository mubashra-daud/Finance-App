"""Business logic, accounting precision, burn forecast, CSV export, and worker tests."""

from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal
from types import SimpleNamespace

from backend.main import predict_monthly_burn
from tests.conftest import register_and_get_headers
from worker.worker import process_transaction


def test_decimal_precision_and_dashboard_totals(client):
    headers = register_and_get_headers(client, "decimal@example.com")
    today = date.today().isoformat()

    # Classic float trap: 0.10 + 0.20 == 0.30000000000000004 in binary float.
    for amt in ["0.10", "0.20"]:
        r = client.post(
            "/api/transactions",
            headers=headers,
            json={"date": today, "description": "Coffee snack", "amount": amt, "txn_type": "expense"},
        )
        assert r.status_code == 201

    inc = client.post(
        "/api/transactions",
        headers=headers,
        json={"date": today, "description": "Salary payout", "amount": "1.00", "txn_type": "income"},
    )
    assert inc.status_code == 201

    dash = client.get("/api/dashboard", headers=headers).json()
    assert dash["total_income"] == 1.0
    assert dash["total_expense"] == 0.3
    assert dash["balance"] == 0.7


def test_burn_prediction_edge_cases():
    today = date(2026, 4, 24)

    # 1. Empty -> 0
    assert predict_monthly_burn([], today=today) == 0.0

    # 2. Single day-1 rent entry does NOT explode 30x to $36,000
    day1_rent = [
        SimpleNamespace(date=today.isoformat(), amount=Decimal("1200.00"), txn_type="expense")
    ]
    assert predict_monthly_burn(day1_rent, today=today) == 1200.0

    # 3. Multi-week history (>=7 days) prorates smoothly over observed calendar span
    txs_15d = [
        SimpleNamespace(
            date=(today - timedelta(days=14)).isoformat(),
            amount=Decimal("1000.00"),
            txn_type="expense",
        ),
        SimpleNamespace(
            date=today.isoformat(),
            amount=Decimal("500.00"),
            txn_type="expense",
        ),
    ]
    # span = 15 days -> 1500 / 15 * 30 = 3000.0
    assert predict_monthly_burn(txs_15d, today=today) == 3000.0

    # 4. Future dates, >30-day-old expenses, and income are excluded
    mixed = [
        SimpleNamespace(
            date=(today + timedelta(days=5)).isoformat(),
            amount=Decimal("9999.00"),
            txn_type="expense",
        ),
        SimpleNamespace(
            date=(today - timedelta(days=45)).isoformat(),
            amount=Decimal("8888.00"),
            txn_type="expense",
        ),
        SimpleNamespace(
            date=today.isoformat(),
            amount=Decimal("5000.00"),
            txn_type="income",
        ),
        SimpleNamespace(
            date=today.isoformat(),
            amount=Decimal("100.00"),
            txn_type="expense",
        ),
    ]
    assert predict_monthly_burn(mixed, today=today) == 100.0


def test_input_validation_rejects_bad_payloads(client):
    headers = register_and_get_headers(client, "validate@example.com")

    # Negative amount
    assert (
        client.post(
            "/api/transactions",
            headers=headers,
            json={"date": "2026-04-20", "description": "Bad", "amount": -10},
        ).status_code
        == 422
    )
    # Zero amount
    assert (
        client.post(
            "/api/transactions",
            headers=headers,
            json={"date": "2026-04-20", "description": "Zero", "amount": 0},
        ).status_code
        == 422
    )
    # Invalid txn_type
    assert (
        client.post(
            "/api/transactions",
            headers=headers,
            json={"date": "2026-04-20", "description": "Bad type", "amount": 10, "txn_type": "hack"},
        ).status_code
        == 422
    )
    # Invalid date
    assert (
        client.post(
            "/api/transactions",
            headers=headers,
            json={"date": "not-a-date", "description": "Bad date", "amount": 10},
        ).status_code
        == 422
    )
    # Out-of-bounds limit
    assert client.get("/api/transactions", headers=headers, params={"limit": 99999}).status_code == 422
    assert client.get("/api/transactions", headers=headers, params={"limit": -5}).status_code == 422


def test_category_rules_precedence_and_duplicate_conflict(client):
    headers = register_and_get_headers(client, "rules@example.com")

    r1 = client.post(
        "/api/category-rules",
        headers=headers,
        json={"keyword": "coffee", "category": "Caffeine"},
    )
    assert r1.status_code == 201

    # Duplicate keyword returns clean 409 Conflict instead of 500
    dup = client.post(
        "/api/category-rules",
        headers=headers,
        json={"keyword": "COFFEE", "category": "Drinks"},
    )
    assert dup.status_code == 409

    # User rule overrides built-in keyword ("coffee" -> "Food")
    tx = client.post(
        "/api/transactions",
        headers=headers,
        json={"date": "2026-04-20", "description": "Morning Coffee", "amount": 6.50},
    )
    assert tx.status_code == 201
    assert tx.json()["category"] == "Caffeine"


def test_budgets_and_transaction_crud(client):
    headers = register_and_get_headers(client, "budget@example.com")
    today = date.today().isoformat()

    b = client.post(
        "/api/budgets", headers=headers, json={"category": "Food", "monthly_limit": 200.00}
    )
    assert b.status_code == 201
    budget_id = b.json()["id"]

    tx = client.post(
        "/api/transactions",
        headers=headers,
        json={"date": today, "description": "Grocery store", "amount": 50.00},
    )
    assert tx.status_code == 201
    tx_id = tx.json()["id"]

    dash = client.get("/api/dashboard", headers=headers).json()
    assert len(dash["budgets"]) == 1
    assert dash["budgets"][0]["spent_30d"] == 50.0
    assert dash["budgets"][0]["percent_used"] == 25.0

    # Update transaction
    upd = client.put(
        f"/api/transactions/{tx_id}",
        headers=headers,
        json={"date": today, "description": "Grocery store", "amount": 100.00, "txn_type": "expense"},
    )
    assert upd.status_code == 200
    assert upd.json()["amount"] == 100.0

    # Delete transaction and budget
    assert client.delete(f"/api/transactions/{tx_id}", headers=headers).status_code == 204
    assert client.delete(f"/api/budgets/{budget_id}", headers=headers).status_code == 204


def test_csv_export_neutralizes_formula_injection(client):
    headers = register_and_get_headers(client, "csv@example.com")
    client.post(
        "/api/transactions",
        headers=headers,
        json={
            "date": "2026-04-20",
            "description": "=CMD|' /C calc'!A0",
            "merchant": "+1+1",
            "amount": 12.34,
            "txn_type": "expense",
            "category": "@Food",
        },
    )
    res = client.get("/api/transactions/export", headers=headers)
    assert res.status_code == 200
    assert "text/csv" in res.headers["content-type"]
    # Spreadsheet formula prefixes must be neutralized with leading single quote.
    assert "'=CMD" in res.text
    assert "'+1+1" in res.text
    assert "'@Food" in res.text


def test_worker_process_transaction_does_not_mutate_input():
    original = {"description": "Uber airport ride", "amount": 45.0}
    processed = process_transaction(original)
    assert processed["category"] == "Transport"
    assert "category" not in original


def test_savings_goals_and_contributions(client):
    headers = register_and_get_headers(client, "goals@example.com")

    g = client.post(
        "/api/goals",
        headers=headers,
        json={
            "name": "Emergency Fund",
            "target_amount": 1000.00,
            "current_amount": 250.00,
            "target_date": "2027-06-01",
        },
    )
    assert g.status_code == 201
    body = g.json()
    assert body["percent_complete"] == 25.0
    goal_id = body["id"]

    contrib = client.post(
        f"/api/goals/{goal_id}/contribute", headers=headers, json={"amount": 250.00}
    )
    assert contrib.status_code == 200
    assert contrib.json()["current_amount"] == 500.0
    assert contrib.json()["percent_complete"] == 50.0

    assert client.delete(f"/api/goals/{goal_id}", headers=headers).status_code == 204
    assert client.get("/api/goals", headers=headers).json() == []


def test_csv_bulk_import_and_retroactive_rule_apply(client):
    headers = register_and_get_headers(client, "import@example.com")
    csv_payload = "\n".join(
        [
            "date,description,merchant,type,category,amount",
            "2026-12-20,Monthly Salary,Acme,income,,4000.00",
            "2026-12-21,Blue Bottle Coffee,Blue Bottle,expense,,-6.50",
            "2026-12-22,Boba Tea Shop,Boba,expense,,8.00",
            "bad-date,Broken Row,,,expense,10.00",
        ]
    )
    res = client.post(
        "/api/transactions/import", headers=headers, json={"csv_text": csv_payload}
    )
    assert res.status_code == 201
    data = res.json()
    assert data["imported"] == 3
    assert data["skipped"] == 1
    assert len(data["errors"]) == 1

    # Add custom rule for "boba" and apply retroactively to Uncategorized rows
    assert (
        client.post(
            "/api/category-rules",
            headers=headers,
            json={"keyword": "boba", "category": "Treats"},
        ).status_code
        == 201
    )
    applied = client.post(
        "/api/category-rules/apply", headers=headers, json={"only_uncategorized": True}
    )
    assert applied.status_code == 200
    assert applied.json()["updated"] == 1

    txs = client.get("/api/transactions", headers=headers).json()
    boba_tx = next(t for t in txs if "Boba" in t["description"])
    assert boba_tx["category"] == "Treats"


def test_dashboard_period_filter_savings_rate_and_runway(client):
    headers = register_and_get_headers(client, "insights@example.com")
    today = date.today()

    # Recent income + expense (within 7d) and an older expense (60d ago)
    client.post(
        "/api/transactions",
        headers=headers,
        json={"date": today.isoformat(), "description": "Salary", "amount": 2000.00, "txn_type": "income"},
    )
    client.post(
        "/api/transactions",
        headers=headers,
        json={"date": today.isoformat(), "description": "Grocery", "amount": 500.00, "txn_type": "expense"},
    )
    client.post(
        "/api/transactions",
        headers=headers,
        json={
            "date": (today - timedelta(days=60)).isoformat(),
            "description": "Old Flight",
            "amount": 1000.00,
            "txn_type": "expense",
        },
    )

    dash_7d = client.get("/api/dashboard", headers=headers, params={"period": "7d"}).json()
    assert dash_7d["total_income"] == 2000.0
    assert dash_7d["total_expense"] == 500.0
    assert dash_7d["balance"] == 1500.0
    assert dash_7d["savings_rate"] == 75.0
    assert dash_7d["runway_months"] == 3.0
    assert len(dash_7d["monthly_comparison"]) >= 1

    dash_all = client.get("/api/dashboard", headers=headers, params={"period": "all"}).json()
    assert dash_all["total_expense"] == 1500.0
    assert dash_all["balance"] == 500.0


def test_demo_seed_populates_isolated_account(client):
    alice = register_and_get_headers(client, "demoalice@example.com")
    bob = register_and_get_headers(client, "demobob@example.com")

    seeded = client.post("/api/demo/seed", headers=alice)
    assert seeded.status_code == 201
    body = seeded.json()
    assert body["transactions_added"] >= 10
    assert body["budgets_added"] == 3
    assert body["goals_added"] == 2

    alice_dash = client.get("/api/dashboard", headers=alice).json()
    assert len(alice_dash["recent"]) >= 10
    assert len(alice_dash["monthly_comparison"]) >= 2
    assert len(alice_dash["budgets"]) == 3
    assert len(alice_dash["goals"]) == 2

    # Bob's account remains completely untouched (strict tenant isolation).
    bob_dash = client.get("/api/dashboard", headers=bob).json()
    assert bob_dash["recent"] == []
    assert bob_dash["budgets"] == []
    assert bob_dash["goals"] == []


