import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.db import Base, engine  # noqa: E402
from backend import models  # noqa: E402,F401


def create_tables(reset: bool = False) -> None:
    if reset:
        app_env = os.environ.get("APP_ENV", "development").strip().lower()
        if app_env in {"production", "prod"}:
            raise RuntimeError("Refusing to drop tables when APP_ENV=production.")
        print("Dropping and recreating tables (development reset)...")
        Base.metadata.drop_all(bind=engine)
    else:
        print("Creating missing tables...")
    Base.metadata.create_all(bind=engine)
    print("Tables ready.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Initialize Finance App database tables.")
    parser.add_argument(
        "--reset",
        action="store_true",
        help="Drop all existing tables before recreating (development only).",
    )
    parser.add_argument(
        "--yes-i-am-sure",
        action="store_true",
        help="Required confirmation flag when using --reset.",
    )
    args = parser.parse_args()

    if args.reset and not args.yes_i_am_sure:
        print(
            "Refusing destructive reset without --yes-i-am-sure.",
            file=sys.stderr,
        )
        sys.exit(2)

    create_tables(reset=args.reset)


if __name__ == "__main__":
    main()
