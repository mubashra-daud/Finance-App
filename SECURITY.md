# Security Policy

## Supported Versions

Security updates are applied to the latest commit on the `main` branch of **Finance App**.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report security concerns privately using GitHub Security Advisories for this repository (`Security` -> `Advisories` -> `Report a vulnerability`) or by contacting the repository maintainer directly.

Please include:
- A clear description of the vulnerability and its potential impact.
- Steps to reproduce or a minimal proof of concept.
- Any suggested remediation if known.

## Security Architecture Highlights

- **Authentication:** HS256 JWT tokens with explicit issuer, expiration, and constant-time signature verification; passwords hashed with PBKDF2-HMAC-SHA256 (600,000 iterations, unique per-user random salt).
- **Tenant Isolation:** Every `/api/*` endpoint requires authentication and scopes all reads, aggregations, exports, and mutations to the authenticated user's ID.
- **Input & Output Hardening:** Strict Pydantic schema validation, Decimal monetary arithmetic, CSV formula-injection neutralization on exports, rate limiting on auth endpoints, explicit CORS allowlists, and defensive HTTP security headers.
- **Secret Management:** Production deployments fail fast unless a strong `JWT_SECRET` (>= 32 characters) is supplied via environment variables.

## Financial & Legal Disclaimer

Finance App is an informational personal budgeting tool. It does not provide financial, investment, legal, or tax advice.
