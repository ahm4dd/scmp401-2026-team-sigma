# Frozen API Contract & Shared JSON Specification

**Team SIGMA — SCMP 401 (`S3-02` / `#20`)**
**Status:** Frozen Contract (authoritative for `S3-11`, `S3-13`, `S3-19`, backend modules, web SPA, and `S3-24` RTM suites)

This document freezes the shared REST API paths, JSON field names, PostgreSQL column mappings, headers, authentication transport, pagination envelopes, money/date formatting, and resolved policy decisions derived from [SRS v2.1](../software_requirements_specification.md) and [ADRs 0002–0009](../adr/README.md). The companion error-code specification lives in [`error_catalog.md`](./error_catalog.md).

> **v1.1 amendments (proposed, Sprint 4):** [ADR 0016](../adr/0016-read-model-and-reporting-contract-v1-1.md) adds an offset mode, sort, filters, fields and analytics endpoints to the read side. [ADR 0017](../adr/0017-masked-payee-resolution-and-beneficiaries.md) adds masked payee resolution and saved beneficiaries. Both are additive: every v1 request and response below stays valid. Each section is updated as its endpoint lands (S4-03, S4-05, S4-08, S4-11).

---

## 1. Precedence & Downstream Contract Ownership

When documents disagree, [Rule 00](../../.agents/rules/00-constitution.md) applies: SRS v2.1 → Accepted ADRs → Agent Rules → Engineering Standards → Milestone 2 SAS.

| Deliverable                        | Owner Issue | Relationship to This Contract                                                                   |
| :--------------------------------- | :---------- | :---------------------------------------------------------------------------------------------- |
| `docs/ui-ux/api_contract.md`       | `S3-02` #20 | Freezes paths, field names, headers, auth, envelopes, and resolved SRS questions                |
| `docs/ui-ux/error_catalog.md`      | `S3-02` #20 | Freezes the 41 canonical `ERR_*` codes, HTTP statuses, and RFC 9457 shape                       |
| `docs/database/schema.sql`         | `S3-11` #29 | Implements PostgreSQL `snake_case` columns, five schemas, roles, constraints, and seeds         |
| `docs/ui-ux/openapi.yaml`          | `S3-13` #31 | Formal OpenAPI spec matching every route, schema, and error response frozen here                |
| `@workspace/contracts` & scaffold  | `S3-19` #32 | Implements Zod 4 request/response schemas and `ErrorCode` map directly from these frozen tables |
| `@workspace/api-types` (generated) | `S3-13` #31 | Generated via `openapi-typescript` from `docs/ui-ux/openapi.yaml`; never hand-edited            |

---

## 2. Global Wire Conventions

### 2.1 Versioning & Media Types

- Every business endpoint lives under **`/api/v1/...`**.
- Operational endpoints (`/health`, `/health/ready`, `/docs`, `/openapi.json`, `/openapi.yaml`, `/.well-known/*`) are excluded from `/api/v1`.
- Documentation endpoints (`/docs`, `/openapi.json`, `/openapi.yaml`) MUST only be mounted when `NODE_ENV !== 'production'` ([ADR 0009](../adr/0009-zod-contracts-and-openapi.md)).
- Content types:
  - Success JSON: `application/json; charset=utf-8`
  - Error responses (`4xx` / `5xx`): `application/problem+json` with `Cache-Control: no-store` ([`error_catalog.md`](./error_catalog.md))
  - Signed report exports (`SR-4.2`, `SR-4.3`): `text/csv; charset=utf-8` or `application/pdf` with `X-Content-SHA256: <hex-sha256>`

### 2.2 Naming, Strict Validation & Primitive Formats

- **Casing boundary:** JSON request/response fields use **`camelCase`**. PostgreSQL tables and columns use **`snake_case`**. Section 6 defines the exact 1:1 mapping so `S3-11` and `S3-13` cannot drift.
- **Strict validation:** Request bodies use `z.strictObject(...)` (unknown keys rejected with `422 ERR_VALIDATION_FAILED`). Response payloads use `z.object(...)` enforced by `StandardSchemaSerializerInterceptor` so internal columns never leak ([ADR 0009](../adr/0009-zod-contracts-and-openapi.md)).
- **Identifiers:** UUID v4 strings (`xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx`).
- **Timestamps:** ISO 8601 UTC strings with millisecond precision (`2026-12-10T18:30:00.000Z`), stored as PostgreSQL `timestamp with time zone`.
- **Money (`DR-1`, [ADR 0006](../adr/0006-money-arithmetic.md)):**
  - Never represented as a JSON `number`.
  - **API input amounts:** decimal string matching `/^(0|[1-9]\d{0,14})(\.\d{1,2})?$/` with value `> 0` (at most 2 decimal places, no sign, no exponent). More than 2 decimal places or non-positive values MUST be rejected (`ERR_INVALID_AMOUNT` or `ERR_INVALID_DEPOSIT_AMOUNT`).
  - **API output amounts & balances:** decimal string formatted with exactly 4 decimal places (`toFixed(4)`, e.g., `"1250.0000"`, `"-200.0000"`), matching PostgreSQL `numeric(19,4)`.
  - **Currency:** single-currency `"USD"` (ISO 4217).

