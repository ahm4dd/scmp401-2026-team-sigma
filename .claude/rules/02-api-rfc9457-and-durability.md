---
paths:
  - src/apps/api/**
  - src/packages/api-types/**
---

# Rule 02: API, RFC 9457 Errors, Idempotency, Sessions & Logging

Human-facing detail: [`docs/standards/api-conventions.md`](../../docs/standards/api-conventions.md).

## URLs, Versioning & Docs

- Every business route lives under `/api/v1/...`. Operational endpoints (`/health`, `/.well-known/*`) are excluded from the prefix.
- Plural, lowercase, kebab-case nouns: `/api/v1/accounts/me`, `/api/v1/transfers`, `/api/v1/transactions/history`.
- Actions on a resource use a nested path: `POST /api/v1/accounts/:id/freeze`.
- Serve `/docs` (Scalar), `/swagger`, and `/openapi.yaml` only when `NODE_ENV !== 'production'`.

## Request Pipeline (in order)

NestJS runs middleware → guards → interceptors → pipes → handler; the list follows that order.

```text
1. RequestContextMiddleware   X-Request-Id (generate or propagate) into AsyncLocalStorage (nestjs-cls)
2. Security headers / CORS    helmet; CORS allowlist from config; credentials: true
3. ThrottlerGuard (Redis)     /auth/login and /auth/recover 5 req/min; authenticated API 100 req/min
4. JwtAuthGuard + RolesGuard  HttpOnly cookie, Redis session/JTI check, RBAC; deny by default
5. CsrfGuard                  unsafe methods on cookie-authenticated routes
6. IdempotencyInterceptor     @Idempotent() routes: key check, canonical hash, committed-replay (ADR 0004)
7. ValidationPipe             class-validator DTOs: whitelist, forbidNonWhitelisted, transform
8. Controller                 extract headers/ETag, call one use case, map to a response DTO
9. Use case + UnitOfWork      one transaction: lock, validate, mutate, journal, idempotency row, outbox row
10. ProblemDetailsFilter      every error → application/problem+json
```

## RFC 9457 Problem Details

Every `4xx`/`5xx` response uses `Content-Type: application/problem+json` and `Cache-Control: no-store`:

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

- `errorCode` comes only from the catalog in ADR 0002 (SRS codes + provisional protocol codes). Never invent one.
- HTTP status comes from the catalog's status map. Do not pick a status in a controller.
- `requestId` equals the `X-Request-Id` response header.
- `errors[]` appears only for validation failures; `pointer` is an RFC 6901 JSON Pointer.
- `detail` never contains SQL, stack traces, internal IDs of other users, or whether an account exists. Unknown errors become `500 ERR_INTERNAL` with a generic detail.

## Validation & DTOs

- `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`. Failures → `422 ERR_VALIDATION_FAILED` with `errors[]`.
- Every DTO property has `@ApiProperty({ description, example })`; every controller method has `@ApiOperation({ summary })` and declares its problem responses.
- Money fields are `string` in DTOs, validated as at most 2 decimal places, and parsed with `Money.parsePositiveAmount(value, code)` in the use case (ADR 0006).

## Response Shape

- Single resource: bare object. Collection: `{ object: "list", data, page, pageSize, total, hasMore }` or cursor form `{ object: "list", data, nextCursor, hasMore }`.
- `pageSize` default 20, max 100. Cursors are opaque.
- Money in responses is a `toFixed(4)` decimal string. Timestamps are ISO 8601 UTC.

## Idempotency (ADR 0004)

| Operation                               | Mechanism                                      | Replay behavior                                                                                                                                           |
| :-------------------------------------- | :--------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deposit, withdrawal, transfer, payment  | `X-Idempotency-Key` UUID v4, `@Idempotent()`   | Same key + same hash → stored response + `Idempotent-Replayed: true`; different hash → `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` (S3-02 may change to `422`) |
| Freeze/unfreeze, profile/config updates | `ETag` + `If-Match`                            | Missing `If-Match` → `428 ERR_PRECONDITION_REQUIRED`; stale version → `412 ERR_PRECONDITION_FAILED`                                                       |
| Login, password/MFA recovery            | Single-use tokens, OTP windows, Redis counters | No idempotency key; replay is blocked by token/OTP state                                                                                                  |

- Missing or malformed key → `400 ERR_IDEMPOTENCY_KEY_INVALID`.
- Hash: `SHA-256(method + "\n" + routePath + "\n" + RFC 8785 canonical JSON body)`. Never `JSON.stringify`.
- The record is inserted **inside the financial transaction**; the DB unique constraint `(user_id, method, path, idempotency_key)` is the source of truth. Redis may cache committed responses only.

## Optimistic Locking

- `GET` on a versioned resource returns a strong `ETag: "v<version>"`. Never weak (`W/`) for `If-Match` (RFC 9110 §13.1.1).
- Mutations require `If-Match`; update with `WHERE id = :id AND version = :expected`; zero rows → `412`. Increment `version` on every state transition. Return the new `ETag`.

## Authentication, Sessions & RBAC

- Access JWT in an `HttpOnly; Secure; SameSite=Strict; Path=/` cookie. Never in `localStorage`, `sessionStorage`, URLs, or response bodies.
- **Idle timeout (15 min, SR-1.1) is server-enforced:** a Redis session keyed by JTI with a 15-minute TTL, refreshed on each authenticated request. A JWT `exp` alone cannot implement an idle timeout. S3-14 sets the absolute session lifetime.
- Revoke sessions (delete JTI/session keys) on logout, password reset (SR-1.3), MFA reset (SR-1.4), and freeze/unfreeze (SR-4.4). `admin` triggers revocation through an `auth` port or event, never by touching `auth` storage.
- CSRF: double-submit token for every unsafe method on cookie-authenticated routes. The SPA reads a non-HttpOnly CSRF cookie and echoes it in `X-CSRF-Token`. Mismatch → `403 ERR_CSRF_INVALID`. `SameSite=Strict` alone is not sufficient.
- Every route is authenticated by default; opt out with `@Public()`. Roles: `CUSTOMER`, `BANK_STAFF`, `ADMIN_AUDITOR` via `@Roles()` + `RolesGuard`. Customers on staff routes → `403 ERR_FORBIDDEN_ROLE` + audit event.
- Ownership checks happen in the use case: another user's account → `ERR_FORBIDDEN_RESOURCE` + security audit event (SR-3.3).
- Transfers above `$2,500` require a short-lived, server-verified step-up proof bound to the user and the transfer payload. A boolean flag is never sufficient.

## Logging & Redaction

- `nestjs-pino`, structured JSON, `requestId` on every line. Never log request or response bodies for auth, recovery, or payment routes.
- Redact at the logger level, at any depth: `password`, `passwordHash`, `newPassword`, `oldPassword`, `confirmPassword`, `mfaSecret`, `otp`, `totp`, `resetToken`, `backupCodes`, `token`, `accessToken`, `refreshToken`, `secret`, `apiKey`, `privateKey`, `cardNumber`, `cvv`, `authorization`, `cookie`, `set-cookie`, `x-csrf-token`, `x-api-key`. Pino `*.field` matches one level only; list nested paths explicitly or use a recursive censor.
- Propagate `X-Request-Id` to outbound gateway and notification calls.

## OpenAPI & Generated Types

- Swagger decorators are mandatory on every DTO field and route.
- The committed `docs/ui-ux/openapi.yaml` is the contract (S3-13). `@workspace/api-types` is generated from it with `openapi-typescript`; never hand-edit.
- An API change MUST update `openapi.yaml` and regenerate `@workspace/api-types` in the same PR. CI fails on drift.
