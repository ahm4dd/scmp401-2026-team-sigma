# Rule 00: Team SIGMA Constitution

Project-wide principles and hard rules. Every package-level rule must comply with this document. If the local `nestjs-boilerplate/` reference and this repository disagree, **Team SIGMA wins**.

## Core Principles

- **Library-first:** Reach for a mature library before writing bespoke code. Verify an equivalent does not already exist in the workspace.
- **MVP-first:** Implement only what the current SRS requirement or issue needs. No speculative abstractions or config switches for hypothetical futures.
- **Test-first:** Red → Green → Refactor with Vitest. No implementation before its test, except for pure documentation/tooling changes.
- **Functional-first:** Prefer pure functions and immutable data. Isolate side effects (DB, cache, HTTP, queue) behind ports in `infrastructure/`.
- **Feature-based organization:** Organize by business capability, not by technical layer. Each context owns its domain, application, infrastructure, and presentation code.
- **Security by default:** Authentication, authorization, validation, idempotency, audit, and PII redaction are part of "done", not follow-up work.

## Hard Rules

- `*/domain/` is pure TypeScript. No NestJS, Drizzle, Express, bcrypt, pino, or other runtime libraries.
- Money is never a JavaScript `number`. Use `Money`/`decimal.js` and `numeric(19,4)`.
- Contexts never import another context's services, repositories, or module. Use a port contract or a domain event.
- Every financial mutation is idempotent and transactional. Every ledger transaction writes its outbox event in the same commit.
- Every API error is RFC 9457 Problem Details with a canonical `ERR_*` code.
- Never commit secrets, `.env`, real customer data, or generated PII.
- Never push directly to `main` or `develop`.

## Quality Gates

All changes must pass before merge:

```bash
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
```

Once the workspace exists, also run `pnpm deps` (dependency-cruiser) and the relevant E2E suite. Minimum coverage is **85%** across `*/domain/` and `*/application/`.

## Regulatory Baseline

- **DR-1:** exact fixed-point money, banker's rounding.
- **DR-2:** zero-sum double-entry conservation for transfers and payments.
- **DR-3:** KYC before overdraft-enabled Current Accounts; AML flag at `>= $10,000`.
- **DR-4:** tamper-evident audit retention for at least 7 years.
- **SR-1..SR-4:** implement the exact rates, limits, statuses, and error codes in the SRS.