---

## 3. Authentication, Sessions, CSRF & Headers

### 3.1 Session & CSRF Transport

Team SIGMA enforces cookie-based authentication rather than browser-managed Bearer headers to mitigate XSS token theft (`AGENTS.md` §4, [Rule 02](../../.agents/rules/02-api-rfc9457-and-durability.md)):

- **Access token cookie:** `sigma_session=<jwt>; HttpOnly; Secure; SameSite=Strict; Path=/`. Never returned in response bodies, query strings, or stored in `localStorage`/`sessionStorage`.
- **Server-enforced idle session (`SR-1.1`):** Redis session keyed by token `jti` with a **15-minute sliding idle TTL** refreshed on every authenticated request, plus an **8-hour absolute maximum lifetime** (OWASP ASVS 4.0 Level 2 default for `S3-14`).
- **Immediate revocation:** Logout, password reset (`SR-1.3`), MFA recovery (`SR-1.4`), and account freeze/unfreeze (`SR-4.4`) immediately delete/revoke active `jti` entries in Redis.
- **CSRF protection:** Double-submit cookie (`sigma_csrf=<random>; Secure; SameSite=Strict; Path=/`, readable by the SPA) echoed in `X-CSRF-Token` on every unsafe (`POST`, `PATCH`, `PUT`, `DELETE`) cookie-authenticated route. Mismatch or missing header → `403 ERR_CSRF_INVALID`.
- **Step-up MFA (`SR-1.5`, `SR-3.4`, `SR-4.4`, `SR-1.3`, [ADR 0013](../adr/0013-separation-of-duties-admin-auditor.md)):** Transfers `> $2,500.00` (`TRANSFER`), administrative account freezes (`ACCOUNT_FREEZE`), staff-verified user unlocks (`ACCOUNT_UNLOCK`), and staff KYC MFA recovery references (`MFA_RECOVERY_REFERENCE`, `SR-1.4`) require a short-lived (5-minute, single-use), server-verified step-up token obtained via `POST /api/v1/auth/mfa/step-up`, bound in Redis to `(userId, action, payloadHash)`, and sent in `X-Step-Up-Token`. Missing or invalid proof → `403 ERR_STEP_UP_MFA_REQUIRED`.
- **Default-deny RBAC (`SR-4.1`):** Every `/api/v1/*` route requires authentication unless explicitly decorated with `@Public()`. Roles are `CUSTOMER`, `BANK_STAFF`, and `ADMIN_AUDITOR`.

> **Milestone 3 brief alignment note:** The course assignment brief illustrates `Authorization: Bearer JWT` as a generic REST example. Team SIGMA intentionally supersedes Bearer transport with `HttpOnly; Secure; SameSite=Strict` cookies + `X-CSRF-Token` + Redis JTI revocation per OWASP ASVS Level 2, SRS `SR-1.1`/`SR-1.3`/`SR-4.4`, and `AGENTS.md` §4.

### 3.2 Request & Response Headers

| Header                | Direction | Required On                                                                                                      | Format / Semantics                                                                    |
| :-------------------- | :-------- | :--------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------ |
| `X-Request-Id`        | Both      | All requests (generated if absent); all resp                                                                     | Correlation ID propagated in `AsyncLocalStorage`, logs, outbound calls, and RFC 9457  |
| `X-Idempotency-Key`   | Request   | All `@Idempotent()` financial mutations                                                                          | UUID v4; 24 h window; unique on `(user_id, method, path, idempotency_key)` (ADR 0004) |
| `X-CSRF-Token`        | Request   | Unsafe cookie-authenticated routes                                                                               | Must match `sigma_csrf` cookie (`403 ERR_CSRF_INVALID`)                               |
| `X-Step-Up-Token`     | Request   | Transfers `> $2,500.00` (`SR-3.4`), account freeze (`SR-4.4`), unlock (`SR-1.5`), staff KYC reference (`SR-1.4`) | Single-use 5-min proof from `/auth/mfa/step-up` (`403 ERR_STEP_UP_MFA_REQUIRED`)      |
| `If-Match`            | Request   | Non-ledger state mutations (freeze/unfreeze)                                                                     | Strong ETag `"v<version>"` (`428` if missing, `412` if stale)                         |
| `If-None-Match`       | Request   | Optional on `GET` of versioned resources                                                                         | Strong ETag `"v<version>"`; returns `304 Not Modified` when unchanged                 |
| `ETag`                | Response  | `GET` & mutations on versioned resources                                                                         | Strong tag `"v<version>"` (never weak `W/` prefix; RFC 9110 §13.1.1)                  |
| `Idempotent-Replayed` | Response  | Replayed `@Idempotent()` requests                                                                                | Literal `"true"` when returning a stored committed response                           |
| `Cache-Control`       | Response  | Error responses & sensitive financial reads                                                                      | `no-store`                                                                            |
| `Retry-After`         | Response  | `429 ERR_RATE_LIMITED`, `423` lockout                                                                            | Seconds until retry is permitted                                                      |
| `X-Content-SHA256`    | Response  | CSV / PDF report exports (`SR-4.2`, `SR-4.3`)                                                                    | Hex-encoded SHA-256 integrity checksum of the exported payload                        |

