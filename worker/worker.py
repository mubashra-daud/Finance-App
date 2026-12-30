"""Optional Redis/RQ background worker for Finance App categorization jobs.

The core Finance App runs without Redis. When REDIS_URL is configured and Redis
is reachable, this worker processes jobs from the "default" queue.
"""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path
from typing import Any, Dict

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.categorization import KEYWORD_CATEGORIES, categorize_description  # noqa: E402

logger = logging.getLogger("finance_app.worker")


def categorize(description: str, fallback: str = "Uncategorized") -> str:
    return categorize_description(description, fallback=fallback)


def process_transaction(data: Dict[str, Any]) -> Dict[str, Any]:
    """Return a copy of the transaction payload with an assigned category."""
    result = dict(data)
    desc = str(result.get("description") or "")
    result["category"] = result.get("category") or categorize(desc)
    # Log only non-PII metadata (avoid printing raw descriptions or amounts).
    logger.info("Processed transaction job with category=%s", result["category"])
    return result


def start_worker() -> None:
    import redis
    from rq import Worker

    redis_url = os.environ.get("REDIS_URL", "redis://127.0.0.1:6379/0")
    try:
        redis_conn = redis.from_url(redis_url)
        redis_conn.ping()
    except Exception as exc:  # pragma: no cover - connectivity guard
        logger.error("Could not connect to Redis: %s", exc)
        return

    worker = Worker(["default"], connection=redis_conn)
    worker.work()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    start_worker()
