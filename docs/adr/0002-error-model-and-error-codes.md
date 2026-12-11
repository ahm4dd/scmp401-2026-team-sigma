# 0002 — Error Model: `DomainError`, `ProblemException`, and the Error Catalog

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** System Architects, ScrumMaster
- **Requirements:** SR-1.x–SR-4.x exception clauses, UC-01–UC-09 extensions, NFR Safety

## Context

The SRS defines business error conditions as `ERR_*` codes. Every API error is RFC 9457 Problem Details. Three problems existed in the earlier standards:

1. Rules said domain code throws `ProblemException`. If that class extends NestJS `HttpException`, the domain imports `@nestjs/common`, which breaks domain purity (Rule 00).
2. Rules forbade codes not defined in the SRS, yet the standards themselves used seven non-SRS codes for HTTP-protocol conditions (validation, idempotency, preconditions, CSRF, date ranges).
3. No document mapped any code to an HTTP status, except the concurrency test (`422`) and a few protocol codes.

S3-02 (`#20`) freezes the canonical catalog in [`docs/ui-ux/error_catalog.md`](../ui-ux/error_catalog.md) and completes the HTTP status mapping below.

## Options Considered

1. One `ProblemException extends HttpException`, thrown everywhere — simple, but pollutes the domain.
2. Pure `DomainError` for business rules; `ProblemException` only for HTTP-protocol failures in the HTTP layer; one filter maps both.
3. Result/Either objects returned from services — explicit, but a large style change and Rule 06 already says services throw.

## Decision

Option 2.

- `DomainError` MUST live in `src/apps/api/src/shared-kernel/domain/errors/domain-error.ts`. It is a plain `Error` subclass with `code: ErrorCode` and a safe `detail`. No framework imports.
- `domain/` and `application/` code MUST throw `DomainError` for business-rule failures. They MUST NOT throw `HttpException`, `ProblemException`, or any `@nestjs/*` exception.
- `ProblemException` MUST live in `src/apps/api/src/app/errors/` and MAY be thrown only by HTTP-layer code (`app/` guards, interceptors, pipes, middleware, and `presentation/`) for protocol failures: validation, idempotency header, preconditions, CSRF, rate limiting.
- `ErrorCode` (a `const` object), `ErrorCodeValue` (the union of its values), and the code → HTTP status map MUST live in `src/apps/api/src/shared-kernel/domain/errors/error-code.ts`, matching [`docs/ui-ux/error_catalog.md`](../ui-ux/error_catalog.md) 1:1. Nothing else defines error codes.
- `ProblemDetailsFilter` is the single formatter. It maps `DomainError`, `ProblemException`, Nest validation errors, and unknown errors (as a `500` with no internal detail) to `application/problem+json`.
- Codes come exclusively from the frozen S3-02 catalog (36 codes total):
  - **SRS-defined business codes (23):** `ERR_ACCOUNT_FROZEN`, `ERR_ACCOUNT_LOCKED`, `ERR_ACCOUNT_STATE_INVALID`, `ERR_CONCURRENT_TX_CONFLICT`, `ERR_DAILY_LIMIT_EXCEEDED`, `ERR_FORBIDDEN_RESOURCE`, `ERR_FORBIDDEN_ROLE`, `ERR_INSUFFICIENT_FUNDS`, `ERR_INVALID_AMOUNT`, `ERR_INVALID_CREDENTIALS`, `ERR_INVALID_DEPOSIT_AMOUNT`, `ERR_INVALID_DESTINATION_ACCOUNT`, `ERR_INVALID_MERCHANT`, `ERR_KYC_MANUAL_REVIEW_REQUIRED`, `ERR_MIN_BALANCE_FLOOR`, `ERR_PAYMENT_DECLINED`, `ERR_PAYMENT_GATEWAY_TIMEOUT`, `ERR_RECOVERY_COOLDOWN_LIMIT`, `ERR_RECOVERY_TOKEN_INVALID`, `ERR_RISK_THRESHOLD_EXCEEDED`, `ERR_SELF_TRANSFER_NOT_ALLOWED`, `ERR_TX_ROLLBACK`, `ERR_UNAUTHORIZED_ACCESS`.
  - **Protocol & infrastructure codes (10):** `ERR_VALIDATION_FAILED`, `ERR_IDEMPOTENCY_KEY_INVALID`, `ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`, `ERR_PRECONDITION_REQUIRED`, `ERR_PRECONDITION_FAILED`, `ERR_CSRF_INVALID`, `ERR_INVALID_DATE_RANGE`, `ERR_RATE_LIMITED`, `ERR_NOT_FOUND`, `ERR_INTERNAL`.
  - **Approved SRS-implied extension codes (3):** `ERR_STEP_UP_MFA_REQUIRED`, `ERR_PASSWORD_REUSE_NOT_ALLOWED`, `ERR_DEPOSIT_CEILING_EXCEEDED`.
