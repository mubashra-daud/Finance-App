# Finance App — Repository Instructions

## Overview
Finance App is a full-stack personal finance and budgeting application:
- `backend/`: FastAPI + SQLAlchemy API with JWT authentication, Decimal accounting, category rules, budgets, and 30-day rolling burn forecast.
- `frontend/`: Next.js (App Router, strict TypeScript, Tailwind CSS, Recharts) dashboard.
- `worker/`: Optional Redis/RQ job worker sharing categorization logic from `backend/categorization.py`.
- `tests/`: Pytest suite covering security, tenant isolation, business logic, and repository hygiene.

## Development Rules
- Always keep files UTF-8 encoded with LF line endings and no hardcoded local paths or secrets.
- Every `/api/*` route must enforce authentication (`Depends(get_current_user)`) and filter all queries and mutations by `user.id`.
- Use `Decimal` / `Numeric(12, 2)` for monetary amounts; never use binary floats for accounting totals.
- Run `pytest` and frontend `npm run lint`, `npx tsc --noEmit`, and `npm run build` before committing.
