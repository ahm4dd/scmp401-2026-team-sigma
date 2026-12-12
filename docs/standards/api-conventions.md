# API Conventions, RFC 9457 Errors, Durability & Observability

**Team SIGMA — SCMP 401**
_Adapted from `oNo500/nestjs-boilerplate` and hardened for the banking SRS._

This is the HTTP contract exposed by `src/apps/api`. Every rule here is enforced by code (guards, interceptors, filters, decorators), not just convention.

---

## 1. URLs, Versioning & Documentation

- Global business prefix: **`/api/v1`**.
- Operational endpoints: `/health`, `/.well-known/*` (excluded from the prefix).
- API docs: `/docs` (Scalar API reference), `/openapi.json` and `/openapi.yaml` (raw document) — served only when `NODE_ENV !== 'production'`. There is no Swagger UI route (ADR 0009).
- Resource names: plural, lowercase, kebab-case.
  - `/api/v1/accounts/me`
  - `/api/v1/transfers`
  - `/api/v1/transactions/history`
  - `/api/v1/admin/accounts/:id/status`
- Sub-resources use nested paths: `POST /api/v1/accounts/:id/freeze`, not `/accounts/freeze/:id`.
- Methods: `GET` read, `POST` create/action, `PATCH` partial update, `PUT` rare full replacement, `DELETE` remove.

No ad-hoc URL versioning. Breaking changes require a coordinated OpenAPI/type regeneration and a migration note.

---

## 2. Response Envelope

Follow the boilerplate's Google API Design style.

### Single resource — bare object

```json
{
  "id": "acc_123",
  "accountNumber": "SIGMA-000001",
  "balance": "1250.0000",
  "availableBalance": "1750.0000",
  "status": "ACTIVE"
}
```

### Collection — `{ object: "list", data, ... }`

```json
{
  "object": "list",
  "data": [],
  "page": 1,
  "pageSize": 20,
  "total": 137,
  "hasMore": true
}
```

Cursor pagination is allowed for append-only collections:

```json
{
  "object": "list",
  "data": [],
  "nextCursor": "eyJpZCI6Li4ufQ",
  "hasMore": true
}
```

Cursors are opaque base64 strings. Never parse them client-side.

Use `@UseEnvelope()` only for streaming, file downloads, or third-party webhook responses.

---

## 3. Errors: RFC 9457 Problem Details

All `4xx`/`5xx` responses use `Content-Type: application/problem+json`, produced by `ProblemDetailsFilter` (frozen catalog: [`../ui-ux/error_catalog.md`](../ui-ux/error_catalog.md); shared contract: [`../ui-ux/api_contract.md`](../ui-ux/api_contract.md)):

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

Field meanings:

- `type` — stable URI identifier for the error class (not a live URL).
- `title` — short human-readable class name.
- `status` — HTTP status code.
- `instance` — request URI.
- `errorCode` — one of the 41 frozen `ERR_*` codes in [`../ui-ux/error_catalog.md`](../ui-ux/error_catalog.md) and [ADR 0002](../adr/0002-error-model-and-error-codes.md) (`S3-02` / `#20`, `#107`).
- `detail` — safe explanation; never SQL, stack traces, or account-existence leaks.
- `requestId` — matches the `X-Request-Id` response header and logs.
- `errors[]` — only for `422 ERR_VALIDATION_FAILED`; each item is `{ pointer, detail }` where `pointer` is an RFC 6901 JSON Pointer and `detail` never echoes the submitted value.

The frozen catalog in [`../ui-ux/error_catalog.md`](../ui-ux/error_catalog.md) is the single source of error codes. Do not invent `ERR_*` strings anywhere.

Who throws what:

- `domain/` and `application/` throw `DomainError(ErrorCode.X, safeDetail)` for customer and business-rule failures — a plain error class with no framework import. Unreachable programmer assertions and database-corruption guards (e.g., `Money.fromDb`, `Money.dividedBy('0')`, `version < 1`, empty internal IDs/`requestId`, negative stored `ead`) throw `RangeError`/`TypeError` with sanitized messages that never interpolate raw inputs or DB payloads (`ProblemDetailsFilter` maps these to `500 ERR_INTERNAL`).
- `app/` guards, pipes, interceptors, and `presentation/` throw `ProblemException` for HTTP-protocol failures only (validation, idempotency header, preconditions, CSRF, rate limits).
- `ProblemDetailsFilter` maps both, plus unknown errors (`500 ERR_INTERNAL`, generic detail), using the status map in `error-code.ts`. Error responses carry `Cache-Control: no-store`.

---

## 4. Request and Response Validation

Shapes are Zod schemas in `@workspace/contracts`, shared with the web app ([ADR 0009](../adr/0009-zod-contracts-and-openapi.md)). `class-validator`, `class-transformer`, and `ValidationPipe` are not used.

```ts
// src/packages/contracts/src/transfers/create-transfer.schema.ts
import { z } from 'zod'

import { transactionAmountInputSchema } from '@/common/money.schema.js'

export const createTransferRequestSchema = z.strictObject({
  fromAccountId: z.uuid(),
  toAccountId: z.uuid(),
  amount: transactionAmountInputSchema.meta({
    description: 'Up to 2 decimal places',
    examples: ['250.00'],
  }),
})
export type CreateTransferRequest = z.infer<typeof createTransferRequestSchema>
```

```ts
// src/apps/api/src/modules/transfers/presentation/controllers/transfers.controller.ts
@Post()
@ApiOperation({ summary: 'Transfer funds between two accounts' })
@ApiResponse({ status: 201, standardSchema: transferResultSchema })
@SerializeOptions({ schema: transferResultSchema })
create(@Body({ schema: createTransferRequestSchema }) body: CreateTransferRequest) { ... }
```

- A global `StandardSchemaValidationPipe({ errorHttpStatusCode: 422, exceptionFactory })` turns issues into `422 ERR_VALIDATION_FAILED` with `errors[]` (`pointer` per RFC 6901, `detail` without the submitted value).
- Amount fields carry their SRS code in the contract: `depositAmountInputSchema` (deposits and the account opening deposit) maps to `422 ERR_INVALID_DEPOSIT_AMOUNT`, `transactionAmountInputSchema` (withdrawals, transfers, payments) to `422 ERR_INVALID_AMOUNT` (SR-3.1, SR-3.2, UC-05 1a). The marker lives in a private Zod registry (`invalidAmountErrorRegistry`), so it never reaches OpenAPI, and the regex `pattern` stays in the schema.
- Precedence: the pipe returns the amount code, with the catalog `detail` and no `errors[]`, only when **every** issue is on a marked amount field whose submitted value is a JSON string. A missing or non-string amount, or any other failing field or unknown key, gives `ERR_VALIDATION_FAILED` with every issue (the amount pointer included) in `errors[]`. Unmarked `moneyAmountInputSchema` fields stay `ERR_VALIDATION_FAILED`.
- Request bodies use `z.strictObject` (unknown keys rejected); response schemas use `z.object` (unknown keys stripped by `StandardSchemaSerializerInterceptor`).
- Money is `z.string()` with at most two decimal places, never `z.number()`; the use case parses it with `Money.parsePositiveAmount(value, code)`, passing the same code the contract marker declares, and the database stores `numeric(19,4)`.
- Describe fields with `.meta({ description, examples })` so they appear in the OpenAPI document.

---

## 5. Authentication, Sessions & RBAC

### Token transport

- JWT access token in an `HttpOnly; Secure; SameSite=Strict; Path=/` cookie.
- 15-minute idle TTL, **enforced server-side**: a Redis session keyed by the token's JTI with a 15-minute TTL that is refreshed on every authenticated request. A JWT `exp` alone cannot express an idle timeout. S3-14 sets the absolute lifetime.
- Refresh flow, if used, rotates tokens and stores a hashed refresh token server-side.
- No tokens in `localStorage`, `sessionStorage`, query strings, or response bodies.
- Redis JTI revocation list checked on every authenticated request.
- Revoke all sessions on logout, password reset (`SR-1.3`), MFA reset, and account freeze/unfreeze (`SR-4.4`).

