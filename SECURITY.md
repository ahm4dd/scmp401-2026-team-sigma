# Security Policy

Team SIGMA's banking system is an academic prototype (SCMP 401). It holds no real customer data and is not licensed for production use. We still treat security reports seriously, because the project is graded on its security controls.

## Reporting a Vulnerability

- **Do not open a public issue or pull request** for a suspected vulnerability.
- Report it privately through GitHub: **Security → Report a vulnerability** on this repository (private vulnerability reporting), or message the System Architects & Security Leads directly.
- Include: affected path or endpoint, steps to reproduce, expected vs. actual behaviour, and impact (which SRS requirement or control is bypassed).
- You will get an acknowledgement within 3 working days during the semester.

## Scope

In scope: authentication and session handling (SR-1.x), authorization/RBAC (SR-4.1), money arithmetic and ledger integrity (DR-1, DR-2, SR-3.x), idempotency, audit-chain integrity (DR-4), injection, XSS/CSRF, secret or PII leakage in logs or errors.

Out of scope: the local `nestjs-boilerplate/` reference clone, denial-of-service against shared CI runners, and social engineering of team members.

## Handling Secrets

- Never commit `.env`, keys, tokens, or credentials. `.env.example` holds placeholders only.
- If a secret is committed, **rotate it first**, then remove it from history with the maintainers; deleting the file in a new commit is not enough.
- `VITE_*` variables are shipped to the browser and are public by definition.
- Seeds print local-only demo credentials at runtime; do not paste them into docs or issues.

## Supported Versions

Only the latest commit on `develop` and the latest milestone release on `main` receive fixes.
