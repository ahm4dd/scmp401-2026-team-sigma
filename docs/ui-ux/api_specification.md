# Team SIGMA REST API Specification

**Project:** Secure Web-Based Banking System (`scmp401-2026-team-sigma`)
**Deliverable:** `S3-13` / Issue `#31`
**Contract Version:** `1.0.0` (OpenAPI `3.0.3`)
**Companion Contracts:** [`openapi.yaml`](./openapi.yaml) · [`api_contract.md`](./api_contract.md) · [`error_catalog.md`](./error_catalog.md) · [SRS v2.1](../software_requirements_specification.md) · [ADR Index](../adr/README.md)

> **Implementation Status Notice:** This document and [`openapi.yaml`](./openapi.yaml) define the frozen REST contract for Milestone 3. All **27 `/api/v1` business endpoints** and the operational endpoints are implemented in `src/apps/api`: `S3-14` (`auth`), `S3-15` (`risk`), `S3-22` (`accounts` and `transfers`), and `S3-23` (`payments`, `admin`, and `outbox`). `openapi.yaml` is exported from code by `pnpm openapi:export`, and the CI `contract` job fails on any drift ([ADR 0009](../adr/0009-zod-contracts-and-openapi.md)).

---

## 1. Wire Conventions, Security & Durability

### 1.1 Base Paths & Media Types

- **Business prefix:** Every banking endpoint is mounted under `/api/v1/...`.
- **Operational routes:** `/health`, `/docs`, `/openapi.json`, and `/openapi.yaml` sit outside `/api/v1`. Per [ADR 0009](../adr/0009-zod-contracts-and-openapi.md), `/docs` (Scalar API reference), `/openapi.json`, and `/openapi.yaml` are mounted **only when `NODE_ENV !== 'production'`**.
- **Success media types:** `application/json; charset=utf-8` for JSON payloads; `text/csv; charset=utf-8` or `application/pdf` with `X-Content-SHA256` and `Content-Disposition` for signed report exports (`SR-4.2`, `SR-4.3`).
- **Error media type:** Every `4xx` and `5xx` response returns `application/problem+json` (RFC 9457) with `Cache-Control: no-store` ([`error_catalog.md`](./error_catalog.md), [ADR 0002](../adr/0002-error-model-and-error-codes.md)).

### 1.2 Authentication, Sessions, CSRF & RBAC

- **Session cookie (`cookieAuth`):** `sigma_session=<jwt>; HttpOnly; Secure; SameSite=Strict; Path=/`. Never returned in response bodies, query strings, or stored in browser storage.
- **Server-enforced session TTL (`SR-1.1`):** Backed by a Redis JTI session with a **15-minute sliding idle TTL** refreshed on every authenticated request and an **8-hour absolute maximum lifetime**. Sessions are immediately revoked on logout, password reset (`SR-1.3`), MFA recovery (`SR-1.4`), and account freeze/unfreeze (`SR-4.4`).
- **CSRF protection:** Every unsafe (`POST`, `PUT`, `PATCH`, `DELETE`) cookie-authenticated endpoint requires `X-CSRF-Token` matching the non-HttpOnly `sigma_csrf` cookie (`403 ERR_CSRF_INVALID`).
- **Default-deny RBAC (`SR-4.1`):** All `/api/v1/*` routes require authentication unless explicitly marked `@Public`. Roles are `CUSTOMER`, `BANK_STAFF`, and `ADMIN_AUDITOR`. Unauthorized role access returns `403 ERR_FORBIDDEN_ROLE` and writes a security audit alert; cross-user resource access returns `403 ERR_FORBIDDEN_RESOURCE` plus an audit alert (`SR-3.3`).
- **Step-up MFA (`SR-1.5`, `SR-3.4`, `SR-4.4`, [ADR 0013](../adr/0013-separation-of-duties-admin-auditor.md)):** Transfers strictly greater than `$2,500.00` (`TRANSFER`), account freezes (`ACCOUNT_FREEZE`), staff-verified user unlocks (`ACCOUNT_UNLOCK`), and staff KYC MFA recovery references (`MFA_RECOVERY_REFERENCE`, `SR-1.4`) require a single-use, 5-minute `X-Step-Up-Token` obtained via `POST /api/v1/auth/mfa/step-up` and bound server-side to `(userId, action, canonicalPayloadHash)` (`403 ERR_STEP_UP_MFA_REQUIRED`).

### 1.3 Fixed-Point Money, Strict Validation & Identifiers