An incoming `X-Request-Id` is accepted only if it matches `^[A-Za-z0-9._:-]{1,64}$` (it is stored in `request_id varchar(64)`); otherwise the server replaces it with a generated `req_<uuid v4>`. The response header, the problem `requestId`, and the logs always carry the value the server kept.

---

## 4. Durability, Idempotency & Optimistic Locking

1. **Financial mutations (`@Idempotent()`, [ADR 0004](../adr/0004-idempotency-processing.md)):** Applies to deposits, withdrawals, transfers, and bill/merchant payments.
   - Missing or non-UUID-v4 `X-Idempotency-Key` → `400 ERR_IDEMPOTENCY_KEY_INVALID`.
   - Canonical request hash: `SHA-256(method + "\n" + routePath + "\n" + canonicalJson(body))` using RFC 8785 (JCS via `canonicalize`).
   - Committed row found with same hash → return stored HTTP status and body with `Idempotent-Replayed: true`.
   - Committed row found with different hash → `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`.
   - New execution inserts the idempotency row inside the same `READ COMMITTED` ledger transaction (`SET LOCAL lock_timeout`, ascending Account ID `SELECT ... FOR UPDATE`, balance update, double-entry journal, `outbox_events`, [ADR 0007](../adr/0007-concurrency-control-for-ledger-writes.md)).
2. **Non-ledger mutations (`ETag` / `If-Match`):** Applies to account freeze/unfreeze and configuration updates. Updates run `WHERE id = :id AND version = :expected`, incrementing `version` and returning the new strong `ETag`.

---

## 5. Response Envelopes & Pagination

### Single Resource (Bare Object)

```json
{
  "accountId": "550e8400-e29b-41d4-a716-446655440000",
  "accountNumber": "SIGMA-000001",
  "accountType": "CURRENT",
  "accountStatus": "ACTIVE",
  "currency": "USD",
  "balance": "1250.0000",
  "availableBalance": "1750.0000",
  "overdraftLimit": "500.0000",
  "minBalanceFloor": "0.0000",
  "interestRate": "0.0000",
  "trustTier": "LOW",
  "version": 4,
  "createdAt": "2026-12-01T10:00:00.000Z",
  "updatedAt": "2026-12-10T18:00:00.000Z"
}
```

### Offset-Paginated Collection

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

- Query params: `page` (integer `>= 1`, default `1`), `pageSize` (integer `1..100`, default `20`).

### Cursor-Paginated Collection (Append-Only Ledgers & Audit Logs)

```json
{
  "object": "list",
  "data": [],
  "nextCursor": "eyJpZCI6IjU1MGU4NDAwIn0",
  "hasMore": true
}
```

- Query params: `cursor` (opaque base64url string, never parsed client-side), `pageSize` (integer `1..100`, default `20`).
- Date filters `from` and `to` (ISO 8601 UTC): `from > to` → `422 ERR_INVALID_DATE_RANGE`.
- **v1.1 ([ADR 0016](../adr/0016-read-model-and-reporting-contract-v1-1.md)):** history, the cross-account ledger and security audit also accept offset mode (`page` instead of `cursor`, never both). Offset mode returns the offset envelope with `total` and accepts a whitelisted `sort` plus `order`. Cursor mode is unchanged.

---

## 6. Frozen Enumerations & Field Mapping (`JSON` ↔ `PostgreSQL`)

### 6.1 Canonical Enumerations

| Enum                | Frozen Values                                              | Owner Schema      |
| :------------------ | :--------------------------------------------------------- | :---------------- |
| `Role`              | `CUSTOMER`, `BANK_STAFF`, `ADMIN_AUDITOR`                  | `auth_schema`     |
| `UserAuthStatus`    | `ACTIVE`, `LOCKED`, `FROZEN`                               | `auth_schema`     |
| `AccountType`       | `CURRENT`, `SAVINGS`                                       | `accounts_schema` |
| `AccountStatus`     | `ACTIVE`, `FROZEN`, `CLOSED`                               | `accounts_schema` |
| `RiskTier`          | `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`                        | `risk_schema`     |
| `TransactionType`   | `DEPOSIT`, `WITHDRAWAL`, `TRANSFER`, `PAYMENT`, `INTEREST` | `ledger_schema`   |
| `TransactionStatus` | `PENDING_SETTLEMENT`, `COMPLETED`, `FAILED`, `REVERSED`    | `ledger_schema`   |
| `JournalEntrySide`  | `DEBIT`, `CREDIT`                                          | `ledger_schema`   |
| `AuditOutcome`      | `SUCCESS`, `FAILURE`                                       | `audit_schema`    |
| `OutboxStatus`      | `PENDING`, `PROCESSED`, `FAILED`                           | `audit_schema`    |
| `ReportFormat`      | `json`, `csv`, `pdf` (query parameter)                     | `admin`           |

### 6.2 Identity & Authentication Fields (`auth_schema`)

