# Third-Party Licenses & Legal Notices — Finance App

**Finance App** is licensed under the [MIT License](LICENSE).

This application uses open-source third-party packages. All direct and transitive dependencies were audited for license compatibility; **no GPL or AGPL (strong copyleft) dependencies are present**.

## Backend Dependencies (Python)

| Package | License | Notes |
| :--- | :--- | :--- |
| `fastapi` | MIT | Web framework |
| `uvicorn` | BSD-3-Clause | ASGI server |
| `sqlalchemy` | MIT | ORM / database toolkit |
| `pydantic` / `email-validator` | MIT / Unlicense | Schema & email validation |
| `python-multipart` | Apache-2.0 | OAuth2 form parsing |
| `psycopg2-binary` | LGPL-3.0-or-later | PostgreSQL adapter (used via standard Python dynamic import, unmodified) |
| `redis` | MIT | Optional Redis client |
| `rq` | BSD-2-Clause | Optional Redis background job queue |

## Frontend Dependencies (Node.js / npm)

Summary of license families across `frontend/package-lock.json` (Next.js 16.5.3, React 19, Recharts 3.11.3, Tailwind CSS 3.4, ESLint 9, TypeScript 5.8):

- **Permissive (majority):** `MIT`, `ISC`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `0BSD`, `CC0-1.0`, `BlueOak-1.0.0`, `Python-2.0`, `CC-BY-4.0`.
- **Weak Copyleft (compatible when unmodified):**
  - `MPL-2.0` (file-level weak copyleft, unmodified transitive package)
  - `LGPL-3.0-or-later` (optional Next.js image optimization native bindings such as `@img/sharp` / `libvips`, dynamically linked and unmodified)

## Legal & Financial Disclaimer

Finance App is provided strictly for informational and personal budgeting purposes. Nothing in the application, its 30-day rolling burn forecast, savings rate, or runway estimates constitutes financial, investment, legal, accounting, or tax advice.
