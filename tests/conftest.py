import asyncio
import os
import sys
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault(
    "JWT_SECRET", "pytest-finance-app-secret-key-minimum-32-chars-987654321"
)
os.environ["RATE_LIMIT_ENABLED"] = "0"

from backend import db as db_module  # noqa: E402
from backend import main as main_module  # noqa: E402
from backend import models  # noqa: E402


class _CompatASGITestClient:
    """Fallback sync client for older Starlette (<0.37) paired with httpx>=0.28."""

    def __init__(self, app):
        self._app = app

    def request(self, method: str, url: str, **kwargs):
        async def _send():
            transport = httpx.ASGITransport(app=self._app)
            async with httpx.AsyncClient(
                transport=transport, base_url="http://testserver"
            ) as async_client:
                return await async_client.request(method, url, **kwargs)

        return asyncio.run(_send())

    def get(self, url: str, **kwargs):
        return self.request("GET", url, **kwargs)

    def post(self, url: str, **kwargs):
        return self.request("POST", url, **kwargs)

    def put(self, url: str, **kwargs):
        return self.request("PUT", url, **kwargs)

    def delete(self, url: str, **kwargs):
        return self.request("DELETE", url, **kwargs)


@pytest.fixture()
def client(tmp_path):
    """Provide an isolated FastAPI TestClient backed by a fresh SQLite DB per test."""
    db_file = tmp_path / "test_finance.db"
    test_engine = create_engine(
        f"sqlite:///{db_file.as_posix()}",
        connect_args={"check_same_thread": False},
        future=True,
    )

    @event.listens_for(test_engine, "connect")
    def _enable_fk(dbapi_conn, _record):
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    TestingSessionLocal = sessionmaker(
        bind=test_engine, autoflush=False, autocommit=False, future=True
    )
    models.Base.metadata.create_all(bind=test_engine)

    def override_get_db():
        session = TestingSessionLocal()
        try:
            yield session
        finally:
            session.close()

    main_module.app.dependency_overrides[db_module.get_db] = override_get_db
    main_module.auth_rate_limiter.reset()

    try:
        with TestClient(main_module.app) as test_client:
            yield test_client
    except TypeError:
        yield _CompatASGITestClient(main_module.app)

    main_module.app.dependency_overrides.clear()
    test_engine.dispose()


def register_and_get_headers(client, email: str, password: str = "StrongPass123"):
    res = client.post("/auth/register", json={"email": email, "password": password})
    assert res.status_code == 201, res.text
    token = res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}