### CSRF

Cookie-authenticated unsafe methods require CSRF protection (double-submit token or equivalent). `SameSite=Strict` is necessary but not sufficient. The SPA reads the CSRF token from a non-HttpOnly cookie or response header and echoes it in `X-CSRF-Token`. Invalid CSRF → `403 ERR_CSRF_INVALID`.

### Roles

- `CUSTOMER`
- `BANK_STAFF`
- `ADMIN_AUDITOR`

Use `@Roles(...)` + `RolesGuard`. Every endpoint is protected by default; opt out with `@Public()`. Customers must never reach reporting, export, or account-freeze endpoints (`403 ERR_FORBIDDEN_ROLE`).

### Step-up MFA

Transfers above `$2,500` and recovery-sensitive actions require a fresh step-up proof. A boolean request field is not sufficient; use a short-lived, server-verified step-up token/challenge.

---

## 6. Idempotency

Required for deposits, withdrawals, transfers, and payments.

```http
POST /api/v1/transfers
X-Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000
Content-Type: application/json
```

Rules ([ADR 0004](../adr/0004-idempotency-processing.md)):

1. Routes opt in with `@Idempotent()`. The key must be a UUID v4. Missing/malformed → `400 ERR_IDEMPOTENCY_KEY_INVALID`.
2. The `IdempotencyInterceptor` computes `SHA-256(method + "\n" + routePath + "\n" + canonicalJson(body))`, where `canonicalJson` is RFC 8785 (JCS) from a maintained library. `JSON.stringify` is not canonical and must not be used.
3. The interceptor looks up a **committed**, unexpired record for `(user_id, method, path, idempotency_key)`:
   - same hash → replay the stored status/body and add `Idempotent-Replayed: true`;
   - different hash → `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` (frozen by S3-02; see [`../ui-ux/error_catalog.md`](../ui-ux/error_catalog.md)).
4. Otherwise the use case inserts `(user_id, method, path, idempotency_key, request_hash, response_status, response_body, expires_at)` into `ledger_schema` **inside the financial transaction**, through the `IdempotencyStore` port.
5. The unique constraint on `(user_id, method, path, idempotency_key)` is the arbiter. A concurrent duplicate waits on the first transaction, then fails with SQLSTATE `23505`; the interceptor re-reads the committed row and applies rule 3.
6. Window: 24 hours. A scheduled job deletes expired rows.

Redis may cache committed responses, but the database row is the source of truth.

---

## 7. Optimistic Locking: `ETag` / `If-Match`

For non-ledger mutations (admin freeze/unfreeze, profile/settings):

1. `GET` returns a **strong** `ETag: "v<version>"`.
2. `PATCH`/mutation requires `If-Match: "v<expectedVersion>"`. RFC 9110 requires strong comparison for `If-Match`, so do not use the weak `W/` prefix.
3. Update with `WHERE id = :id AND version = :expectedVersion`.
4. Zero rows matched → `412 ERR_PRECONDITION_FAILED`.
5. Missing `If-Match` → `428 ERR_PRECONDITION_REQUIRED`.
6. Success returns the new `ETag`.

Business-set ETags from versioned aggregates are preserved; `If-None-Match` supports `304 Not Modified`.

---

## 8. Pagination and Queries

- `page` — 1-based, offset mode.
- `pageSize` — default 20, max 100.
- `cursor` — opaque, cursor mode for large/append-only collections.
- Each module owns its query schema (`status`, `from`, `to`, `sort`, `q`, ...) in `@workspace/contracts`, bound with `@Query({ schema })`. Describe every filter with `.meta({ description })`.
- Report date ranges that are invalid → `422 ERR_INVALID_DATE_RANGE`.

---

## 9. OpenAPI and Generated Types

The contract is committed at `docs/ui-ux/openapi.yaml`.

Recommended workflow:

1. Zod schemas in `@workspace/contracts` plus `@ApiOperation`/`@ApiResponse` on controllers define the API.
2. `pnpm --filter api openapi:export` writes `docs/ui-ux/openapi.yaml` (no database or Redis needed).
3. `@workspace/api-types` runs `openapi-typescript` against the committed file.
4. The CI `contract` job re-exports the document, regenerates the types, and fails on any diff.