| JSON Field (`camelCase`) | PostgreSQL Column (`snake_case`) | Type / Format                                              | Notes                                                                          |
| :----------------------- | :------------------------------- | :--------------------------------------------------------- | :----------------------------------------------------------------------------- |
| `userId`                 | `user_id`                        | `uuid`                                                     | Primary key                                                                    |
| `email`                  | `email`                          | `varchar(255)`                                             | Unique, lowercased                                                             |
| `fullName`               | `full_name`                      | `varchar(120)`                                             | Display name                                                                   |
| `phoneNumber`            | `phone_number`                   | `text` (AES-256-GCM ciphertext; API plaintext <= 32 chars) | Verified secondary contact (encrypted at rest as `v1:<iv>:<tag>:<ciphertext>`) |
| `role`                   | `role`                           | `Role` enum                                                | `CUSTOMER`, `BANK_STAFF`, `ADMIN_AUDITOR`                                      |
| `authStatus`             | `auth_status`                    | `UserAuthStatus` enum                                      | `ACTIVE`, `LOCKED`, `FROZEN`                                                   |
| `mfaEnabled`             | `mfa_enabled`                    | `boolean`                                                  | Mandatory for customer login (`SR-1.1`)                                        |
| `kycVerified`            | `kyc_verified`                   | `boolean`                                                  | Required before overdraft activation (DR-3)                                    |
| `lockedUntil`            | `locked_until`                   | `timestamptz` / `null`                                     | 15-min lockout expiry (`SR-1.2`)                                               |
| `recoveryCooldownUntil`  | `recovery_cooldown_until`        | `timestamptz` / `null`                                     | 24 h `$200/day` cap expiry (`SR-1.4`)                                          |
| `createdAt`              | `created_at`                     | `timestamptz` (ISO UTC)                                    | Immutable creation time                                                        |
| `updatedAt`              | `updated_at`                     | `timestamptz` (ISO UTC)                                    | Last update time                                                               |

> Internal secrets (`password_hash`, `mfa_secret_encrypted`, `kyc_id_encrypted`, `reset_token_hash`, `backup_code_hash`) MUST NEVER appear in any API response or log line.

### 6.3 Account Fields (`accounts_schema`)

