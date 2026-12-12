# Frozen Canonical Error Catalog (`ERR_*`) & RFC 9457 Contract

**Team SIGMA — SCMP 401 (`S3-02` / `#20`)**
**Status:** Frozen Catalog (single source of truth for `shared-kernel/domain/errors/error-code.ts`, [ADR 0002](../adr/0002-error-model-and-error-codes.md), `docs/ui-ux/openapi.yaml`, and `S3-24` RTM tests)

Companion document: [`api_contract.md`](./api_contract.md).

---

## 1. RFC 9457 Problem Details Wire Format

Every `4xx` and `5xx` API response MUST be formatted by `ProblemDetailsFilter` with `Content-Type: application/problem+json` and `Cache-Control: no-store`:

```json
{
  "type": "https://bank.sigma.local/problems/ERR_VALIDATION_FAILED",
  "title": "Unprocessable Entity",
  "status": 422,
  "detail": "Request validation failed.",
  "instance": "/api/v1/transfers",
  "errorCode": "ERR_VALIDATION_FAILED",
  "requestId": "req_01JFD0K4X7Z9Q2M8N5P3R6T1V0",
  "timestamp": "2026-12-10T18:30:00.000Z",
  "errors": [
    {
      "pointer": "/amount",
      "detail": "Amount must be a positive decimal string with at most 2 decimal places."
    }
  ]
}
```

### Field Contract

| Field       | Type            | Required | Rules                                                                                             |
| :---------- | :-------------- | :------- | :------------------------------------------------------------------------------------------------ |
| `type`      | `string` (URI)  | Yes      | `https://bank.sigma.local/problems/<errorCode>` (stable identifier, not a dereferenceable URL)    |
| `title`     | `string`        | Yes      | Standard HTTP status reason phrase matching `status`                                              |
| `status`    | `integer`       | Yes      | HTTP status code from the frozen catalog tables below (never chosen ad hoc in controllers)        |
| `detail`    | `string`        | Yes      | Safe human-readable explanation; MUST NEVER leak SQL, stack traces, secrets, or account existence |
| `instance`  | `string`        | Yes      | Request path (without sensitive query parameters)                                                 |
| `errorCode` | `string`        | Yes      | One of the 41 frozen `ERR_*` codes below; never invent a local code                               |
| `requestId` | `string`        | Yes      | Identical to the `X-Request-Id` response header and Pino log correlation field                    |
| `timestamp` | `string` (ISO)  | Yes      | UTC ISO 8601 timestamp with milliseconds                                                          |
| `errors`    | `Array<object>` | Cond.    | Present **only** on `422 ERR_VALIDATION_FAILED`; items are `{ pointer, detail }` (ADR 0009)       |

### Validation Issue Item (`errors[]`)

- `pointer`: RFC 6901 JSON Pointer derived from the Zod issue path (e.g., `"/amount"`, `"/fromAccountId"`).
- `detail`: Safe constraint message; MUST NOT echo the submitted value.

### Throwing Boundaries ([ADR 0002](../adr/0002-error-model-and-error-codes.md))

- `domain/` and `application/` MUST throw `DomainError(ErrorCode.X, safeDetail)`.
- `app/` (guards, pipes, interceptors, middleware) and `presentation/` throw `ProblemException` for HTTP-protocol failures only.
- `infrastructure/` translates PostgreSQL SQLSTATE errors into `DomainError`: `55P03`, `40P01`, `40001` → `ERR_CONCURRENT_TX_CONFLICT`; `23505` on idempotency unique key → replay path (ADR 0004); any other failure inside a financial transaction → `ERR_TX_ROLLBACK`.
- Any unhandled exception maps to `500 ERR_INTERNAL` with a generic safe detail.

---

## 2. Authoritative SRS v2.1 Business Error Codes (23 Codes)

Every `ERR_*` identifier defined in [SRS v2.1](../software_requirements_specification.md) appears exactly once below:

| Error Code                        | HTTP  | Title                 | Safe `detail` Template                                                                | SRS / UC Trace                 | Rollback / Audit                               |
| :-------------------------------- | :---- | :-------------------- | :------------------------------------------------------------------------------------ | :----------------------------- | :--------------------------------------------- |
| `ERR_RECOVERY_TOKEN_INVALID`      | `400` | Bad Request           | Recovery token or backup code is invalid, expired, or exceeded retry limit.           | SR-1.3, SR-1.4, UC-08 (2a)     | Abort recovery; write security audit alert     |
| `ERR_INVALID_CREDENTIALS`         | `401` | Unauthorized          | Authentication failed. Verify your credentials and verification code.                 | SR-1.1, UC-01 (2a)             | Increment 5-min failure counter; audit         |
| `ERR_UNAUTHORIZED_ACCESS`         | `401` | Unauthorized          | Session is missing, expired, or has been revoked.                                     | SR-1.1, SR-3.3, UC-04 (1b)     | No state mutation                              |
| `ERR_ACCOUNT_FROZEN`              | `403` | Forbidden             | Account is frozen. Contact bank staff for compliance clearance.                       | SR-1.5, UC-01 (1a)             | Reject login; audit                            |
| `ERR_FORBIDDEN_RESOURCE`          | `403` | Forbidden             | You do not have permission to access the requested account.                           | SR-3.3, UC-04 (1a)             | Write security audit alert                     |
| `ERR_FORBIDDEN_ROLE`              | `403` | Forbidden             | Your role is not authorized to perform this administrative operation.                 | SR-4.1, UC-09 (1a)             | Write security audit alert                     |
| `ERR_ACCOUNT_STATE_INVALID`       | `409` | Conflict              | Account is not active and cannot process financial transactions.                      | SR-3 preamble                  | Rollback tx; write failure audit (separate tx) |
| `ERR_CONCURRENT_TX_CONFLICT`      | `409` | Conflict              | Transaction conflicted with a concurrent update. Retry with the same idempotency key. | SR-3.4, UC-06 (2d), ADR 0007   | Full rollback; client retries same key         |
| `ERR_DAILY_LIMIT_EXCEEDED`        | `422` | Unprocessable Entity  | Transaction exceeds the daily limit for this operation.                               | SR-3.1, SR-3.4, UC-03 (2b)     | Full rollback; write failure audit             |
| `ERR_INSUFFICIENT_FUNDS`          | `422` | Unprocessable Entity  | Available balance and overdraft limit are insufficient.                               | SR-2.2, SR-2.3, SR-3.1/3.4/3.5 | Full rollback; write failure audit             |
| `ERR_INVALID_AMOUNT`              | `422` | Unprocessable Entity  | Amount must be positive with at most 2 decimal places.                                | SR-3.1, SR-3.4, SR-3.5         | Reject before/within tx; zero balance change   |
| `ERR_INVALID_DEPOSIT_AMOUNT`      | `422` | Unprocessable Entity  | Deposit amount must be positive with at most 2 decimal places.                        | SR-3.2, UC-05 (1a)             | Reject; zero balance change                    |
| `ERR_INVALID_DESTINATION_ACCOUNT` | `422` | Unprocessable Entity  | Destination account is unavailable for transfers.                                     | SR-3.4, UC-06 (2b)             | Rollback tx; uniform message (no enumeration)  |
| `ERR_INVALID_MERCHANT`            | `422` | Unprocessable Entity  | Merchant or biller is not registered or is currently inactive.                        | SR-3.5, UC-07                  | Reject before hold; zero balance change        |
| `ERR_KYC_MANUAL_REVIEW_REQUIRED`  | `422` | Unprocessable Entity  | Risk evaluation requires manual staff KYC review before account creation.             | SR-2.1, DR-3, UC-02 (2a)       | Block auto-create; route to staff; audit       |
| `ERR_MIN_BALANCE_FLOOR`           | `422` | Unprocessable Entity  | Savings account requires an opening deposit of at least $100.00.                      | SR-2.3, UC-02 (4a)             | Reject creation; zero balance change           |
| `ERR_PAYMENT_DECLINED`            | `422` | Unprocessable Entity  | Payment was declined by the external payment gateway.                                 | SR-3.5, UC-07 (3a)             | Atomic compensating hold release; audit        |
| `ERR_RECOVERY_COOLDOWN_LIMIT`     | `422` | Unprocessable Entity  | Outbound transactions are capped at $200.00/day during the 24-hour MFA cooldown.      | SR-1.4, UC-08                  | Full rollback; write failure audit             |
| `ERR_RISK_THRESHOLD_EXCEEDED`     | `422` | Unprocessable Entity  | Trust tier is not eligible for a Current Account with overdraft privileges.           | SR-2.1, UC-02 (3a)             | Reject Current Account creation; audit         |
| `ERR_SELF_TRANSFER_NOT_ALLOWED`   | `422` | Unprocessable Entity  | Source and destination accounts must be different.                                    | SR-3.4, UC-06 (2a)             | Reject before opening DB transaction           |
| `ERR_ACCOUNT_LOCKED`              | `423` | Locked                | Account is temporarily locked for 15 minutes after repeated failed attempts.          | SR-1.2, UC-01 (2b)             | Lock 15m; notify customer; write audit         |
| `ERR_TX_ROLLBACK`                 | `500` | Internal Server Error | Transaction could not be completed and was safely rolled back.                        | SR-3.2, UC-05 (2b), ADR 0007   | Full rollback; write failure audit             |
| `ERR_PAYMENT_GATEWAY_TIMEOUT`     | `504` | Gateway Timeout       | External payment gateway did not respond in time; any pending hold has been released. | SR-3.5, UC-07 (3a), NFR Safety | Atomic compensating hold release; audit        |

