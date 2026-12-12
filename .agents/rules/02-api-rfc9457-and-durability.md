# Rule 02: API, RFC 9457 Errors, Idempotency, Sessions & Logging

> **Applies to:** `src/apps/api/**`, `src/packages/api-types/**`

Human-facing detail: [`docs/standards/api-conventions.md`](../../docs/standards/api-conventions.md).

## URLs, Versioning & Docs

- Every business route lives under `/api/v1/...`. Operational endpoints (`/health`, `/.well-known/*`) are excluded from the prefix.
- Plural, lowercase, kebab-case nouns: `/api/v1/accounts/me`, `/api/v1/transfers`, `/api/v1/transactions/history`.
- Actions on a resource use a nested path: `POST /api/v1/accounts/:id/freeze`.
- Serve `/docs` (Scalar), `/openapi.json`, and `/openapi.yaml` only when `NODE_ENV !== 'production'`. There is no Swagger UI route (ADR 0009).

## Request Pipeline (in order)

NestJS runs middleware → guards → interceptors → pipes → handler; the list follows that order.

```text
1. RequestContextMiddleware   first app.use(): one X-Request-Id per request into nestjs-cls (see Logging)
2. Security headers / CORS    helmet; CORS allowlist from config; credentials: true
3. ThrottlerGuard (Redis)     /auth/login and /auth/recover 5 req/min; authenticated API 100 req/min
4. JwtAuthGuard + RolesGuard  HttpOnly cookie, Redis session/JTI check, RBAC; deny by default
5. CsrfGuard                  unsafe methods on cookie-authenticated routes
6. IdempotencyInterceptor     @Idempotent() routes: key check, canonical hash, committed-replay (ADR 0004)
7. StandardSchemaValidationPipe  Zod schemas from @workspace/contracts; unknown keys rejected (ADR 0009)
8. Controller                 extract headers/ETag, call one use case, map to the response schema
9. Use case + UnitOfWork      one transaction: lock, validate, mutate, journal, idempotency row, outbox row
10. ProblemDetailsFilter      every error → application/problem+json
```

## RFC 9457 Problem Details

Every `4xx`/`5xx` response uses `Content-Type: application/problem+json` and `Cache-Control: no-store` (frozen catalog: [`docs/ui-ux/error_catalog.md`](../../docs/ui-ux/error_catalog.md); shared contract: [`docs/ui-ux/api_contract.md`](../../docs/ui-ux/api_contract.md)):

```json
{
  "type": "https://bank.sigma.local/problems/ERR_VALIDATION_FAILED",
  "title": "Unprocessable Entity",
  "status": 422,
  "detail": "Request validation failed.",
  "instance": "/api/v1/transfers",
  "errorCode": "ERR_VALIDATION_FAILED",
  "requestId": "req_01H...",
  "timestamp": "2026-12-09T00:00:00.000Z",
  "errors": [
    {
      "pointer": "/amount",
      "detail": "Amount must be a positive decimal string with at most 2 decimal places."
    }
  ]
}
```

- `errorCode` comes only from the frozen 41-code catalog in [`docs/ui-ux/error_catalog.md`](../../docs/ui-ux/error_catalog.md) and ADR 0002. Never invent one.
- HTTP status comes from the catalog's status map. Do not pick a status in a controller.
- `requestId` equals the `X-Request-Id` response header.
- `errors[]` appears only for `422 ERR_VALIDATION_FAILED`; each item is `{ pointer, detail }` where `pointer` is an RFC 6901 JSON Pointer and `detail` never echoes the submitted value.
- `detail` never contains SQL, stack traces, internal IDs of other users, or whether an account exists. Unknown errors become `500 ERR_INTERNAL` with a generic detail.

## Validation & Schemas (ADR 0009)