| JSON Field (`camelCase`) | PostgreSQL Column (`snake_case`) | Type / Format            | Notes                                                                                                                                                                                                                                                  |
| :----------------------- | :------------------------------- | :----------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accountId`              | `account_id`                     | `uuid`                   | Primary key                                                                                                                                                                                                                                            |
| `accountNumber`          | `account_number`                 | `varchar(24)`            | Unique human-readable ID (e.g., `SIGMA-000001`)                                                                                                                                                                                                        |
| `userId`                 | `user_id`                        | `uuid`                   | Owner physical FK → `auth_schema.users.user_id` (`fk_accounts_user_id`, ADR 0003)                                                                                                                                                                      |
| `accountType`            | `account_type`                   | `AccountType` enum       | `CURRENT` or `SAVINGS`                                                                                                                                                                                                                                 |
| `accountStatus`          | `status`                         | `AccountStatus` enum     | `ACTIVE`, `FROZEN`, `CLOSED`                                                                                                                                                                                                                           |
| `currency`               | `currency`                       | `char(3)`                | `"USD"`                                                                                                                                                                                                                                                |
| `balance`                | `balance`                        | `numeric(19,4)` → string | Exact fixed-point balance (`toFixed(4)`)                                                                                                                                                                                                               |
| `availableBalance`       | (computed)                       | decimal string (`4 dp`)  | Current: `balance + overdraftLimit - pendingHolds`; Savings: `max(0, balance - minBalanceFloor - pendingHolds)` (default Savings `minBalanceFloor` is `"100.0000"` per UC-02 4a / SR-2.3 / SR-3.1, matching `accounts.min_balance_floor` and ADR 0007) |
| `overdraftLimit`         | `overdraft_limit`                | `numeric(19,4)` → string | `L_max`: `"500.0000"`, `"200.0000"`, or `"0.0000"`                                                                                                                                                                                                     |
| `minBalanceFloor`        | `min_balance_floor`              | `numeric(19,4)` → string | `B_min`: `"100.0000"` for Savings, `"0.0000"` Current                                                                                                                                                                                                  |
| `interestRate`           | `interest_rate`                  | `numeric(6,4)` → string  | `"0.0250"` for Savings, `"0.0000"` for Current                                                                                                                                                                                                         |
| `version`                | `version`                        | `integer`                | Monotonic optimistic lock version (`ETag: "v<n>"`)                                                                                                                                                                                                     |
| `createdAt`              | `created_at`                     | `timestamptz` (ISO UTC)  | Immutable creation time                                                                                                                                                                                                                                |
| `updatedAt`              | `updated_at`                     | `timestamptz` (ISO UTC)  | Last update time                                                                                                                                                                                                                                       |

### 6.4 Risk & Profit/Loss Fields (`risk_schema`)

| JSON Field (`camelCase`)    | PostgreSQL Column (`snake_case`) | Type / Format            | Notes                                                    |
| :-------------------------- | :------------------------------- | :----------------------- | :------------------------------------------------------- |
| `riskProfileId`             | `risk_profile_id`                | `uuid`                   | Primary key                                              |
| `userId`                    | `user_id`                        | `uuid`                   | Unique per customer                                      |
| `trustScore`                | `trust_score`                    | `integer` (`0..100`)     | `T = clamp(K_KYC + H_credit + B_tenure - F_flags,0,100)` |
| `riskTier`                  | `risk_tier`                      | `RiskTier` enum          | `LOW`, `MEDIUM`, `HIGH`, `CRITICAL`                      |
| `kycScore`                  | `kyc_score`                      | `integer` (`0..40`)      | `K_KYC`                                                  |
| `creditScore`               | `credit_score`                   | `integer` (`0..35`)      | `H_credit`                                               |
| `tenureScore`               | `tenure_score`                   | `integer` (`0..25`)      | `B_tenure`                                               |
| `penaltyFlags`              | `penalty_flags`                  | `integer` (`>= 0`)       | `F_flags`                                                |
| `probabilityOfDefault`      | `probability_of_default`         | `numeric(6,4)` → string  | `"0.0200"`, `"0.1000"`, `"0.2500"`, `"0.5000"`           |
| `exposureAtDefault`         | `exposure_at_default`            | `numeric(19,4)` → string | `EAD`                                                    |
| `lossGivenDefault`          | `loss_given_default`             | `numeric(6,4)` → string  | `"0.7500"`                                               |
| `expectedLoss`              | `expected_loss`                  | `numeric(19,4)` → string | `EL = PD × EAD × LGD`                                    |
| `grossProfit`               | `gross_profit`                   | `numeric(19,4)` → string | `GP` over calendar-month billing cycle                   |
| `netRiskAdjustedProfit`     | `net_risk_adjusted_profit`       | `numeric(19,4)` → string | `NRP = GP - EL`                                          |
| `consecutiveNegativeCycles` | `consecutive_negative_cycles`    | `integer` (`>= 0`)       | `>= 2` triggers `L_max → 0` suspension                   |
| `overdraftSuspended`        | `overdraft_suspended`            | `boolean`                | Flagged in Admin Risk Exposure Report                    |
| `evaluatedAt`               | `evaluated_at`                   | `timestamptz` (ISO UTC)  | Last evaluation timestamp                                |

### 6.5 Ledger, Transfer & Payment Fields (`ledger_schema`)

| JSON Field (`camelCase`) | PostgreSQL Column (`snake_case`) | Type / Format                     | Notes                                                                                                                                                    |
| :----------------------- | :------------------------------- | :-------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transactionId`          | `transaction_id`                 | `uuid`                            | Primary key on `ledger_transactions`                                                                                                                     |
| `transferId`             | `transaction_id` (transfer view) | `uuid`                            | Exposed on `/transfers` receipts (aliases ledger tx)                                                                                                     |
| `paymentId`              | `payment_id`                     | `uuid`                            | Primary key on `payments` / hold record                                                                                                                  |
| `fromAccountId`          | `source_account_id`              | `uuid` / `null`                   | Debited account (`null` on external deposit)                                                                                                             |
| `toAccountId`            | `destination_account_id`         | `uuid` / `null`                   | Credited account (`null` on cash withdrawal/payment)                                                                                                     |
| `merchantId`             | `merchant_id`                    | `uuid` / `null`                   | Registered biller/merchant (`SR-3.5`)                                                                                                                    |
| `invoiceReference`       | `invoice_reference`              | `varchar(64)` / `null`            | Customer bill/invoice reference                                                                                                                          |
| `amount`                 | `amount`                         | `numeric(19,4)` → string          | Principal transaction amount                                                                                                                             |
| `feeAmount`              | `fee_amount`                     | `numeric(19,4)` → string          | Merchant/payment fee (`"0.0000"` default)                                                                                                                |
| `totalAmount`            | (computed)                       | decimal string (`4 dp`)           | `amount + feeAmount` (`P + Fee`)                                                                                                                         |
| `currency`               | `currency`                       | `char(3)`                         | `"USD"`                                                                                                                                                  |
| `transactionType`        | `transaction_type`               | `TransactionType` enum            | `DEPOSIT`, `WITHDRAWAL`, `TRANSFER`, `PAYMENT`, `INTEREST`                                                                                               |
| `status`                 | `status`                         | `TransactionStatus` enum          | `PENDING_SETTLEMENT`, `COMPLETED`, `FAILED`, `REVERSED`                                                                                                  |
| `referenceNote`          | `reference_note`                 | `varchar(140)` / `null`           | Optional transfer memo                                                                                                                                   |
| `amlFlagged`             | `aml_flagged`                    | `boolean`                         | `true` when single tx `>= $10,000.00` (`DR-3`)                                                                                                           |
| `balanceAfter`           | `balance_after`                  | `numeric(19,4)` → string / `null` | Post-commit balance snapshot for caller's account (`null` on `PENDING_SETTLEMENT`/`FAILED` zero-leg transactions or non-participant staff/auditor reads) |
| `createdAt`              | `created_at`                     | `timestamptz` (ISO UTC)           | Transaction commit timestamp                                                                                                                             |
| `settledAt`              | `settled_at`                     | `timestamptz` / `null`            | Final settlement timestamp (payments)                                                                                                                    |

### 6.6 Audit Log Fields (`audit_schema`)