---

## 3. Protocol & Infrastructure Error Codes (15 Codes, [ADR 0002](../adr/0002-error-model-and-error-codes.md))

These HTTP-protocol codes are thrown by `app/` guards, interceptors, pipes, or `presentation/` as `ProblemException` (or synthesized by `ProblemDetailsFilter` for Express/`body-parser`/NestJS HTTP framing errors and `ERR_INTERNAL`):

| Error Code                         | HTTP  | Title                  | Safe `detail` Template                                                  | Protocol / Standard Reference                      |
| :--------------------------------- | :---- | :--------------------- | :---------------------------------------------------------------------- | :------------------------------------------------- |
| `ERR_BAD_REQUEST`                  | `400` | Bad Request            | Malformed request syntax or unreadable request payload.                 | RFC 9110 §15.5.1 (malformed JSON / framing error)  |
| `ERR_IDEMPOTENCY_KEY_INVALID`      | `400` | Bad Request            | Header X-Idempotency-Key is required and must be a valid UUID v4.       | SR-3 preamble, ADR 0004                            |
| `ERR_CSRF_INVALID`                 | `403` | Forbidden              | CSRF verification failed.                                               | OWASP ASVS, Rule 02                                |
| `ERR_NOT_FOUND`                    | `404` | Not Found              | Requested resource was not found.                                       | RFC 9110 §15.5.5                                   |
| `ERR_METHOD_NOT_ALLOWED`           | `405` | Method Not Allowed     | HTTP method is not allowed for this endpoint.                           | RFC 9110 §15.5.6 (preserves `Allow` header)        |
| `ERR_CONFLICT`                     | `409` | Conflict               | Request conflicts with the current state of the resource.               | RFC 9110 §15.5.10 (generic non-ledger conflict)    |
| `ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` | `409` | Conflict               | X-Idempotency-Key was previously used with a different request payload. | `AGENTS.md` §4, ADR 0004                           |
| `ERR_PRECONDITION_FAILED`          | `412` | Precondition Failed    | Resource version does not match If-Match header; refresh and retry.     | RFC 9110 §13.1.1, Rule 02                          |
| `ERR_PAYLOAD_TOO_LARGE`            | `413` | Payload Too Large      | Request payload exceeds the maximum allowed size.                       | RFC 9110 §15.5.14 (`entity.too.large`)             |
| `ERR_UNSUPPORTED_MEDIA_TYPE`       | `415` | Unsupported Media Type | Unsupported media type.                                                 | RFC 9110 §15.5.16 (`encoding/charset.unsupported`) |
| `ERR_INVALID_DATE_RANGE`           | `422` | Unprocessable Entity   | Report start date must be earlier than or equal to end date.            | SR-4.2, `api-conventions.md` §8                    |
| `ERR_VALIDATION_FAILED`            | `422` | Unprocessable Entity   | Request validation failed.                                              | ADR 0009 (`errors[]` included)                     |
| `ERR_PRECONDITION_REQUIRED`        | `428` | Precondition Required  | Header If-Match with a strong ETag is required for this mutation.       | RFC 6585 §3, Rule 02                               |
| `ERR_RATE_LIMITED`                 | `429` | Too Many Requests      | Rate limit exceeded. Retry after the duration specified in Retry-After. | RFC 6585 §4, SAS §4.3                              |
| `ERR_INTERNAL`                     | `500` | Internal Server Error  | An unexpected error occurred. Quote requestId when contacting support.  | ADR 0002 (catch-all; never leaks trace)            |

