---
paths:
  - src/apps/api/**
  - src/packages/api-types/**
---

# Rule 02: API, RFC 9457 Errors, Idempotency & Locking

## URLs and Versioning

- Every business route lives under `/api/v1/...`.
- Use plural, lowercase, kebab-case nouns: `/api/v1/accounts/me`, `/api/v1/transfers`, `/api/v1/transactions/history`.
- Sub-resources use nested paths: `POST /api/v1/accounts/:id/freeze`.
- Operational endpoints (`/health`, `/.well-known/*`) are excluded from the business prefix.
- Serve OpenAPI at `/docs`, `/swagger`, and `/openapi.yaml`.

## Request Context

`RequestContextMiddleware` generates or propagates `X-Request-Id`, stores it in `AsyncLocalStorage`, and attaches it to every response and structured log line. Never log request bodies containing credentials or raw PII.

## RFC 9457 Problem Details

Every `4xx`/`5xx` response uses `Content-Type: application/problem+json`:

```json
{
  "type": "https://bank.sigma.local/problems/ERR_INSUFFICIENT_FUNDS",
  "title": "Unprocessable Entity",
  "status": 422,
  "detail": "Available balance and overdraft limit are insufficient.",
  "instance": "/api/v1/transfers",
  "errorCode": "ERR_INSUFFICIENT_FUNDS",
  "requestId": "req_01H...",
  "timestamp": "2026-12-09T00:00:00.000Z",
  "errors": [
    {
      "field": "amount",
      "pointer": "/amount",
      "code": "DECIMAL_PLACES",
      "message": "amount must have at most 2 decimal places"
    }
  ]
}
```

- `errorCode` is one of the SRS-defined `ERR_*` values; S3-02 (`#20`) will freeze the canonical shared catalog. Never invent ad-hoc strings.
- `requestId` must match the `X-Request-Id` response header.
- `errors[]` is only for validation failures.
- `ProblemDetailsFilter` is the single global formatter; controllers throw typed exceptions.

## Idempotency Matrix

| Operation                               | Mechanism                                      | Replay behavior                                                                                                    |
| :-------------------------------------- | :--------------------------------------------- | :----------------------------------------------------------------------------------------------------------------- |
| Deposit, withdrawal, transfer, payment  | `X-Idempotency-Key` UUID v4                    | Same key + same payload hash → cached response; same key + different hash → `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` |
| Freeze/unfreeze, profile/config updates | `ETag` + `If-Match`                            | Missing `If-Match` → `428 ERR_PRECONDITION_REQUIRED`; stale version → `412 ERR_PRECONDITION_FAILED`                |
| Login, password/MFA recovery            | Single-use tokens, OTP windows, Redis counters | No idempotency key; replay is blocked by token/OTP state                                                           |

Financial idempotency is enforced by a database unique constraint on `(user_id, method, path, idempotency_key)` plus a SHA-256 payload hash inside the same transaction. Redis may cache the response but is never the sole guarantee. Store the original HTTP status and response body for safe replay.

## Optimistic Locking

- `GET` on a versioned resource returns a **strong** `ETag: "v<version>"`.
- `PATCH`/mutation requires `If-Match: "v<expectedVersion>"`.
- Use a strong validator (no `W/` prefix); RFC 9110 requires strong comparison for `If-Match`.
- Update with `WHERE id = :id AND version = :expectedVersion`. If zero rows match, throw `412 ERR_PRECONDITION_FAILED`.
- Increment `version` on every state transition.

## Authentication & RBAC

- JWT is stored in `HttpOnly; Secure; SameSite=Strict` cookies with a 15-minute idle TTL.
- Redis holds the JTI revocation list. Revoke on logout, password reset (`SR-1.3`), MFA reset, and account freeze (`SR-4.4`).
- Mutating cookie-authenticated requests require CSRF protection (double-submit token or equivalent). `SameSite=Strict` alone is not the full answer. The SPA reads the token from a non-HttpOnly cookie or response header and echoes it in `X-CSRF-Token`.
- Roles: `CUSTOMER`, `BANK_STAFF`, `ADMIN_AUDITOR`. Use `@Roles()` + `RolesGuard`; customers never reach admin/reporting/freeze endpoints.
- Transfers above `$2,500` require step-up MFA with a short-lived step-up proof, not just a boolean header.

## Logging & Redaction

Never log `password`, `passwordHash`, `newPassword`, `mfaSecret`, `otp`, `totp`, `resetToken`, `backupCodes`, `authorization`, `cookie`, or `set-cookie`. Redact at the logger level, not at individual call sites.

## OpenAPI and Generated Types

- NestJS Swagger decorators are mandatory on every DTO field and controller method.
- Export the generated spec to `docs/ui-ux/openapi.yaml`; that committed file is the contract.
- `@workspace/api-types` is generated from the committed file with `openapi-typescript`. Never hand-write frontend request/response types.
- CI should fail if the generated spec or API types drift from the committed contract.