| JSON Field (`camelCase`) | PostgreSQL Column (`snake_case`) | Type / Format            | Notes                                                   |
| :----------------------- | :------------------------------- | :----------------------- | :------------------------------------------------------ |
| `eventId`                | `event_id`                       | `uuid`                   | Unique idempotency key from `outbox_events` (ADR 0005)  |
| `timestamp`              | `occurred_at`                    | `timestamptz` (ISO UTC)  | Immutable UTC event timestamp (`DR-4`)                  |
| `actorId`                | `actor_id`                       | `uuid` / `null`          | Authenticated user or `null` for system/unauth          |
| `role`                   | `role`                           | `Role` / `null`          | Actor role at event time                                |
| `accountId`              | `account_id`                     | `uuid` / `null`          | Affected account if applicable                          |
| `action`                 | `action`                         | `varchar(64)`            | Dot-separated verb (e.g., `transfer.completed`)         |
| `resourceType`           | `resource_type`                  | `varchar(48)` / `null`   | e.g., `account`, `transfer`, `payment`, `session`       |
| `resourceId`             | `resource_id`                    | `uuid` / `null`          | Target resource UUID                                    |
| `amount`                 | `amount`                         | `numeric(19,4)` / `null` | Monetary amount if financial event                      |
| `outcome`                | `outcome`                        | `AuditOutcome` enum      | `SUCCESS` or `FAILURE`                                  |
| `reasonCode`             | `reason_code`                    | `varchar(64)` / `null`   | Mandatory on freeze/unfreeze (`SR-4.4`)                 |
| `requestId`              | `request_id`                     | `varchar(64)`            | Matches `X-Request-Id`                                  |
| `prevHash`               | `prev_hash`                      | `char(64)`               | Previous entry's SHA-256 hex (constant on genesis)      |
| `entryHash`              | `entry_hash`                     | `char(64)`               | SHA-256 of `prev_hash` concatenated with canonical JSON |

---

## 7. Frozen API Endpoint Matrix

Every endpoint below traces directly to an SRS requirement or operational contract. `S3-13` (`docs/ui-ux/openapi.yaml`) MUST document every route here with full Zod/JSON schemas and RFC 9457 error responses.

### 7.1 Operational (Outside `/api/v1`)

| Method | Path            | Auth      | Purpose                                                               | Success       |
| :----- | :-------------- | :-------- | :-------------------------------------------------------------------- | :------------ |
| `GET`  | `/health`       | `@Public` | Liveness check & dependency status summary                            | `200`         |
| `GET`  | `/health/ready` | `@Public` | Readiness probe (PostgreSQL `SELECT 1` & Redis `PING`; `503` if down) | `200` / `503` |
| `GET`  | `/docs`         | Dev only  | Scalar API reference (ADR 0009)                                       | `200`         |
| `GET`  | `/openapi.json` | Dev only  | Raw generated OpenAPI JSON                                            | `200`         |
| `GET`  | `/openapi.yaml` | Dev only  | Raw generated OpenAPI YAML                                            | `200`         |

### 7.2 Auth & Credential Recovery (`UR-1`, `UR-8`, `SR-1.1`–`SR-1.5`, `UC-01`, `UC-08`)

| Method | Path                                       | Auth / Role                   | Guards / Controls                                                  | Success | SRS Trace                        |
| :----- | :----------------------------------------- | :---------------------------- | :----------------------------------------------------------------- | :------ | :------------------------------- |
| `POST` | `/api/v1/auth/login`                       | `@Public`                     | Throttle `5/min`                                                   | `200`   | SR-1.1, UC-01                    |
| `POST` | `/api/v1/auth/mfa/verify`                  | `@Public` (MFA challenge)     | Throttle `5/min`                                                   | `200`   | SR-1.1, UC-01                    |
| `POST` | `/api/v1/auth/mfa/step-up`                 | Authenticated                 | CSRF, Throttle `5/min`                                             | `200`   | SR-1.5, SR-3.4, SR-4.4, ADR 0013 |
| `GET`  | `/api/v1/auth/me`                          | Authenticated                 | Session/JTI check                                                  | `200`   | SR-1.1                           |
| `POST` | `/api/v1/auth/logout`                      | Authenticated                 | CSRF, revokes JTI                                                  | `204`   | SR-1.1                           |
| `POST` | `/api/v1/auth/recover/password/request`    | `@Public`                     | Throttle `5/min`                                                   | `202`   | SR-1.3, UC-08                    |
| `POST` | `/api/v1/auth/recover/password/confirm`    | `@Public` (reset token)       | Throttle `5/min`                                                   | `200`   | SR-1.3, UC-08                    |
| `POST` | `/api/v1/auth/recover/mfa`                 | `@Public` (backup / KYC)      | Throttle `5/min`, 24h cap, one-time `totpProvisioningUri`          | `200`   | SR-1.4, UC-08, ADR 0014          |
| `POST` | `/api/v1/auth/recover/mfa/staff-reference` | `BANK_STAFF`, `ADMIN_AUDITOR` | CSRF, `X-Step-Up-Token`, reason code, audit log; not for own login | `201`   | SR-1.4, UC-08, ADR 0013          |
| `POST` | `/api/v1/auth/recover/unlock`              | `BANK_STAFF`, `ADMIN_AUDITOR` | CSRF, `X-Step-Up-Token`, audit log                                 | `200`   | SR-1.5, UC-08, ADR 0013          |