---

## 4. SRS-Implied Extension Codes (3 Approved Codes)

These three codes cover mandatory SRS rules that have no explicit `ERR_*` identifier in SRS v2.1 and cannot cleanly reuse another code without losing machine-readable semantics:

| Error Code                       | HTTP  | Title                | Safe `detail` Template                                                              | Justification & SRS Trace                                                                                                                                                                                                                                                |
| :------------------------------- | :---- | :------------------- | :---------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ERR_STEP_UP_MFA_REQUIRED`       | `403` | Forbidden            | Step-up MFA verification is required before executing this high-value operation.    | `SR-3.4` (`> $2,500` transfers), `SR-1.5` (user unlock), `SR-1.4` (staff KYC MFA recovery reference), `SR-4.4` (account freeze), `SR-1.3`, & [ADR 0013](../adr/0013-separation-of-duties-admin-auditor.md); `403` triggers the SPA step-up modal instead of `401` logout |
| `ERR_PASSWORD_REUSE_NOT_ALLOWED` | `422` | Unprocessable Entity | New password cannot match any of your last 5 passwords.                             | `SR-1.3` password-history rule; distinct from invalid recovery token (`ERR_RECOVERY_TOKEN_INVALID`)                                                                                                                                                                      |
| `ERR_DEPOSIT_CEILING_EXCEEDED`   | `422` | Unprocessable Entity | Deposits exceeding $50,000.00 require staff verification and AML compliance review. | `SR-3.2` single-deposit ceiling (Rule 06 Open Q2); writes separate AML audit event while rejecting atomically                                                                                                                                                            |

---

## 5. Reconciliation & Change-Control Notes

1. **SRS v2.1 code count reconciliation:** GitHub issue `#20` originally referred to "14 `ERR_*` codes matching SRS v2.0". SRS v2.1 actually specifies **23** unique `ERR_*` codes. Combined with the **15** ADR 0002 protocol codes (10 original S3-02 protocol codes + 5 RFC 9110 framing/method/conflict/payload/media codes added via `#107`) and **3** approved SRS-implied extension codes, this frozen catalog contains **41** canonical codes.
2. **Milestone 3 brief `'ERR_INVALID_MFA'` mapping:** The Milestone 3 assignment brief mentions `'ERR_INVALID_MFA'` as an illustrative UI banner example. Per OWASP ASVS and Rule 06 (Open Q4), invalid TOTP submissions MUST return `401 ERR_INVALID_CREDENTIALS` so attackers cannot distinguish a bad password from a bad TOTP code. Wireframes and UI error banners SHOULD reference `ERR_INVALID_CREDENTIALS`.
3. **Failure audit atomicity:** When a financial transaction fails and rolls back, zero balance changes, zero journal rows, zero idempotency rows, and zero outbox rows from the rolled-back transaction persist. The failure audit event is written in a separate transaction after rollback ([Rule 06](../../.agents/rules/06-banking-invariants-and-error-codes.md)).
4. **Strict change control:** No engineer or AI agent MAY invent a new `ERR_*` string in code, OpenAPI, or tests. Adding or modifying any code requires a PR approved by the ScrumMaster or a System Architect updating this file, [ADR 0002](../adr/0002-error-model-and-error-codes.md), [Rule 06](../../.agents/rules/06-banking-invariants-and-error-codes.md), and `shared-kernel/domain/errors/error-code.ts` together.