```bash
pnpm openapi:export
pnpm api:types
```

Never hand-write request/response types in `src/apps/web`. Import `components['schemas'][...]` from `@workspace/api-types`, or the schema and its inferred type from `@workspace/contracts`.

---

## 10. Logging, Correlation & PII

- `RequestContextMiddleware` is the single source of the request id. `configureApp()` mounts it with `app.use()` before every other middleware (body-parser, helmet, CORS, docs, and nestjs-pino), so it covers every path.
  - An incoming `X-Request-Id` is accepted only if it matches `^[A-Za-z0-9._:-]{1,64}$`. The limit is the `varchar(64)` width of `audit_logs.request_id` and `login_logs.request_id`: an unbounded client id would fail every audit append retry. Anything else is replaced by a generated `req_<uuid v4>` (40 characters).
  - The id is stored once as the nestjs-cls id (`AsyncLocalStorage`) and set as the `X-Request-Id` response header. pino-http `genReqId`, the pino `mixin`, and `ProblemDetailsFilter` read it; none of them generate one. The header, the problem `requestId`, and every log line of the request therefore carry the same value, including errors raised before the controller.
  - A rejected client value may appear as `rejectedClientRequestId` (at most 64 characters) on the access-log line only. It is never the correlation id, never echoed in a response, and never written to audit rows.
- `nestjs-pino` emits structured JSON; HTTP logging is allowlisted to `/api/*`.
- Redact at the logger level, at any depth: `password`, `passwordHash`, `newPassword`, `oldPassword`, `confirmPassword`, `mfaSecret`, `otp`, `totp`, `resetToken`, `backupCodes`, `token`, `accessToken`, `refreshToken`, `secret`, `apiKey`, `privateKey`, `cardNumber`, `cvv`, `authorization`, `cookie`, `set-cookie`, `x-csrf-token`, `x-api-key`, `totpProvisioningUri` (ADR 0014), `staffVerificationReference`. Pino's `*.field` paths match one level only, so list nested paths or use a recursive censor.
- Propagate `requestId` to outbound gateway calls.
- Never log raw request bodies for auth, recovery, or payment endpoints.

---

## 11. Audit and Domain Events

Write operations emit domain events. The transactional outbox persists the event in the same transaction as the financial mutation, then the worker appends a SHA-256 hash-chained audit entry.

Audit shape:

```ts
{
  action: 'transfer.completed' | 'auth.login' | 'account.frozen',
  actorId?: string,
  role?: 'CUSTOMER' | 'BANK_STAFF' | 'ADMIN_AUDITOR',
  accountId?: string,
  resourceType?: string,
  resourceId?: string,
  before?: object,
  after?: object,
  amount?: string,
  outcome: 'SUCCESS' | 'FAILURE',
  requestId: string,
  occurredAt: Date
}
```

Never update or delete audit rows. The runtime role `sigma_app` has `INSERT`/`SELECT` only on audit tables; `UPDATE`, `DELETE`, and `TRUNCATE` are revoked ([ADR 0003](../adr/0003-database-roles-and-schema-isolation.md)).

---

## 12. Quick Reference

- New list endpoint → `OffsetListResponseDto` / `CursorListResponseDto`; envelope handled by the interceptor.
- New business failure → pick an existing code from [`../ui-ux/error_catalog.md`](../ui-ux/error_catalog.md) / ADR 0002, throw `DomainError`, let the filter format it. Never invent a local code.
- New retryable financial mutation → `@Idempotent()` + in-transaction idempotency row + canonical payload hash.
- New versioned resource → aggregate `version`, `ETag`, `If-Match`.
- New audited action → outbox event via `OutboxWriter` in the same transaction; the worker appends the audit entry (ADR 0005).
- New role → update the PostgreSQL enum and generated types; do not hand-write role strings.
- New endpoint → add OpenAPI decorators and regenerate `@workspace/api-types`.