> **Login flow note:** `POST /api/v1/auth/login` validates User ID/email + BCrypt-12 password. If `totpCode` is submitted inline (single-step client or automated test), it verifies TOTP immediately and sets `sigma_session` + `sigma_csrf`; if omitted, it returns `{ mfaRequired: true, challengeToken }` for `POST /api/v1/auth/mfa/verify`. Both paths share the 3-failure / 5-minute lockout counter (`SR-1.2`).

### 7.3 Accounts & Ledger Inquiry (`UR-2`, `UR-3`, `SR-2.1`–`SR-2.3`, `SR-3.3`, `UC-02`, `UC-04`)

| Method | Path                           | Auth / Role                              | Headers / Controls | Success        | SRS Trace         |
| :----- | :----------------------------- | :--------------------------------------- | :----------------- | :------------- | :---------------- |
| `POST` | `/api/v1/accounts`             | `CUSTOMER`, `BANK_STAFF`                 | CSRF               | `201` + `ETag` | SR-2.1–2.3, UC-02 |
| `GET`  | `/api/v1/accounts/me`          | `CUSTOMER`                               | —                  | `200`          | SR-3.3, UC-04     |
| `GET`  | `/api/v1/accounts/:accountId`  | Owner or `BANK_STAFF`, `ADMIN_AUDITOR`   | `If-None-Match`    | `200` + `ETag` | SR-3.3, UC-04     |
| `GET`  | `/api/v1/transactions/history` | Authenticated (scoped by ownership/role) | Pagination/date    | `200`          | SR-3.3, UC-04     |

### 7.4 Atomic Financial Mutations (`UR-4`–`UR-7`, `SR-3.1`, `SR-3.2`, `SR-3.4`, `SR-3.5`, `UC-03`, `UC-05`–`UC-07`)

| Method | Path                                      | Auth / Role                            | Durability / Controls                                                        | Success | SRS Trace     |
| :----- | :---------------------------------------- | :------------------------------------- | :--------------------------------------------------------------------------- | :------ | :------------ |
| `POST` | `/api/v1/accounts/:accountId/deposits`    | `CUSTOMER` (owner)                     | CSRF, `@Idempotent()`                                                        | `201`   | SR-3.2, UC-05 |
| `POST` | `/api/v1/accounts/:accountId/withdrawals` | `CUSTOMER` (owner)                     | CSRF, `@Idempotent()`                                                        | `201`   | SR-3.1, UC-03 |
| `POST` | `/api/v1/transfers`                       | `CUSTOMER` (source owner)              | CSRF, `@Idempotent()`, step-up `>$2.5k`, `toAccountId` XOR `toAccountNumber` | `201`   | SR-3.4, UC-06 |
| `GET`  | `/api/v1/transfers/:transferId`           | Participant or `BANK_STAFF`/`AUDITOR`  | —                                                                            | `200`   | SR-3.4, UC-06 |
| `GET`  | `/api/v1/merchants`                       | Authenticated                          | —                                                                            | `200`   | SR-3.5, UC-07 |
| `POST` | `/api/v1/payments`                        | `CUSTOMER` (source owner)              | CSRF, `@Idempotent()`                                                        | `201`   | SR-3.5, UC-07 |
| `GET`  | `/api/v1/payments/:paymentId`             | Owner or `BANK_STAFF`, `ADMIN_AUDITOR` | —                                                                            | `200`   | SR-3.5, UC-07 |

### 7.5 Admin Governance & Reporting (`UR-9`, `SR-1.5`, `SR-2.4`, `SR-4.1`–`SR-4.4`, `UC-09`, `UC-10`)

| Method | Path                                      | Auth / Role                   | Controls / Query                                                            | Success        | SRS Trace                         |
| :----- | :---------------------------------------- | :---------------------------- | :-------------------------------------------------------------------------- | :------------- | :-------------------------------- |
| `GET`  | `/api/v1/admin/accounts`                  | `BANK_STAFF`, `ADMIN_AUDITOR` | Exact `accountNumber` XOR `userId` (`no-store`), audited                    | `200`          | UR-9, SR-4.4, UC-09, UC-10        |
| `POST` | `/api/v1/accounts/:accountId/freeze`      | `BANK_STAFF`, `ADMIN_AUDITOR` | CSRF, `If-Match`, `X-Step-Up-Token`, reason; owner login `FROZEN`           | `200` + `ETag` | SR-4.4, UC-10, ADR 0013, ADR 0015 |
| `POST` | `/api/v1/accounts/:accountId/unfreeze`    | `BANK_STAFF`                  | CSRF, `If-Match`, dual-log; owner login `ACTIVE` if no other frozen account | `200` + `ETag` | SR-1.5, SR-4.4, UC-10, ADR 0015   |
| `GET`  | `/api/v1/admin/reports/financial-summary` | `BANK_STAFF`, `ADMIN_AUDITOR` | `from`, `to`, `format`                                                      | `200`          | SR-4.2, UC-09                     |
| `GET`  | `/api/v1/admin/reports/security-audit`    | `BANK_STAFF`, `ADMIN_AUDITOR` | `from`, `to`, `format`                                                      | `200`          | SR-4.2, DR-4, UC-09               |
| `GET`  | `/api/v1/admin/reports/risk-exposure`     | `BANK_STAFF`, `ADMIN_AUDITOR` | `tier`, `format`                                                            | `200`          | SR-2.4, SR-4.3, UC-09             |

