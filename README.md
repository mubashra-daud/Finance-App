# Finance App

<p align="left">
  <img src="frontend/public/icon-192.png" alt="Finance App Icon" width="84" height="84" />
</p>

Full-stack personal finance and budgeting platform for tracking income and expenses, setting category budgets, exporting CSV reports, and monitoring 30-day rolling cashflow and burn forecasts.

## Features
- **Per-user tenant isolation:** Every API endpoint requires JWT authentication and strictly scopes reads, aggregations, budgets, goals, rules, and imports/exports to the authenticated user.
- **Accurate decimal accounting:** Monetary amounts are stored as `Numeric(12, 2)` and summed with `Decimal` precision.
- **Multi-currency & light/dark theme:** Switch display currencies (`USD`, `PKR`, `EUR`, `GBP`, `AED`, `CAD`) and toggle light/dark mode seamlessly.
- **Date-range analytics & insights:** Filter KPIs, cashflow, and categories by `7D / 30D / 90D / This Month / All`, view savings rate & estimated runway, and compare monthly income vs. expenses.
- **Monthly category budgets & savings goals:** Track 30-day spending against per-category limits and contribute toward target savings goals.
- **Auto-categorization & bulk CSV import/export:** Custom user keyword rules (with one-click retroactive apply), bulk bank CSV import, and CSV export with spreadsheet formula-injection neutralization.
- **Local-only browser demo:** Explore the UI in-browser without exposing shared server data.
- **Optional PostgreSQL + Redis/RQ worker:** Runs locally on SQLite out of the box, or scales with PostgreSQL and Redis via Docker Compose.

## Tech Stack
- **Frontend:** Next.js 16 (App Router, strict TypeScript, Tailwind CSS, Recharts 3)
- **Backend:** FastAPI + SQLAlchemy 2 + Pydantic v2 (Python 3.12+)
- **Database:** SQLite by default; PostgreSQL 16 via `DATABASE_URL`
- **Worker:** Optional Redis 7 / RQ worker (`worker/worker.py`)

## Quickstart (Local SQLite)

### 1. Backend
**PowerShell (Windows):**
```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install --upgrade pip
.\.venv\Scripts\python -m pip install -r backend\requirements.txt

$env:DATABASE_URL = "sqlite:///./finance.db"
$env:JWT_SECRET = (.\.venv\Scripts\python -c "import secrets; print(secrets.token_urlsafe(48))")

.\.venv\Scripts\python backend\create_tables.py
.\.venv\Scripts\python -m uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000
```

**Bash (macOS / Linux):**
```bash
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r backend/requirements.txt

export DATABASE_URL="sqlite:///./finance.db"
export JWT_SECRET="$(.venv/bin/python -c 'import secrets; print(secrets.token_urlsafe(48))')"

.venv/bin/python backend/create_tables.py
.venv/bin/python -m uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000
```

### 2. Frontend
```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000` for the **Finance App** dashboard, or `http://localhost:8000/docs` for interactive API docs.

## Using PostgreSQL + Redis (Docker Compose)
Copy `.env.example` to `.env`, set a strong `POSTGRES_PASSWORD` and `JWT_SECRET`, then start services:

```bash
docker compose up -d db redis
```

Optional worker:
```bash
python -m pip install -r worker/requirements.txt
python worker/worker.py
```

## Deploying to Production (Non-Vercel)

### Option 1: One-Click Full-Stack Deploy on Render (`render.yaml`)
1. Open **Render Blueprint Deploy**: `https://render.com/deploy?repo=https://github.com/mubashra-daud/Finance-App`
2. Render automatically provisions PostgreSQL (`finance-app-db`), the FastAPI backend (`finance-app-api` with an auto-generated `JWT_SECRET`), and the Next.js frontend (`finance-app-web`).
3. Set `CORS_ORIGINS` on `finance-app-api` to your `finance-app-web` URL, and `NEXT_PUBLIC_API_URL` on `finance-app-web` to your `finance-app-api` URL.

### Option 2: Self-Hosted Full Stack via Docker Compose
Copy `.env.example` to `.env`, set `POSTGRES_PASSWORD` and a strong 32+ char `JWT_SECRET`, then run:
```bash
docker compose --profile full up -d --build
```
This builds non-root containers from `backend/Dockerfile` and `frontend/Dockerfile` alongside PostgreSQL 16 and Redis 7.

### Option 3: Railway / Fly.io / Any Docker Host
Deploy `backend/Dockerfile` (exposes `$PORT`, health check at `/health`) and `frontend/Dockerfile` (pass `--build-arg NEXT_PUBLIC_API_URL=https://your-api-url`).

## API Endpoints
- `GET /health` — API and database health check
- `POST /auth/register` — Create user account (enforces password strength) and return JWT
- `POST /auth/login` — OAuth2 password login returning JWT
- `GET /auth/me` — Return current authenticated user
- `GET /api/transactions` — List user transactions (`limit`, `offset`, `search`, `category`, `txn_type`)
- `POST /api/transactions` — Create transaction with auto-categorization
- `PUT /api/transactions/{id}` — Update user transaction
- `DELETE /api/transactions/{id}` — Delete user transaction
- `GET /api/transactions/export` — Export user transactions as sanitized CSV
- `GET /api/dashboard` — Balance, totals, 30-day burn forecast, category rollups, cashflow series, recent activity, and budgets
- `GET /api/prediction` — 30-day rolling monthly burn forecast
- `GET / POST / DELETE /api/category-rules` — Manage keyword-to-category rules
- `GET / POST / DELETE /api/budgets` — Manage monthly category budgets
- `GET / POST / DELETE /api/goals` & `POST /api/goals/{id}/contribute` — Manage savings goals
- `POST /api/transactions/import` — Bulk import transactions from CSV
- `POST /api/category-rules/apply` — Retroactively apply auto-categorization rules
- `POST /api/demo/seed` — Populate a curated 3-month sample dataset into your own account
- `POST /auth/change-password` — Update account password

## Running Tests
```bash
python -m pip install -r backend/requirements-dev.txt
pytest -v
```

Frontend checks:
```bash
cd frontend
npm run lint
npm run typecheck
npm run build
```

## Security & Legal
- See [SECURITY.md](SECURITY.md) for our security architecture and vulnerability disclosure policy.
- See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md) for the complete open-source license inventory.
- **Disclaimer:** Finance App is an informational personal budgeting tool and does not provide financial, investment, legal, or tax advice.
- Licensed under the [MIT License](LICENSE).