- **No floating-point money (`DR-1`, [ADR 0006](../adr/0006-money-arithmetic.md)):** Monetary fields are always JSON strings, never JSON numbers.
  - **Inputs:** Positive decimal strings matching `^(0|[1-9]\d{0,14})(\.\d{1,2})?$` (at most 2 decimal places, no sign, no exponent).
  - **Outputs:** Exact 4-decimal-place strings matching `^-?(0|[1-9]\d{0,14})\.\d{4}$` (`numeric(19,4)`, banker's rounding `ROUND_HALF_EVEN`).
  - **Rates (`interestRate`, `probabilityOfDefault`, `lossGivenDefault`):** 4-decimal-place strings matching `^(0|[1-9]\d?)\.\d{4}$` (`numeric(6,4)`).
  - **Currency:** Single-currency `"USD"`.
- **Strict request objects ([ADR 0009](../adr/0009-zod-contracts-and-openapi.md)):** Every request body schema in `@workspace/contracts` uses `z.strictObject(...)` (`additionalProperties: false` in `openapi.yaml`). Unknown properties fail with `422 ERR_VALIDATION_FAILED` and RFC 6901 JSON Pointers in `errors[]` without echoing submitted values.
- **IDs & timestamps:** UUID v4 (`format: uuid`) and UTC ISO 8601 millisecond timestamps (`format: date-time`).

### 1.4 Idempotency & Optimistic Locking

| Header                | Direction | Required On                                                                      | Semantics                                                                              |
| :-------------------- | :-------- | :------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------- |
| `X-Request-Id`        | Both      | All routes (generated if absent)                                                 | Propagated across logs, outbound gateway calls, and RFC 9457 `requestId`               |
| `X-CSRF-Token`        | Request   | Unsafe cookie-authenticated routes                                               | Must match `sigma_csrf` cookie (`403 ERR_CSRF_INVALID`)                                |
| `X-Idempotency-Key`   | Request   | Deposits, withdrawals, transfers, payments                                       | UUID v4, 24 h window, RFC 8785 JCS SHA-256 hash, in-tx DB unique constraint (ADR 0004) |
| `X-Step-Up-Token`     | Request   | Transfers `> $2,500.00` (`SR-3.4`), account freeze (`SR-4.4`), unlock (`SR-1.5`) | Single-use 5-min proof from `/api/v1/auth/mfa/step-up`                                 |
| `If-Match`            | Request   | Account `freeze` and `unfreeze`                                                  | Strong ETag `"v<version>"` (`428` if missing, `412` if stale)                          |
| `If-None-Match`       | Request   | Optional on `GET /api/v1/accounts/:id`                                           | Returns `304 Not Modified` when strong ETag matches                                    |
| `ETag`                | Response  | Account create, get, freeze, unfreeze                                            | Strong tag `"v<version>"` (never weak `W/` prefix; RFC 9110 §13.1.1)                   |
| `Idempotent-Replayed` | Response  | Replayed `@Idempotent()` financial mutations                                     | Literal `"true"` when returning a stored committed response                            |
| `Retry-After`         | Response  | `429 ERR_RATE_LIMITED`, `423` lockout                                            | Integer seconds before retry is permitted                                              |
| `X-Content-SHA256`    | Response  | CSV and PDF report exports (`SR-4.2`, `4.3`)                                     | 64-character lowercase SHA-256 hex digest of exported bytes                            |
| `Cache-Control`       | Response  | Error responses and sensitive financial data                                     | Always `no-store`                                                                      |

---

## 2. Complete Endpoint Matrix (32 Routes)

### 2.1 Operational Routes (5 Routes, Outside `/api/v1`)

| Method | Path            | Operation ID     | Auth      | Controls / Notes                                                     | Success       | Trace    |
| :----- | :-------------- | :--------------- | :-------- | :------------------------------------------------------------------- | :------------ | :------- |
| `GET`  | `/health`       | `getHealth`      | `@Public` | Liveness check & dependency status summary                           | `200`         | ADR 0009 |
| `GET`  | `/health/ready` | `getReadiness`   | `@Public` | Readiness probe: PostgreSQL `SELECT 1` & Redis `PING`; `503` if down | `200` / `503` | ADR 0009 |
| `GET`  | `/docs`         | `getApiDocs`     | Dev only  | Scalar UI; 404 in production                                         | `200`         | ADR 0009 |
| `GET`  | `/openapi.json` | `getOpenApiJson` | Dev only  | Raw OpenAPI 3.0.3 JSON; 404 in prod                                  | `200`         | ADR 0009 |
| `GET`  | `/openapi.yaml` | `getOpenApiYaml` | Dev only  | Raw OpenAPI 3.0.3 YAML; 404 in prod                                  | `200`         | ADR 0009 |

### 2.2 Auth & Credential Recovery (10 Routes)

| Method | Path                                       | Operation ID                     | Auth / Roles                  | Controls                                                                       | Success | SRS / UC Trace                         |
| :----- | :----------------------------------------- | :------------------------------- | :---------------------------- | :----------------------------------------------------------------------------- | :------ | :------------------------------------- |
| `POST` | `/api/v1/auth/login`                       | `login`                          | `@Public`                     | Throttle `5/min`, lockout 3/5m                                                 | `200`   | UR-1, SR-1.1/1.2, UC-01                |
| `POST` | `/api/v1/auth/mfa/verify`                  | `verifyMfa`                      | `@Public` (challenge token)   | Throttle `5/min`, lockout 3/5m                                                 | `200`   | UR-1, SR-1.1/1.2, UC-01                |
| `POST` | `/api/v1/auth/mfa/step-up`                 | `requestStepUpMfa`               | All authenticated roles       | CSRF, throttle `5/min`                                                         | `200`   | UR-6, SR-1.5, SR-3.4, SR-4.4, ADR 0013 |
| `GET`  | `/api/v1/auth/me`                          | `getCurrentUser`                 | All authenticated roles       | Refreshes 15m idle Redis TTL                                                   | `200`   | UR-1, SR-1.1                           |
| `POST` | `/api/v1/auth/logout`                      | `logout`                         | All authenticated roles       | CSRF, revokes JTI, clears cookies                                              | `204`   | UR-1, SR-1.1                           |
| `POST` | `/api/v1/auth/recover/password/request`    | `requestPasswordRecovery`        | `@Public`                     | Throttle `5/min`, uniform 202                                                  | `202`   | UR-8, SR-1.3, UC-08                    |
| `POST` | `/api/v1/auth/recover/password/confirm`    | `confirmPasswordRecovery`        | `@Public` (SHA-256 token)     | Throttle `5/min`, revokes all                                                  | `200`   | UR-8, SR-1.3, UC-08                    |
| `POST` | `/api/v1/auth/recover/mfa`                 | `recoverMfa`                     | `@Public` (backup / KYC ref)  | Throttle `5/min`, 24h $200 cap, one-time `totpProvisioningUri` (ADR 0014)      | `200`   | UR-8, SR-1.4, UC-08                    |
| `POST` | `/api/v1/auth/recover/mfa/staff-reference` | `issueStaffKycRecoveryReference` | `BANK_STAFF`, `ADMIN_AUDITOR` | CSRF, `X-Step-Up-Token`, reason code, audit log, `no-store`; not for own login | `201`   | UR-8, SR-1.4, UC-08, ADR 0013          |
| `POST` | `/api/v1/auth/recover/unlock`              | `unlockUserAccount`              | `BANK_STAFF`, `ADMIN_AUDITOR` | CSRF, `X-Step-Up-Token`, audit log                                             | `200`   | UR-8, SR-1.5, UC-08, ADR 0013          |

### 2.3 Accounts & Ledger Inquiry (4 Routes)

| Method | Path                           | Operation ID            | Auth / Roles                                | Controls                       | Success        | SRS / UC Trace          |
| :----- | :----------------------------- | :---------------------- | :------------------------------------------ | :----------------------------- | :------------- | :---------------------- |
| `POST` | `/api/v1/accounts`             | `createAccount`         | `CUSTOMER`, `BANK_STAFF`                    | CSRF, Trust Score `T` eval     | `201` + `ETag` | UR-2, SR-2.1–2.3, UC-02 |
| `GET`  | `/api/v1/accounts/me`          | `listMyAccounts`        | `CUSTOMER`                                  | Offset pagination              | `200`          | UR-3, SR-3.3, UC-04     |
| `GET`  | `/api/v1/accounts/{accountId}` | `getAccountById`        | `CUSTOMER` (owner), `BANK_STAFF`, `AUDITOR` | `If-None-Match` (`304`)        | `200` + `ETag` | UR-3, SR-3.3, UC-04     |
| `GET`  | `/api/v1/transactions/history` | `getTransactionHistory` | All roles (scoped by ownership/role)        | Cursor pagination, `from`/`to` | `200`          | UR-3, SR-3.3, UC-04     |

### 2.4 Atomic Financial Mutations & Receipts (7 Routes)

| Method | Path                                       | Operation ID       | Auth / Roles                             | Controls                                                                       | Success | SRS / UC Trace      |
| :----- | :----------------------------------------- | :----------------- | :--------------------------------------- | :----------------------------------------------------------------------------- | :------ | :------------------ |
| `POST` | `/api/v1/accounts/{accountId}/deposits`    | `createDeposit`    | `CUSTOMER` (owner)                       | CSRF, `X-Idempotency-Key`, $50k ceiling                                        | `201`   | UR-4, SR-3.2, UC-05 |
| `POST` | `/api/v1/accounts/{accountId}/withdrawals` | `createWithdrawal` | `CUSTOMER` (owner)                       | CSRF, `X-Idempotency-Key`, $2k/day cap                                         | `201`   | UR-5, SR-3.1, UC-03 |
| `POST` | `/api/v1/transfers`                        | `createTransfer`   | `CUSTOMER` (source owner)                | CSRF, `X-Idempotency-Key`, step-up >$2.5k, `toAccountId` XOR `toAccountNumber` | `201`   | UR-6, SR-3.4, UC-06 |
| `GET`  | `/api/v1/transfers/{transferId}`           | `getTransferById`  | `CUSTOMER` (participant), staff, auditor | Ownership check                                                                | `200`   | UR-6, SR-3.4, UC-06 |
| `GET`  | `/api/v1/merchants`                        | `listMerchants`    | All authenticated roles                  | Offset pagination                                                              | `200`   | UR-7, SR-3.5, UC-07 |
| `POST` | `/api/v1/payments`                         | `createPayment`    | `CUSTOMER` (source owner)                | CSRF, `X-Idempotency-Key`, 5s GW timeout                                       | `201`   | UR-7, SR-3.5, UC-07 |
| `GET`  | `/api/v1/payments/{paymentId}`             | `getPaymentById`   | `CUSTOMER` (owner), staff, auditor       | Ownership check                                                                | `200`   | UR-7, SR-3.5, UC-07 |

### 2.5 Admin Governance & Reporting (6 Routes)

| Method | Path                                      | Operation ID                | Auth / Roles                  | Controls / Query                                                                        | Success        | SRS / UC Trace                          |
| :----- | :---------------------------------------- | :-------------------------- | :---------------------------- | :-------------------------------------------------------------------------------------- | :------------- | :-------------------------------------- |
| `GET`  | `/api/v1/admin/accounts`                  | `lookupAdminAccounts`       | `BANK_STAFF`, `ADMIN_AUDITOR` | Exact `accountNumber` XOR `userId`, `no-store`, audited                                 | `200`          | UR-9, SR-2.4/4.4, UC-09, UC-10          |
| `POST` | `/api/v1/accounts/{accountId}/freeze`     | `freezeAccount`             | `BANK_STAFF`, `ADMIN_AUDITOR` | CSRF, `If-Match`, `X-Step-Up-Token`, reason, revokes sessions, owner login `FROZEN`     | `200` + `ETag` | UR-9, SR-4.4, UC-10, ADR 0013, ADR 0015 |
| `POST` | `/api/v1/accounts/{accountId}/unfreeze`   | `unfreezeAccount`           | `BANK_STAFF`                  | CSRF, `If-Match`, compliance clearance, owner login `ACTIVE` if no other frozen account | `200` + `ETag` | UR-9, SR-1.5/4.4, UC-10, ADR 0015       |
| `GET`  | `/api/v1/admin/reports/financial-summary` | `getFinancialSummaryReport` | `BANK_STAFF`, `ADMIN_AUDITOR` | `from`, `to`, `format` (`json`/`csv`/`pdf`)                                             | `200`          | UR-9, SR-4.2, UC-09                     |
| `GET`  | `/api/v1/admin/reports/security-audit`    | `getSecurityAuditReport`    | `BANK_STAFF`, `ADMIN_AUDITOR` | `from`, `to`, `cursor`, `format`                                                        | `200`          | UR-9, SR-4.2, DR-4, UC-09               |
| `GET`  | `/api/v1/admin/reports/risk-exposure`     | `getRiskExposureReport`     | `BANK_STAFF`, `ADMIN_AUDITOR` | `tier`, `negativeNrpOnly`, `format`                                                     | `200`          | UR-9, SR-2.4/4.3, UC-09                 |

> **Traceability & RBAC note:** `UC-10` refers to **UC-10: Freeze / Unfreeze Account** as modeled in SRS Figure 7.1 (`docs/secure_banking_usecase_diagram.png`), reconciled in SRS §7, and traced under `UR-9` in SRS §8 RTM alongside `UC-09`. Retention of `ADMIN_AUDITOR` on freeze and unlock with compensating controls is governed by accepted [ADR 0013](../adr/0013-separation-of-duties-admin-auditor.md).

---

## 3. Pagination & Filtering Rules

1. **Offset pagination** (`GET /api/v1/accounts/me`, `GET /api/v1/merchants`):
   - Query parameters: `page` (integer `>= 1`, default `1`) and `pageSize` (integer `1..100`, default `20`).
   - Response envelope: `{ "object": "list", "data": [...], "page": 1, "pageSize": 20, "total": 2, "hasMore": false }`.
2. **Cursor pagination** (`GET /api/v1/transactions/history`, `GET /api/v1/admin/reports/security-audit`):
   - Query parameters: `cursor` (opaque base64url token; never parsed by clients) and `pageSize` (integer `1..100`, default `20`).
   - Response envelope: `{ "object": "list", "data": [...], "nextCursor": "eyJpZCI6IjU1MGU4NDAwIn0", "hasMore": true }`.
3. **Date filtering:** `from` and `to` accept UTC ISO 8601 timestamps (`YYYY-MM-DDTHH:mm:ss.sssZ`). Whenever `from > to`, the API rejects the request with `422 ERR_INVALID_DATE_RANGE`. Daily limits reset on the UTC calendar day (`00:00:00.000Z`–`23:59:59.999Z`); risk billing cycles follow the UTC calendar month (`YYYY-MM`).

---

## 4. Concrete Request & Response Examples

### 4.1 Authentication & Step-Up MFA

#### `POST /api/v1/auth/login` (Step 1 — MFA Challenge)

```json
// Request
{
  "email": "alice@sigma.local",
  "password": "CorrectHorseBatteryStaple!9"
}

// 200 OK
{
  "mfaRequired": true,
  "challengeToken": "mfa_chg_01JFD0K4X7Z9Q2M8N5P3R6T1V0",
  "challengeExpiresAt": "2026-12-10T18:35:00.000Z"
}
```

#### `POST /api/v1/auth/mfa/verify` (Step 2 — Sets `sigma_session` + `sigma_csrf` cookies)

```json
// Request
{
  "challengeToken": "mfa_chg_01JFD0K4X7Z9Q2M8N5P3R6T1V0",
  "totpCode": "482910"
}

// 200 OK
{
  "mfaRequired": false,
  "user": {
    "userId": "11111111-1111-4111-8111-111111111111",
    "email": "alice@sigma.local",
    "fullName": "Alice Carter",
    "phoneNumber": "+1-555-0199",
    "role": "CUSTOMER",
    "authStatus": "ACTIVE",
    "mfaEnabled": true,
    "kycVerified": true,
    "lockedUntil": null,
    "recoveryCooldownUntil": null,
    "createdAt": "2026-12-01T10:00:00.000Z",
    "updatedAt": "2026-12-10T18:00:00.000Z"
  },
  "sessionIdleExpiresAt": "2026-12-10T18:45:00.000Z",
  "sessionAbsoluteExpiresAt": "2026-12-11T02:30:00.000Z"
}
```

#### `POST /api/v1/auth/mfa/step-up` (Required before transfers > `$2,500.00`, account freeze, and user unlock)

```json
// Request (Headers: Cookie: sigma_session=...; sigma_csrf=... , X-CSRF-Token: ...)
// For action = "TRANSFER", supply exactly one of toAccountId or toAccountNumber.
{
  "totpCode": "482910",
  "action": "TRANSFER",
  "fromAccountId": "550e8400-e29b-41d4-a716-446655440000",
  "toAccountNumber": "SIGMA-000002",
  "amount": "3000.00"
}

// 200 OK
{
  "stepUpToken": "stp_01JFD0K4X7Z9Q2M8N5P3R6T1V0",
  "action": "TRANSFER",
  "expiresAt": "2026-12-10T18:35:00.000Z"
}
```

### 4.2 Account Creation & Real-Time Balance Inquiry

#### `POST /api/v1/accounts`

```json
// Request (Headers: X-CSRF-Token)
{
  "accountType": "SAVINGS",
  "openingDeposit": "250.00"
}

// 201 Created (Headers: ETag: "v1", Cache-Control: no-store)
{
  "accountId": "550e8400-e29b-41d4-a716-446655440000",
  "accountNumber": "SIGMA-000002",
  "userId": "11111111-1111-4111-8111-111111111111",
  "accountType": "SAVINGS",
  "accountStatus": "ACTIVE",
  "currency": "USD",
  "balance": "250.0000",
  "availableBalance": "150.0000",
  "overdraftLimit": "0.0000",
  "minBalanceFloor": "100.0000",
  "interestRate": "0.0250",
  "trustTier": "LOW",
  "version": 1,
  "createdAt": "2026-12-10T18:30:00.000Z",
  "updatedAt": "2026-12-10T18:30:00.000Z"
}
```

### 4.3 Atomic Financial Mutations (`@Idempotent()`)

#### `POST /api/v1/transfers` (High-Value Transfer with `X-Step-Up-Token`)

```json
// Request (Headers: X-CSRF-Token, X-Idempotency-Key: 440e8400-e29b-41d4-a716-446655440099, X-Step-Up-Token)
// Supply exactly one of toAccountId or toAccountNumber; must match the destination field bound into X-Step-Up-Token.
{
  "fromAccountId": "550e8400-e29b-41d4-a716-446655440000",
  "toAccountNumber": "SIGMA-000002",
  "amount": "3000.00",
  "referenceNote": "Invoice settlement #42"
}

// 201 Created (Replays include header: Idempotent-Replayed: true)
{
  "transferId": "770e8400-e29b-41d4-a716-446655440002",
  "transactionId": "770e8400-e29b-41d4-a716-446655440002",
  "fromAccountId": "550e8400-e29b-41d4-a716-446655440000",
  "toAccountId": "660e8400-e29b-41d4-a716-446655440001",
  "transactionType": "TRANSFER",
  "status": "COMPLETED",
  "amount": "3000.0000",
  "currency": "USD",
  "balanceAfter": "1200.0000",
  "amlFlagged": false,
  "referenceNote": "Invoice settlement #42",
  "createdAt": "2026-12-10T18:31:00.000Z"
}
```

#### `POST /api/v1/payments`

```json
// Request (Headers: X-CSRF-Token, X-Idempotency-Key: 440e8400-e29b-41d4-a716-446655440100)
{
  "fromAccountId": "550e8400-e29b-41d4-a716-446655440000",
  "merchantId": "990e8400-e29b-41d4-a716-446655440004",
  "invoiceReference": "INV-2026-12-88412",
  "amount": "145.75"
}

// 201 Created
{
  "paymentId": "880e8400-e29b-41d4-a716-446655440003",
  "transactionId": "aa0e8400-e29b-41d4-a716-446655440005",
  "fromAccountId": "550e8400-e29b-41d4-a716-446655440000",
  "merchantId": "990e8400-e29b-41d4-a716-446655440004",
  "merchantName": "Metro Electric Utility",
  "invoiceReference": "INV-2026-12-88412",
  "transactionType": "PAYMENT",
  "status": "COMPLETED",
  "amount": "145.7500",
  "feeAmount": "0.0000",
  "totalAmount": "145.7500",
  "currency": "USD",
  "balanceAfter": "1054.2500",
  "amlFlagged": false,
  "createdAt": "2026-12-10T18:32:00.000Z",
  "settledAt": "2026-12-10T18:32:01.840Z"
}
```

### 4.4 Admin Governance & Signed Report Exports

#### `GET /api/v1/admin/accounts`

```json
// Query: ?accountNumber=SIGMA-000001 OR ?userId=11111111-1111-4111-8111-111111111111 (exact match, XOR)
// 200 OK (Headers: Cache-Control: no-store)
{
  "object": "list",
  "data": [
    {
      "accountId": "550e8400-e29b-41d4-a716-446655440000",
      "accountNumber": "SIGMA-000001",
      "userId": "11111111-1111-4111-8111-111111111111",
      "accountType": "CURRENT",
      "accountStatus": "ACTIVE",
      "currency": "USD",
      "balance": "1250.0000",
      "availableBalance": "1750.0000",
      "overdraftLimit": "500.0000",
      "minBalanceFloor": "0.0000",
      "interestRate": "0.0000",
      "trustTier": "LOW",
      "version": 1,
      "createdAt": "2026-12-10T18:30:00.000Z",
      "updatedAt": "2026-12-10T18:30:00.000Z"
    }
  ],
  "total": 1
}
```

#### `POST /api/v1/accounts/{accountId}/freeze`

```json
// Request (Headers: X-CSRF-Token, If-Match: "v4", X-Step-Up-Token)
{
  "reasonCode": "FRAUD_SUSPECTED",
  "notes": "Multiple high-velocity transfer attempts flagged by risk desk."
}

// 200 OK (Headers: ETag: "v5", Cache-Control: no-store)
{
  "accountId": "550e8400-e29b-41d4-a716-446655440000",
  "accountNumber": "SIGMA-000001",
  "previousStatus": "ACTIVE",
  "accountStatus": "FROZEN",
  "reasonCode": "FRAUD_SUSPECTED",
  "version": 5,
  "sessionsRevoked": true,
  "actorId": "33333333-3333-4333-8333-333333333333",
  "updatedAt": "2026-12-10T18:40:00.000Z"
}
```

#### `GET /api/v1/admin/reports/risk-exposure?format=csv` (Signed Export Headers)

```http
HTTP/1.1 200 OK
Content-Type: text/csv; charset=utf-8
Content-Disposition: attachment; filename="risk-exposure-2026-12.csv"
X-Content-SHA256: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
X-Request-Id: req_01JFD0K4X7Z9Q2M8N5P3R6T1V0
Cache-Control: no-store
```

### 4.5 RFC 9457 Error Examples (`application/problem+json`)

```json
// 422 Unprocessable Entity — ERR_VALIDATION_FAILED (errors[] present only on this code)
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

```json
// 504 Gateway Timeout — ERR_PAYMENT_GATEWAY_TIMEOUT (hold atomically released)
{
  "type": "https://bank.sigma.local/problems/ERR_PAYMENT_GATEWAY_TIMEOUT",
  "title": "Gateway Timeout",
  "status": 504,
  "detail": "External payment gateway did not respond in time; any pending hold has been released.",
  "instance": "/api/v1/payments",
  "errorCode": "ERR_PAYMENT_GATEWAY_TIMEOUT",
  "requestId": "req_01JFD0K4X7Z9Q2M8N5P3R6T1V0",
  "timestamp": "2026-12-10T18:30:05.000Z"
}
```

---

## 5. Complete Canonical Error Matrix (All 41 Frozen Codes)

Every `errorCode` below is frozen in [`error_catalog.md`](./error_catalog.md), [ADR 0002](../adr/0002-error-model-and-error-codes.md), and `src/apps/api/src/shared-kernel/domain/errors/error-code.ts`. No other `ERR_*` string may be returned.

| HTTP  | Error Code                         | Title                  | Primary Applicable Endpoints                                                         | Source / Trace           |
| :---- | :--------------------------------- | :--------------------- | :----------------------------------------------------------------------------------- | :----------------------- |
| `400` | `ERR_BAD_REQUEST`                  | Bad Request            | Any route receiving malformed JSON or unreadable request framing                     | Protocol (RFC 9110)      |
| `400` | `ERR_IDEMPOTENCY_KEY_INVALID`      | Bad Request            | `/deposits`, `/withdrawals`, `/transfers`, `/payments`                               | Protocol (ADR 0004)      |
| `400` | `ERR_RECOVERY_TOKEN_INVALID`       | Bad Request            | `/auth/recover/password/confirm`, `/auth/recover/mfa`                                | SRS (SR-1.3/1.4, UC-08)  |
| `401` | `ERR_INVALID_CREDENTIALS`          | Unauthorized           | `/auth/login`, `/auth/mfa/verify`, `/mfa/step-up`, `/recover/password/confirm`       | SRS (SR-1.1, UC-01)      |
| `401` | `ERR_UNAUTHORIZED_ACCESS`          | Unauthorized           | All authenticated `/api/v1/*` routes                                                 | SRS (SR-1.1/3.3, UC-04)  |
| `403` | `ERR_ACCOUNT_FROZEN`               | Forbidden              | `/auth/login`, `/auth/mfa/verify`, recovery endpoints                                | SRS (SR-1.5, UC-01)      |
| `403` | `ERR_CSRF_INVALID`                 | Forbidden              | All unsafe (`POST`) cookie-authenticated routes                                      | Protocol (Rule 02)       |
| `403` | `ERR_FORBIDDEN_RESOURCE`           | Forbidden              | `/accounts/{id}`, `/transactions/history`, mutations, receipts                       | SRS (SR-3.3, UC-04)      |
| `403` | `ERR_FORBIDDEN_ROLE`               | Forbidden              | Role-restricted customer and staff/admin routes                                      | SRS (SR-4.1, UC-09)      |
| `403` | `ERR_STEP_UP_MFA_REQUIRED`         | Forbidden              | `POST /api/v1/transfers` (`amount > $2,500.00`), freeze, unlock, staff KYC reference | Extension (SR-3.4/ADR13) |
| `404` | `ERR_NOT_FOUND`                    | Not Found              | Resource-by-ID routes, dev-only docs in production                                   | Protocol (RFC 9110)      |
| `405` | `ERR_METHOD_NOT_ALLOWED`           | Method Not Allowed     | Any route invoked with an unsupported HTTP method (preserves `Allow` header)         | Protocol (RFC 9110)      |
| `409` | `ERR_ACCOUNT_STATE_INVALID`        | Conflict               | Financial mutations on non-`ACTIVE` accounts, invalid freeze/unfreeze                | SRS (SR-3 preamble)      |
| `409` | `ERR_CONCURRENT_TX_CONFLICT`       | Conflict               | `/deposits`, `/withdrawals`, `/transfers`, `/payments`                               | SRS (SR-3.4, ADR 0007)   |
| `409` | `ERR_CONFLICT`                     | Conflict               | Generic non-ledger resource state conflict                                           | Protocol (RFC 9110)      |
| `409` | `ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` | Conflict               | `/deposits`, `/withdrawals`, `/transfers`, `/payments`                               | Protocol (ADR 0004)      |
| `412` | `ERR_PRECONDITION_FAILED`          | Precondition Failed    | `/accounts/{id}/freeze`, `/accounts/{id}/unfreeze`                                   | Protocol (RFC 9110)      |
| `413` | `ERR_PAYLOAD_TOO_LARGE`            | Payload Too Large      | Any route receiving a request body exceeding the size limit                          | Protocol (RFC 9110)      |
| `415` | `ERR_UNSUPPORTED_MEDIA_TYPE`       | Unsupported Media Type | Any route receiving an unsupported `Content-Type`, encoding, or charset              | Protocol (RFC 9110)      |
| `422` | `ERR_DAILY_LIMIT_EXCEEDED`         | Unprocessable Entity   | `/withdrawals` (`> $2,000/day`), `/transfers` (`> $5,000/day`)                       | SRS (SR-3.1/3.4)         |
| `422` | `ERR_DEPOSIT_CEILING_EXCEEDED`     | Unprocessable Entity   | `/accounts/{id}/deposits` (`> $50,000.00`)                                           | Extension (SR-3.2)       |
| `422` | `ERR_INSUFFICIENT_FUNDS`           | Unprocessable Entity   | `/withdrawals`, `/transfers`, `/payments`                                            | SRS (SR-2.2/2.3/3.1+)    |
| `422` | `ERR_INVALID_AMOUNT`               | Unprocessable Entity   | `/withdrawals`, `/transfers`, `/payments`                                            | SRS (SR-3.1/3.4/3.5)     |
| `422` | `ERR_INVALID_DATE_RANGE`           | Unprocessable Entity   | `/transactions/history`, `/admin/reports/financial-summary`, `/security-audit`       | Protocol (SR-4.2)        |
| `422` | `ERR_INVALID_DEPOSIT_AMOUNT`       | Unprocessable Entity   | `POST /api/v1/accounts`, `/accounts/{id}/deposits`                                   | SRS (SR-3.2, UC-05)      |
| `422` | `ERR_INVALID_DESTINATION_ACCOUNT`  | Unprocessable Entity   | `POST /api/v1/transfers`                                                             | SRS (SR-3.4, UC-06)      |
| `422` | `ERR_INVALID_MERCHANT`             | Unprocessable Entity   | `POST /api/v1/payments`                                                              | SRS (SR-3.5, UC-07)      |
| `422` | `ERR_KYC_MANUAL_REVIEW_REQUIRED`   | Unprocessable Entity   | `POST /api/v1/accounts` (`T < 30`)                                                   | SRS (SR-2.1, DR-3)       |
| `422` | `ERR_MIN_BALANCE_FLOOR`            | Unprocessable Entity   | `POST /api/v1/accounts` (Savings opening `< $100.00`)                                | SRS (SR-2.3, UC-02)      |
| `422` | `ERR_PASSWORD_REUSE_NOT_ALLOWED`   | Unprocessable Entity   | `POST /api/v1/auth/recover/password/confirm`                                         | Extension (SR-1.3)       |
| `422` | `ERR_PAYMENT_DECLINED`             | Unprocessable Entity   | `POST /api/v1/payments`                                                              | SRS (SR-3.5, UC-07)      |
| `422` | `ERR_RECOVERY_COOLDOWN_LIMIT`      | Unprocessable Entity   | `POST /api/v1/transfers`, `POST /api/v1/payments` (`> $200/day` in 24h)              | SRS (SR-1.4, UC-08)      |
| `422` | `ERR_RISK_THRESHOLD_EXCEEDED`      | Unprocessable Entity   | `POST /api/v1/accounts` (`30 <= T < 50` requesting Current)                          | SRS (SR-2.1, UC-02)      |
| `422` | `ERR_SELF_TRANSFER_NOT_ALLOWED`    | Unprocessable Entity   | `POST /api/v1/transfers` (`fromAccountId === toAccountId`)                           | SRS (SR-3.4, UC-06)      |
| `422` | `ERR_VALIDATION_FAILED`            | Unprocessable Entity   | All routes with body, query, or UUID path parameters                                 | Protocol (ADR 0009)      |
| `423` | `ERR_ACCOUNT_LOCKED`               | Locked                 | `/auth/login`, `/auth/mfa/verify`, `/auth/mfa/step-up`                               | SRS (SR-1.2, UC-01)      |
| `428` | `ERR_PRECONDITION_REQUIRED`        | Precondition Required  | `/accounts/{id}/freeze`, `/accounts/{id}/unfreeze`                                   | Protocol (RFC 6585)      |
| `429` | `ERR_RATE_LIMITED`                 | Too Many Requests      | All `/api/v1/*` routes and `/health` (`Retry-After` header)                          | Protocol (RFC 6585)      |
| `500` | `ERR_INTERNAL`                     | Internal Server Error  | All routes (catch-all; never leaks stack trace or SQL)                               | Protocol (ADR 0002)      |
| `500` | `ERR_TX_ROLLBACK`                  | Internal Server Error  | Account creation and all atomic financial mutations                                  | SRS (SR-3.2, ADR 0007)   |
| `504` | `ERR_PAYMENT_GATEWAY_TIMEOUT`      | Gateway Timeout        | `POST /api/v1/payments` (5s timeout; hold released)                                  | SRS (SR-3.5, UC-07)      |

---

## 6. Shared Zod 4 Contracts & Generated Types (`ADR 0009`)

- **`@workspace/contracts` (`src/packages/contracts`):** Exposes subpath exports (`@workspace/contracts/common`, `@workspace/contracts/auth`, `@workspace/contracts/accounts`, `@workspace/contracts/transfers`, `@workspace/contracts/payments`, `@workspace/contracts/admin`) containing Zod 4 `z.strictObject` request/query schemas and `z.object` response schemas synced 1:1 with [`openapi.yaml`](./openapi.yaml).
- **`@workspace/api-types` (`src/packages/api-types/src/schema.d.ts`):** Generated exclusively by `pnpm api:types` (`openapi-typescript` reading `docs/ui-ux/openapi.yaml`) and consumed by `src/apps/web` via `openapi-fetch`. Never hand-edited.
- **Code-export transition:** Per [ADR 0009](../adr/0009-zod-contracts-and-openapi.md), `src/apps/api/src/openapi-export.ts` continuously verifies zero-infra Swagger export while preserving this hand-authored `docs/ui-ux/openapi.yaml` until `/api/v1` business controllers are registered in `S3-14`+. Once controllers exist, `pnpm openapi:export` becomes the single generator and CI enforces zero drift across both `docs/ui-ux/openapi.yaml` and `src/packages/api-types/src/schema.d.ts`.