- No code outside this frozen catalog MAY be used. Adding or changing a code requires a reviewed PR updating [`docs/ui-ux/error_catalog.md`](../ui-ux/error_catalog.md), this ADR, Rule 06, and `error-code.ts` together.

Frozen HTTP status map (full `detail` templates and SRS traces live in [`docs/ui-ux/error_catalog.md`](../ui-ux/error_catalog.md)):

| HTTP | Codes                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| :--- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400  | `ERR_IDEMPOTENCY_KEY_INVALID`, `ERR_RECOVERY_TOKEN_INVALID`                                                                                                                                                                                                                                                                                                                                                                                                                |
| 401  | `ERR_INVALID_CREDENTIALS`, `ERR_UNAUTHORIZED_ACCESS`                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 403  | `ERR_ACCOUNT_FROZEN`, `ERR_CSRF_INVALID`, `ERR_FORBIDDEN_RESOURCE`, `ERR_FORBIDDEN_ROLE`, `ERR_STEP_UP_MFA_REQUIRED`                                                                                                                                                                                                                                                                                                                                                       |
| 404  | `ERR_NOT_FOUND`                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 409  | `ERR_ACCOUNT_STATE_INVALID`, `ERR_CONCURRENT_TX_CONFLICT`, `ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`                                                                                                                                                                                                                                                                                                                                                                              |
| 412  | `ERR_PRECONDITION_FAILED`                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 422  | `ERR_DAILY_LIMIT_EXCEEDED`, `ERR_DEPOSIT_CEILING_EXCEEDED`, `ERR_INSUFFICIENT_FUNDS`, `ERR_INVALID_AMOUNT`, `ERR_INVALID_DATE_RANGE`, `ERR_INVALID_DEPOSIT_AMOUNT`, `ERR_INVALID_DESTINATION_ACCOUNT`, `ERR_INVALID_MERCHANT`, `ERR_KYC_MANUAL_REVIEW_REQUIRED`, `ERR_MIN_BALANCE_FLOOR`, `ERR_PASSWORD_REUSE_NOT_ALLOWED`, `ERR_PAYMENT_DECLINED`, `ERR_RECOVERY_COOLDOWN_LIMIT`, `ERR_RISK_THRESHOLD_EXCEEDED`, `ERR_SELF_TRANSFER_NOT_ALLOWED`, `ERR_VALIDATION_FAILED` |
| 423  | `ERR_ACCOUNT_LOCKED`                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 428  | `ERR_PRECONDITION_REQUIRED`                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 429  | `ERR_RATE_LIMITED`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 500  | `ERR_INTERNAL`, `ERR_TX_ROLLBACK`                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 504  | `ERR_PAYMENT_GATEWAY_TIMEOUT`                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Consequences

- Positive: the domain stays framework-free and unit-testable; one frozen catalog maps all 36 codes to HTTP statuses; the docs no longer contradict themselves.
- Negative: two exception types to learn. The rule is short: business rule → `DomainError`; HTTP protocol → `ProblemException`.
- Follow-up: S3-19 scaffolds `DomainError`, `ErrorCode`, `ProblemException`, and `ProblemDetailsFilter` directly from [`docs/ui-ux/error_catalog.md`](../ui-ux/error_catalog.md).