> **Use-case & role governance note:** `UC-10` refers to **UC-10: Freeze / Unfreeze Account** as modeled in SRS Figure 7.1 (`docs/secure_banking_usecase_diagram.png`), reconciled in SRS §7, and traced under `UR-9` in SRS §8 RTM alongside `UC-09: Generate Admin & Risk Reports`. Retention of `ADMIN_AUDITOR` on freeze and unlock with mandatory compensating controls is governed by accepted [ADR 0013](../adr/0013-separation-of-duties-admin-auditor.md).

---

## 8. Resolved SRS Policy Decisions (`S3-02` Freeze)

These 11 decisions close the open questions previously listed in [Rule 06](../../.agents/rules/06-banking-invariants-and-error-codes.md):

| #   | Question                                          | Frozen `S3-02` Decision                                                                                                                                                                                                                                                                                        |
| :-- | :------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | HTTP status for every SRS code                    | All 23 SRS codes + 15 protocol codes + 3 SRS-implied extensions mapped in [`error_catalog.md`](./error_catalog.md)                                                                                                                                                                                             |
| 2   | Deposit `> $50,000.00` ceiling (`SR-3.2`)         | Reject self-service crediting with `422 ERR_DEPOSIT_CEILING_EXCEEDED` and write a separate AML + staff-verification audit event                                                                                                                                                                                |
| 3   | `LOCKED` vs `FROZEN` / `CLOSED` state ownership   | `users.auth_status ∈ {ACTIVE, LOCKED, FROZEN}` (login gates); `accounts.status ∈ {ACTIVE, FROZEN, CLOSED}` (ledger gates). An account freeze sets both; unfreeze restores `ACTIVE` login only when none of the owner's accounts is still frozen ([ADR 0015](../adr/0015-account-freeze-blocks-owner-login.md)) |
| 4   | Wrong TOTP code                                   | `401 ERR_INVALID_CREDENTIALS` (never reveals which factor failed; Milestone 3 brief's `ERR_INVALID_MFA` maps here)                                                                                                                                                                                             |
| 5   | Daily-limit calendar boundary & timezone          | UTC calendar day (`00:00:00.000Z`–`23:59:59.999Z`)                                                                                                                                                                                                                                                             |
| 6   | Savings interest posting precision (`SR-2.3`)     | Computed at 34-digit precision; rounded once with `ROUND_HALF_EVEN` to **4 decimal places** (`numeric(19,4)`)                                                                                                                                                                                                  |
| 7   | Billing cycle & `GP` evaluation period (`SR-2.4`) | UTC calendar month                                                                                                                                                                                                                                                                                             |
| 8   | Idempotency payload mismatch status               | **`409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`** (`AGENTS.md` §4, ADR 0004)                                                                                                                                                                                                                                          |
| 9   | Payment fee schedule (`P + Fee`, `SR-3.5`)        | Per-merchant `fee_amount numeric(19,4)` (default `"0.0000"` in seeds)                                                                                                                                                                                                                                          |
| 10  | Operations capped during 24 h MFA-reset cooldown  | All outbound `POST /transfers` and `POST /payments` combined capped at `$200.00/day` for 24 h (`ERR_RECOVERY_COOLDOWN_LIMIT`)                                                                                                                                                                                  |
| 11  | Payment gateway timeout behavior (`SR-3.5`)       | Atomically release `PENDING_SETTLEMENT` hold, write failure audit event, return `504 ERR_PAYMENT_GATEWAY_TIMEOUT`                                                                                                                                                                                              |

---

## 9. Known v1 Limitations (`#138`)

- **Initial onboarding & MFA enrolment (`SR-1.1`, `SR-1.4`):** Initial customer provisioning, TOTP secret issuance, and backup codes are staff-assisted / pre-seeded for Milestone 3 v1; there is no public self-registration or self-service initial MFA enrolment endpoint. Lost-device TOTP re-enrolment uses `POST /api/v1/auth/recover/mfa` per [ADR 0014](../adr/0014-mfa-re-enrolment-after-recovery.md).
- **Non-enumerating payee resolution** (superseded for the resolve step and masked history by [ADR 0017](../adr/0017-masked-payee-resolution-and-beneficiaries.md), proposed; full names, emails and user IDs stay undisclosed): `POST /api/v1/transfers` and `POST /api/v1/auth/mfa/step-up` (`action: 'TRANSFER'`) accept `toAccountNumber` (exact `SIGMA-...`, mutually exclusive with `toAccountId`), resolving the destination inside the transfer transaction without exposing recipient names or emails.
- **Exact-match staff account lookup** ([ADR 0016](../adr/0016-read-model-and-reporting-contract-v1-1.md) adds an exact, case-insensitive `email` filter; still no partial or name search): `GET /api/v1/admin/accounts` accepts an exact `accountNumber` or `userId` only (no partial, wildcard, or name/email search), returns `AccountResponse[]` (including each account's `version` for `If-Match`), and logs every lookup (including 0-match queries) as `admin.account_lookup`.
