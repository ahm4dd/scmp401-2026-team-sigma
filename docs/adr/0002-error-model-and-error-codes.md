# 0002 — Error Model: `DomainError`, `ProblemException`, and the Error Catalog

- **Status:** Proposed
- **Date:** 2026-12-09
- **Deciders:** System Architects, ScrumMaster
- **Requirements:** SR-1.x–SR-4.x exception clauses, UC-01–UC-09 extensions, NFR Safety

## Context

The SRS defines business error conditions as `ERR_*` codes. Every API error is RFC 9457 Problem Details. Three problems existed in the earlier standards:

1. Rules said domain code throws `ProblemException`. If that class extends NestJS `HttpException`, the domain imports `@nestjs/common`, which breaks domain purity (Rule 00).
2. Rules forbade codes not defined in the SRS, yet the standards themselves used seven non-SRS codes for HTTP-protocol conditions (validation, idempotency, preconditions, CSRF, date ranges).
3. No document mapped any code to an HTTP status, except the concurrency test (`422`) and a few protocol codes.

S3-02 (`#20`) owns the frozen catalog. This ADR does not freeze it; it fixes the **mechanism** and records the provisional list so work can continue consistently.

## Options Considered

1. One `ProblemException extends HttpException`, thrown everywhere — simple, but pollutes the domain.
2. Pure `DomainError` for business rules; `ProblemException` only for HTTP-protocol failures in the HTTP layer; one filter maps both.
3. Result/Either objects returned from services — explicit, but a large style change and Rule 06 already says services throw.

## Decision

Option 2.

- `DomainError` MUST live in `src/apps/api/src/shared-kernel/domain/errors/domain-error.ts`. It is a plain `Error` subclass with `code: ErrorCode` and a safe `detail`. No framework imports.
- `domain/` and `application/` code MUST throw `DomainError` for business-rule failures. They MUST NOT throw `HttpException`, `ProblemException`, or any `@nestjs/*` exception.
- `ProblemException` MUST live in `src/apps/api/src/app/errors/` and MAY be thrown only by HTTP-layer code (`app/` guards, interceptors, pipes, middleware, and `presentation/`) for protocol failures: validation, idempotency header, preconditions, CSRF, rate limiting.
- `ErrorCode` (a `const` object), `ErrorCodeValue` (the union of its values), and the code → HTTP status map MUST live in `src/apps/api/src/shared-kernel/domain/errors/error-code.ts`. The S3-02 frozen catalog replaces its contents; nothing else defines codes.
- `ProblemDetailsFilter` is the single formatter. It maps `DomainError`, `ProblemException`, Nest validation errors, and unknown errors (as a `500` with no internal detail) to `application/problem+json`.
- Codes come from two lists only:
  - **SRS-defined codes** (authoritative): `ERR_ACCOUNT_FROZEN`, `ERR_ACCOUNT_LOCKED`, `ERR_ACCOUNT_STATE_INVALID`, `ERR_CONCURRENT_TX_CONFLICT`, `ERR_DAILY_LIMIT_EXCEEDED`, `ERR_FORBIDDEN_RESOURCE`, `ERR_FORBIDDEN_ROLE`, `ERR_INSUFFICIENT_FUNDS`, `ERR_INVALID_AMOUNT`, `ERR_INVALID_CREDENTIALS`, `ERR_INVALID_DEPOSIT_AMOUNT`, `ERR_INVALID_DESTINATION_ACCOUNT`, `ERR_INVALID_MERCHANT`, `ERR_KYC_MANUAL_REVIEW_REQUIRED`, `ERR_MIN_BALANCE_FLOOR`, `ERR_PAYMENT_DECLINED`, `ERR_PAYMENT_GATEWAY_TIMEOUT`, `ERR_RECOVERY_COOLDOWN_LIMIT`, `ERR_RECOVERY_TOKEN_INVALID`, `ERR_RISK_THRESHOLD_EXCEEDED`, `ERR_SELF_TRANSFER_NOT_ALLOWED`, `ERR_TX_ROLLBACK`, `ERR_UNAUTHORIZED_ACCESS`.
  - **Provisional protocol codes** (pending S3-02 confirmation or rename): `ERR_VALIDATION_FAILED`, `ERR_IDEMPOTENCY_KEY_INVALID`, `ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`, `ERR_PRECONDITION_REQUIRED`, `ERR_PRECONDITION_FAILED`, `ERR_CSRF_INVALID`, `ERR_INVALID_DATE_RANGE`, `ERR_RATE_LIMITED`, `ERR_NOT_FOUND`, `ERR_INTERNAL`.
- A provisional code MAY be used only for the exact protocol condition it names. Any other new condition MUST be raised on `#20`, not added locally.

Statuses already fixed by the SRS, the architecture specification, or the RTM:

| Code                               | Status | Source                                                   |
| :--------------------------------- | :----- | :------------------------------------------------------- |
| `ERR_INSUFFICIENT_FUNDS`           | 422    | Architecture spec §3.3; RTM concurrency proof            |
| `ERR_FORBIDDEN_ROLE`               | 403    | Architecture spec §4.4                                   |
| `ERR_VALIDATION_FAILED`            | 422    | API conventions                                          |
| `ERR_IDEMPOTENCY_KEY_INVALID`      | 400    | API conventions                                          |
| `ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` | 409    | `AGENTS.md` override table (see ADR 0004 for the caveat) |
| `ERR_CONCURRENT_TX_CONFLICT`       | 409    | Contributing guide                                       |
| `ERR_PRECONDITION_FAILED`          | 412    | RFC 9110 §13.1.1                                         |
| `ERR_PRECONDITION_REQUIRED`        | 428    | RFC 6585 §3                                              |
| `ERR_CSRF_INVALID`                 | 403    | API conventions                                          |
| `ERR_RATE_LIMITED`                 | 429    | RFC 6585 §4                                              |
| `ERR_INTERNAL`                     | 500    | —                                                        |

All other statuses are assigned by S3-02. Until then an agent MUST NOT guess; it records the question on `#20`.

## Consequences

- Positive: the domain stays framework-free and unit-testable; one place maps codes to statuses; the docs no longer contradict themselves.
- Negative: two exception types to learn. The rule is short: business rule → `DomainError`; HTTP protocol → `ProblemException`.
- Follow-up: S3-02 freezes the catalog and statuses; S3-19 scaffolds `DomainError`, `ErrorCode`, `ProblemException`, and the filter.