- Request and response shapes are Zod schemas in `@workspace/contracts`. Do not use `class-validator`, `class-transformer`, `ValidationPipe`, or `@ApiProperty` DTO classes.
- Bind them with `@Body({ schema })`, `@Query({ schema })`, `@Param(name, { schema })`. Request bodies are `z.strictObject` (unknown keys rejected).
- Global `StandardSchemaValidationPipe({ errorHttpStatusCode: 422, exceptionFactory })`: failures → `422 ERR_VALIDATION_FAILED` with `errors[]` of `{ pointer, detail }`; `detail` never echoes the submitted value.
- **Amount codes (SR-3.1, SR-3.2, UC-05 1a):** when every issue sits on a money field marked in its contract and the submitted value there is a JSON string, the pipe returns that field's SRS code instead: `422 ERR_INVALID_DEPOSIT_AMOUNT` for `depositAmountInputSchema` (deposits, account opening deposit) and `422 ERR_INVALID_AMOUNT` for `transactionAmountInputSchema` (withdrawals, transfers, payments), with the catalog `detail` and no `errors[]`. A missing or non-string amount, or any other failing field or unknown key in the same body, gives `ERR_VALIDATION_FAILED` with every issue (the amount pointer included) in `errors[]`. Unmarked `moneyAmountInputSchema` fields (for example the step-up MFA payload) stay `ERR_VALIDATION_FAILED`.
- Every route declares `@ApiOperation({ summary })`, `@ApiResponse({ status, standardSchema })` for success, and its problem responses. `StandardSchemaSerializerInterceptor` + `@SerializeOptions({ schema })` enforce the response shape.
- Money fields are `z.string()` matching the ADR 0006 input pattern, and are parsed with `Money.parsePositiveAmount(value, code)` in the use case with the same code the contract marker declares (defense in depth). Never `z.number()` or `z.coerce` for money.
- Environment variables are validated with a Zod schema through `ConfigModule.forRoot({ validationSchema })`.

## Response Shape

- Single resource: bare object. Collection: `{ object: "list", data, page, pageSize, total, hasMore }` or cursor form `{ object: "list", data, nextCursor, hasMore }`.
- `pageSize` default 20, max 100. Cursors are opaque.
- Money in responses is a `toFixed(4)` decimal string. Timestamps are ISO 8601 UTC.

## Idempotency (ADR 0004)

| Operation                               | Mechanism                                      | Replay behavior                                                                                                               |
| :-------------------------------------- | :--------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------- |
| Deposit, withdrawal, transfer, payment  | `X-Idempotency-Key` UUID v4, `@Idempotent()`   | Same key + same hash → stored response + `Idempotent-Replayed: true`; different hash → `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` |
| Freeze/unfreeze, profile/config updates | `ETag` + `If-Match`                            | Missing `If-Match` → `428 ERR_PRECONDITION_REQUIRED`; stale version → `412 ERR_PRECONDITION_FAILED`                           |
| Login, password/MFA recovery            | Single-use tokens, OTP windows, Redis counters | No idempotency key; replay is blocked by token/OTP state                                                                      |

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
- The request id has exactly one source: `RequestContextMiddleware`, mounted with `app.use()` before every other middleware. It accepts an incoming `X-Request-Id` only if it matches `^[A-Za-z0-9._:-]{1,64}$` (the `varchar(64)` width of `audit_logs.request_id` and `login_logs.request_id`); otherwise it generates `req_<uuid v4>` (40 characters). It stores the id as the CLS id and sets the response header. pino-http `genReqId`, the pino `mixin`, and `ProblemDetailsFilter` read the CLS id and MUST NOT generate their own, so the header, the problem `requestId`, and every log line match.
- A rejected client value MAY be logged as `rejectedClientRequestId` (at most 64 characters) on the access-log line. It is never the correlation id, never echoed in a response, and never written to audit rows.
- Redact at the logger level, at any depth: `password`, `passwordHash`, `newPassword`, `oldPassword`, `confirmPassword`, `mfaSecret`, `otp`, `totp`, `resetToken`, `backupCodes`, `token`, `accessToken`, `refreshToken`, `secret`, `apiKey`, `privateKey`, `cardNumber`, `cvv`, `authorization`, `cookie`, `set-cookie`, `x-csrf-token`, `x-api-key`, `totpProvisioningUri` (ADR 0014), `staffVerificationReference`. Pino `*.field` matches one level only; list nested paths explicitly or use a recursive censor.
- Propagate `X-Request-Id` to outbound gateway and notification calls.

## OpenAPI & Generated Types

- `@nestjs/swagger` builds the document from the route schemas; Scalar renders it at `/docs` (development only).
- `pnpm --filter api openapi:export` writes the committed `docs/ui-ux/openapi.yaml` (S3-13) without needing PostgreSQL or Redis. `@workspace/api-types` is generated from it with `openapi-typescript`; never hand-edit.
- An API change MUST re-export `openapi.yaml` and regenerate `@workspace/api-types` in the same PR. CI fails on drift.
