# User Interaction Flow Diagrams & End-to-End Specifications (`S3-05`)

**Project:** Secure Web-Based Banking System (`scmp401-2026-team-sigma`)
**Deliverable:** `S3-05` / Issue `#23`
**Owner / Author:** Lawand Bestoon (`@lawand2233`)
**Status:** Authoritative End-to-End Interaction Flow Specification (reconciled 1:1 with [`information_architecture.md`](./information_architecture.md), [`personas.md`](./personas.md), [`api_contract.md`](./api_contract.md), [`error_catalog.md`](./error_catalog.md), [`openapi.yaml`](./openapi.yaml), [`schema.sql`](../database/schema.sql), [ADRs `0002`–`0015`](../adr/README.md), and [SRS v2.1](../software_requirements_specification.md))

---

## 1. Purpose, Scope & Architectural Trust Boundary

This document accompanies the four swimlane user interaction flow diagrams under [`docs/ui-ux/flows/`](./flows/). Together, they trace every customer, staff, and auditor journey end-to-end across all **27 `/api/v1` OpenAPI operations**, proving visually and contractually that:

1. **Strict REST-Only SPA Boundary:** The React 19 SPA (`src/apps/web`) communicates **exclusively** with the Core Banking REST API (`src/apps/api` under `/api/v1/*`) over HTTPS/TLS 1.3 with `credentials: 'include'`. The browser NEVER connects to PostgreSQL, Redis, or the External Payment Gateway directly.
2. **Zero Browser Storage of Sensitive State ([Rule 04](../../.agents/rules/04-frontend-rbac-and-types.md)):** Access JWTs (`sigma_session` cookie: `HttpOnly; Secure; SameSite=Strict`), balances, roles, MFA challenge tokens, and one-time recovery provisioning URIs are NEVER stored in `localStorage`, `sessionStorage`, IndexedDB, or React Router `history.state`. Session truth comes exclusively from `GET /api/v1/auth/me`.
3. **Zero-Dead-End RFC 9457 Recovery:** Every error response (`400`, `401`, `403`, `404`, `409`, `412`, `422`, `423`, `428`, `429`, `500`, `504`) returns `application/problem+json` with `Cache-Control: no-store`, a frozen `ERR_*` code from the 41-code catalog ([`error_catalog.md`](./error_catalog.md)), and an exact `requestId` matching `X-Request-Id`. Every failure path in the UI renders an accessible `role="alert"` banner or dialog with a clear next action.
4. **Full Parity with Merged Sprint 3 Decisions:** All four flows incorporate accepted and proposed Sprint 3 ADRs and merged backend/web contracts, including [ADR 0012](../adr/0012-double-entry-ledger-and-gl-accounts.md) (GL counterparts and deferred commit triggers), [ADR 0013](../adr/0013-separation-of-duties-admin-auditor.md) (including Amendment `#125` staff KYC MFA recovery references), [ADR 0014](../adr/0014-mfa-re-enrolment-after-recovery.md) (one-time `totpProvisioningUri` QR re-enrolment), [ADR 0015](../adr/0015-account-freeze-blocks-owner-login.md) (account freeze atomically blocks owner login), payee `toAccountNumber` XOR `toAccountId` transfers (`#139`), and audited staff exact account lookup (`GET /api/v1/admin/accounts`).

---

## 2. Visual Notation, Swimlane Model & WCAG 2.1 AA Legend

Every diagram uses identical four-swimlane architecture and Warm Quiet Luxury styling (matching [`ia_map.drawio`](./ia_map.drawio)) exported directly from its committed `.drawio` XML source at `3350 × 2450 px`:

### 2.1 Four Horizontal Swimlanes

| Lane          | Component / Trust Zone                                       | Responsibilities Modeled                                                                                                                                                                                                                                                                                                                                                                                                       |
| :------------ | :----------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Lane 1**    | **Actor / React 19 SPA (`src/apps/web`)**                    | Untrusted browser presentation layer: canonical `APP_PATHS` routes, route guards (`PublicOnlyRoute`, `MfaChallengeRoute`, `ProtectedRoute`, `RoleRoute`, `<RoleGate>`), forms, confirmation/step-up/insufficient-funds dialogs, loading/empty/error states, and RFC 9457 `role="alert"` banners.                                                                                                                               |
| **Trust Bar** | **HTTPS / TLS 1.3 REST Boundary**                            | Explicit visual wall between Lane 1 and Lane 2 enforcing `/api/v1/*` only (`sigma_session`, `X-CSRF-Token`, UUID v4 `X-Idempotency-Key`, `X-Step-Up-Token`, `If-Match`, `If-None-Match`).                                                                                                                                                                                                                                      |
| **Lane 2**    | **API Gateway, Guards & Pipes (`src/apps/api · /api/v1/*`)** | Ordered NestJS pipeline: `RequestContextMiddleware` (`X-Request-Id`), Helmet/CORS, `AppThrottlerGuard` (`ThrottlerGuard`), `JwtAuthGuard`, `RolesGuard`, `CsrfGuard`, `IdempotencyInterceptor` (`@Idempotent()`), `ProblemDetailsValidationPipe` (`StandardSchemaValidationPipe` / Zod `z.strictObject` + amount-code rules), and `ProblemDetailsFilter`.                                                                      |
| **Lane 3**    | **Domain, Use Cases & Transaction Boundary**                 | Bounded-context services and pure DDD aggregates (`AuthService`, `AuthRecoveryService`, `StepUpMfaService`, `RiskEvaluationService`, `AccountsService`, `TransfersService`, `PaymentsService`, `AdminReportsService`, `AdminGovernanceService`, `OutboxWorkerService`), `Money` VO (`decimal.js`, `precision: 34`, `ROUND_HALF_EVEN`), `UnitOfWork`, `PaymentCircuitBreaker`, and External Payment Gateway.                    |
| **Lane 4**    | **Persistence, Cache & Outbox (PostgreSQL 18 + Redis 8)**    | Five isolated schemas (`auth_schema`, `accounts_schema`, `ledger_schema`, `risk_schema`, `audit_schema`), least-privilege login roles (`sigma_app_login` vs read-only `sigma_reporting_login`), durable lockout counters in PostgreSQL `users`, volatile Redis stores (`auth:session:*`, `auth:mfa_challenge:*`, `auth:step_up:*`, `auth:totp:used:*`, `sigma:throttle:*`), and append-only SHA-256 hash-chained `audit_logs`. |

### 2.2 Connector & WCAG 2.1 AA Non-Color Encoding Key

No state, role, or error is conveyed by color alone; every visual accent is paired with an explicit uppercase text tag:

| Visual Style               | Hex Tokens            | Semantic Meaning                                                                                                      | Companion Text Tags                                                                  |
| :------------------------- | :-------------------- | :-------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- |
| **Solid Deep Pine** `━━▶`  | `#1E4337` / `#EAF2EE` | Primary authenticated request, read query, or core orchestration                                                      | `[PUBLIC]`, `[SESSION]`, `[INGRESS]`, `[TX BOUNDARY]`, `[ASYNC WORKER]`              |
| **Solid Sage** `━━▶`       | `#166534` / `#EFF7F1` | Customer success path, deposit/transfer commit, or read-only reporting                                                | `[CUSTOMER]`, `[SUCCESS]`, `[LOW T≥75]`, `[MEDIUM 50≤T<75]`, `[BRANCH A]`            |
| **Solid Terracotta** `━━▶` | `#9A3412` / `#FDF4EC` | MFA challenge, credential recovery, cooldown cap, step-up MFA, hold placement, or shared governance                   | `[MFA-PENDING]`, `[RECOVERY]`, `[STEP-UP MFA]`, `[BRANCH B]`, `[HIGH 30≤T<50]`       |
| **Dashed Crimson** `╌╌▶`   | `#991B1B` / `#FDF1F1` | Validation/business rejection, lockout, freeze, gateway failure, rollback, RBAC denial, or `BANK_STAFF`-only boundary | `[LOCKED / FROZEN]`, `[CRITICAL T<30]`, `[BANK_STAFF ONLY]`, `[ADR 0013]`, `[ERR_*]` |

---

## 3. Complete 27 / 27 OpenAPI Endpoint & Flow Crosswalk

Every business endpoint in [`docs/ui-ux/openapi.yaml`](./openapi.yaml) is explicitly covered across Flows 1–4 (**27 / 27 covered, 0 orphaned**):

|  #  | HTTP Method & Path                              | OpenAPI `operationId`            | Primary Flow(s)                                                | SRS / ADR Trace                                           |
| :-: | :---------------------------------------------- | :------------------------------- | :------------------------------------------------------------- | :-------------------------------------------------------- |
|  1  | `POST /api/v1/auth/login`                       | `login`                          | **Flow 1**                                                     | `UR-1`, `SR-1.1`, `SR-1.2`, `UC-01`, `ADR 0015`           |
|  2  | `POST /api/v1/auth/mfa/verify`                  | `verifyMfa`                      | **Flow 1**                                                     | `UR-1`, `SR-1.1`, `SR-1.2`, `UC-01`                       |
|  3  | `POST /api/v1/auth/mfa/step-up`                 | `requestStepUpMfa`               | **Flow 3**, **Flow 4**                                         | `SR-1.4`, `SR-1.5`, `SR-3.4`, `SR-4.4`, `ADR 0013`        |
|  4  | `GET /api/v1/auth/me`                           | `getCurrentUser`                 | **Flow 2** (referenced in Flows 1, 4)                          | `SR-1.1`                                                  |
|  5  | `POST /api/v1/auth/logout`                      | `logout`                         | **Flow 2**                                                     | `SR-1.1`                                                  |
|  6  | `POST /api/v1/auth/recover/password/request`    | `requestPasswordRecovery`        | **Flow 1**                                                     | `UR-8`, `SR-1.3`, `UC-08`                                 |
|  7  | `POST /api/v1/auth/recover/password/confirm`    | `confirmPasswordRecovery`        | **Flow 1**                                                     | `UR-8`, `SR-1.3`, `UC-08`                                 |
|  8  | `POST /api/v1/auth/recover/mfa`                 | `recoverMfa`                     | **Flow 1**                                                     | `UR-8`, `SR-1.4`, `UC-08`, `ADR 0014`                     |
|  9  | `POST /api/v1/auth/recover/mfa/staff-reference` | `issueStaffKycRecoveryReference` | **Flow 4** (feeds Flow 1)                                      | `SR-1.4`, `UC-08`, `ADR 0013` (`#125`)                    |
| 10  | `POST /api/v1/auth/recover/unlock`              | `unlockUserAccount`              | **Flow 4** (exits Flow 1 `/locked`)                            | `SR-1.5`, `UC-08`, `ADR 0013`, `ADR 0015`                 |
| 11  | `POST /api/v1/accounts`                         | `createAccount`                  | **Flow 1** (Customer), **Flow 4** (`BANK_STAFF` `ownerUserId`) | `UR-2`, `SR-2.1`–`2.3`, `DR-3`, `UC-02`, `ADR 0012`       |
| 12  | `GET /api/v1/accounts/me`                       | `listMyAccounts`                 | **Flow 2**                                                     | `UR-3`, `SR-3.3`, `UC-04`                                 |
| 13  | `GET /api/v1/accounts/{accountId}`              | `getAccountById`                 | **Flow 2**, **Flow 4**                                         | `UR-3`, `SR-3.3`, `UC-04`, `UC-10`                        |
| 14  | `GET /api/v1/transactions/history`              | `getTransactionHistory`          | **Flow 2**, **Flow 4**                                         | `UR-3`, `SR-3.3`, `UC-04`, `UC-09`                        |
| 15  | `POST /api/v1/accounts/{accountId}/deposits`    | `createDeposit`                  | **Flow 2**                                                     | `UR-4`, `SR-3.2`, `DR-1`, `DR-3`, `UC-05`, `ADR 0012`     |
| 16  | `POST /api/v1/accounts/{accountId}/withdrawals` | `createWithdrawal`               | **Flow 2**                                                     | `UR-5`, `SR-2.2`, `SR-2.3`, `SR-3.1`, `UC-03`, `ADR 0007` |
| 17  | `POST /api/v1/transfers`                        | `createTransfer`                 | **Flow 3**                                                     | `UR-6`, `SR-3.4`, `DR-2`, `UC-06`, `ADR 0004`, `ADR 0007` |
| 18  | `GET /api/v1/transfers/{transferId}`            | `getTransferById`                | **Flow 3** (linked from Flows 2, 4)                            | `UR-6`, `SR-3.4`, `UC-06`                                 |
| 19  | `GET /api/v1/merchants`                         | `listMerchants`                  | **Flow 3**, **Flow 4**                                         | `UR-7`, `SR-3.5`, `UC-07`                                 |
| 20  | `POST /api/v1/payments`                         | `createPayment`                  | **Flow 3**                                                     | `UR-7`, `SR-3.5`, `DR-2`, `UC-07`, `ADR 0007`, `ADR 0012` |
| 21  | `GET /api/v1/payments/{paymentId}`              | `getPaymentById`                 | **Flow 3** (linked from Flows 2, 4)                            | `UR-7`, `SR-3.5`, `UC-07`                                 |
| 22  | `GET /api/v1/admin/accounts`                    | `lookupAdminAccounts`            | **Flow 4**                                                     | `UR-9`, `SR-4.4`, `UC-09`, `UC-10`                        |
| 23  | `POST /api/v1/accounts/{accountId}/freeze`      | `freezeAccount`                  | **Flow 4**                                                     | `UR-9`, `SR-4.4`, `UC-10`, `ADR 0013`, `ADR 0015`         |
| 24  | `POST /api/v1/accounts/{accountId}/unfreeze`    | `unfreezeAccount`                | **Flow 4** (`BANK_STAFF` ONLY)                                 | `SR-1.5`, `SR-4.4`, `UC-10`, `ADR 0013`, `ADR 0015`       |
| 25  | `GET /api/v1/admin/reports/financial-summary`   | `getFinancialSummaryReport`      | **Flow 4**                                                     | `UR-9`, `SR-4.2`, `UC-09`, `ADR 0003`                     |
| 26  | `GET /api/v1/admin/reports/security-audit`      | `getSecurityAuditReport`         | **Flow 4**                                                     | `UR-9`, `SR-4.2`, `DR-4`, `UC-09`, `ADR 0003`, `ADR 0005` |
| 27  | `GET /api/v1/admin/reports/risk-exposure`       | `getRiskExposureReport`          | **Flow 4**                                                     | `UR-9`, `SR-2.4`, `SR-4.3`, `UC-09`, `ADR 0003`           |

---

## 4. Flow 1 — Pre-Provisioned Onboarding, 2-Step MFA, Recovery & Risk-Aware Account Creation

- **Diagram Export:** [`flows/01-registration-risk-mfa.png`](./flows/01-registration-risk-mfa.png)
- **Editable Draw.io Source:** [`flows/01-registration-risk-mfa.drawio`](./flows/01-registration-risk-mfa.drawio)
- **SRS & ADR Trace:** `UR-1`, `UR-2`, `UR-8`, `SR-1.1`–`SR-1.4`, `SR-2.1`–`SR-2.3`, `DR-3`, `UC-01`, `UC-02`, `UC-08`, [ADR 0002](../adr/0002-error-model-and-error-codes.md), [ADR 0005](../adr/0005-outbox-worker-and-audit-hash-chain.md), [ADR 0012](../adr/0012-double-entry-ledger-and-gl-accounts.md), [ADR 0014](../adr/0014-mfa-re-enrolment-after-recovery.md), [ADR 0015](../adr/0015-account-freeze-blocks-owner-login.md)

![Flow 1: Onboarding, 2-Step MFA, Recovery & Risk-Aware Account Creation](./flows/01-registration-risk-mfa.png)

### 4.1 Step-by-Step Walkthrough

1. **Pre-Provisioned Onboarding (`/onboarding`):** Milestone 3 intentionally does **not** expose `POST /api/v1/auth/register`. Customer passwords (`BCrypt` cost `12`), verified KYC status, and encrypted TOTP secrets (`AES-256-GCM`, 6 digits, 30s window) are pre-provisioned/seeded prior to login ([`seed.sql`](../database/seed.sql), [`personas.md`](./personas.md)). `/onboarding` guides users to `/login` and post-login `POST /api/v1/accounts` (`UC-02`).
2. **Authentication & 2-Step MFA (`POST /api/v1/auth/login` → `POST /api/v1/auth/mfa/verify`):**
   - `AppThrottlerGuard` (Redis `sigma:throttle:*`) enforces `5 req/min` on all public auth/recovery routes (`429 ERR_RATE_LIMITED` + `Retry-After`).
   - Account state check runs before factor verification: `users.auth_status == FROZEN` returns `403 ERR_ACCOUNT_FROZEN` (stays on `/login` with Staff compliance clearance notice per [ADR 0015](../adr/0015-account-freeze-blocks-owner-login.md)); `LOCKED` returns `423 ERR_ACCOUNT_LOCKED` + `Retry-After` (`900s`) and navigates to `/locked`.
   - Wrong password (verified with timing-equalized BCrypt-12) OR wrong TOTP returns uniform **`401 ERR_INVALID_CREDENTIALS`** (never `ERR_INVALID_MFA`), durably incrementing `failed_login_count` (5-minute rolling window) in PostgreSQL `auth_schema.users`. On the **3rd failure within 5 minutes**, the user transitions to `LOCKED` for `15 min`, emits `auth.account_locked` to `outbox_events`, triggers a customer lockout alert, and returns `423 ERR_ACCOUNT_LOCKED`.
   - When Step 1 succeeds without an inline `totpCode`, the backend stores a 5-minute Redis `auth:mfa_challenge:<sha256>` record and returns `{ mfaRequired: true, challengeToken, challengeExpiresAt }`. The SPA keeps the challenge strictly in **JS memory** (never router `location.state`, `history.state`, or browser storage) for `/mfa/verify`.
   - On valid 6-digit TOTP verification (with Redis `auth:totp:used:<userId>:<step>` preventing same-step OTP replay), the server creates a PostgreSQL `sessions` row and Redis `auth:session:<jti>` + `auth:user_sessions:<userId>` cache entry (`15m` sliding idle TTL, `8h` absolute TTL), sets `sigma_session` (`HttpOnly; Secure; SameSite=Strict; Path=/`) and readable `sigma_csrf` cookies, emits `auth.login_succeeded`, and routes `CUSTOMER` → `/dashboard` or `BANK_STAFF`/`ADMIN_AUDITOR` → `/admin/reports/risk`.
3. **Self-Service Recovery Shortcuts (`UC-08`, `SR-1.3`, `SR-1.4`, `ADR 0014` — `AuthRecoveryService`):**
   - **Password Recovery (`/recover/password`):** `POST /auth/recover/password/request` returns non-enumerating `202 Accepted`, stores a 15-minute single-use `SHA-256` hash of a 256-bit token in `auth_schema.recovery_tokens`, and emits `auth.password_recovery_requested`. The emailed link passes `#token=<hex>` in the URL **fragment** (never query string); the SPA strips it immediately via `history.replaceState` with `Referrer-Policy: no-referrer`. `POST /auth/recover/password/confirm` blocks `FROZEN` users (`403 ERR_ACCOUNT_FROZEN`), enforces token validity/`<= 3` attempts (`400 ERR_RECOVERY_TOKEN_INVALID`), checks the **last 5 passwords** in `password_history` (`422 ERR_PASSWORD_REUSE_NOT_ALLOWED`), updates BCrypt-12, **revokes all sessions** (DB in-tx + Redis post-commit), and emits `auth.password_reset_completed`.
   - **MFA Recovery (`/recover/mfa`):** `POST /auth/recover/mfa` blocks `FROZEN` users (`403 ERR_ACCOUNT_FROZEN`) and enforces the `<= 3` failed-recovery limit (`400 ERR_RECOVERY_TOKEN_INVALID`), validates a single-use 10-character HMAC-SHA256 `BACKUP_CODE` in `auth_schema.mfa_backup_codes` or staff-issued 15-minute `KYC-CLR-…` SHA-256 reference (`STAFF_KYC_VERIFICATION`, Flow 4), replaces the `AES-256-GCM` TOTP secret, **revokes all sessions**, activates the **24-hour `$200.00/day` outbound cooldown**, emits `auth.mfa_recovery_completed` (failures emit `auth.mfa_recovery_failed` / `auth.recovery_limit_exceeded`), and returns a one-time `totpProvisioningUri` (`Cache-Control: no-store`, redacted from logs, rendered as QR + manual Base32 secret in memory only and dropped on exit per [ADR 0014](../adr/0014-mfa-re-enrolment-after-recovery.md)).
4. **Risk-Aware Account Creation (`POST /api/v1/accounts`, `UC-02`):**
   - Cross-user `CUSTOMER` requests specifying another user's `ownerUserId` fail with `403 ERR_FORBIDDEN_RESOURCE` + `auth.forbidden_resource` audit; `BANK_STAFF` specifying a missing `ownerUserId` receives `404 ERR_NOT_FOUND`.
   - Pure `risk/domain/` (`RiskEvaluationService`) computes:
     $$T = \mathrm{clamp}(K_{\mathrm{KYC}}[0..40] + H_{\mathrm{credit}}[0..35] + B_{\mathrm{tenure}}[0..25] - F_{\mathrm{flags}},\, 0,\, 100)$$
   - Eligibility & limits matrix:

| Trust Tier     | Score Range    | `CURRENT` Account                               | `SAVINGS` Account                                                                                                                  | Seeded Persona            |
| :------------- | :------------- | :---------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- | :------------------------ |
| **`CRITICAL`** | `T < 30`       | Rejected (`422 ERR_KYC_MANUAL_REVIEW_REQUIRED`) | Rejected (`422 ERR_KYC_MANUAL_REVIEW_REQUIRED`)                                                                                    | Ephemeral (`T = 22`)      |
| **`HIGH`**     | `30 <= T < 50` | Rejected (`422 ERR_RISK_THRESHOLD_EXCEEDED`)    | Allowed if `openingDeposit >= $100.00` (else `422 ERR_MIN_BALANCE_FLOOR`); `L_max = $0.00`, `B_min = $100.00`, `2.50%` annual rate | High-Risk Bob (`T = 42`)  |
| **`MEDIUM`**   | `50 <= T < 75` | Allowed (`L_max = $200.00`)                     | Allowed (`openingDeposit >= $100.00`)                                                                                              | Ephemeral (`T = 60`)      |
| **`LOW`**      | `T >= 75`      | Allowed (`L_max = $500.00`)                     | Allowed (`openingDeposit >= $100.00`)                                                                                              | Low-Risk Alice (`T = 88`) |

- Risk rejections write separate-tx `risk.kyc_manual_review_required` or `risk.account_opening_rejected` audit events. Opening deposits `> $50,000.00` fail with `422 ERR_DEPOSIT_CEILING_EXCEEDED` + separate-tx `aml.flagged`. Eligible creations run inside a single `READ COMMITTED` commit: persist `risk_evaluations` + `risk.account_opening_approved`, insert `accounts_schema.accounts` at `0.0000` (`version = 1`), post balanced opening `DEPOSIT` (`DEBIT CASH_CLEARING` / `CREDIT account`) and set the opening balance + `account_daily_balances` without incrementing `version` (returning strong `ETag: "v1"`; verified at commit by `trg_accounts_opening_floor` and `trg_accounts_balance_matches_journal`), flag `amlFlagged = true` + `aml.flagged` if `>= $10,000.00`, and write `outbox_events` (`account.created`). _(Note: seeded baseline accounts in `seed.sql` carry `version = 2` from their separate seed deposit step.)_

---

## 5. Flow 2 — Customer Dashboard, Conditional ETag Reads, History & Quick Cash Operations

- **Diagram Export:** [`flows/02-customer-dashboard.png`](./flows/02-customer-dashboard.png)
- **Editable Draw.io Source:** [`flows/02-customer-dashboard.drawio`](./flows/02-customer-dashboard.drawio)
- **SRS & ADR Trace:** `UR-3`, `UR-4`, `UR-5`, `SR-2.3`, `SR-3.1`–`SR-3.3`, `DR-1`, `DR-3`, `UC-03`, `UC-04`, `UC-05`, [ADR 0002](../adr/0002-error-model-and-error-codes.md), [ADR 0004](../adr/0004-idempotency-processing.md), [ADR 0006](../adr/0006-money-arithmetic.md), [ADR 0007](../adr/0007-concurrency-control-for-ledger-writes.md), [ADR 0012](../adr/0012-double-entry-ledger-and-gl-accounts.md)

![Flow 2: Customer Dashboard, Conditional ETag Reads, History & Cash Operations](./flows/02-customer-dashboard.png)

### 5.1 Step-by-Step Walkthrough

1. **Session Hydration & Logout (`GET /api/v1/auth/me`, `POST /api/v1/auth/logout`):**
   - Cold load queries `GET /api/v1/auth/me` via TanStack Query (zero `localStorage`), sliding the Redis `auth:session:<jti>` idle TTL back to `15 min` (bounded by the `8h` absolute ceiling). Expired or revoked sessions return `401 ERR_UNAUTHORIZED_ACCESS` and transition to `/session-expired` → `/login`.
   - When `recoveryCooldownUntil > now`, the Customer Shell displays a persistent Terracotta warning banner notifying the customer of the `$200.00/day` outbound cap.
   - Sign out calls `POST /api/v1/auth/logout` (`X-CSRF-Token`), revoking the PostgreSQL session, immediately evicting `auth:session:<jti>` in Redis, clearing `sigma_session` and `sigma_csrf`, emitting `auth.logout_completed`, returning `204 No Content`, and navigating to `/login`.
2. **Account Portfolio & Conditional Caching (`GET /api/v1/accounts/me`, `GET /api/v1/accounts/:accountId`):**
   - `GET /api/v1/accounts/me` returns an offset-paginated list (`page`, `pageSize`, `total`, `hasMore`, `Cache-Control: no-store`). Renders `CURRENT` and `SAVINGS` cards using server-authoritative decimal strings (`tabular-nums`, `ROUND_HALF_EVEN` display, zero browser arithmetic), Trust Tier badge (never raw numeric score), `overdraftLimit` (`$500.00`/`$200.00`/`$0.00`), `minBalanceFloor` (`$100.00`), `interestRate` (`2.50%` nominal annual rate, credited monthly via $I = B_{\min,\mathrm{daily}} \times 0.025 / 12$), and `availableBalance`.
   - `GET /api/v1/accounts/:accountId` returns strong `ETag: "v<n>"` with `Cache-Control: no-store` and supports `If-None-Match` → `304 Not Modified`. Cross-owner IDOR attempts return `403 ERR_FORBIDDEN_RESOURCE` and append an `auth.forbidden_resource` security alert to the outbox; unknown UUIDs return `404 ERR_NOT_FOUND`.
3. **Cursor-Paginated Transaction History (`GET /api/v1/transactions/history`):**
   - Supports opaque `cursor` / `nextCursor` / `hasMore` (`pageSize <= 100`) and filters (`accountId`, `transactionType`, `status`, UTC `from`/`to`; `from > to` → `422 ERR_INVALID_DATE_RANGE`).
   - Explicitly renders **Loading** (skeleton rows), **Empty**, and **Error** (`role="alert"` RFC 9457 banner with Retry) states.
4. **Quick Deposit & Withdrawal Modals (`POST /accounts/:id/deposits`, `POST /accounts/:id/withdrawals`):**
   - Both send `X-CSRF-Token` + once-per-intent UUID v4 `X-Idempotency-Key` (reused identically on retry). Submit is disabled while `isPending`; balances are NEVER optimistically updated (TanStack Query keys invalidate only on `201 Created`).
   - **Deposit (`SR-3.2`):** invalid string → `422 ERR_INVALID_DEPOSIT_AMOUNT`; `> $50,000.00` → atomic reject `422 ERR_DEPOSIT_CEILING_EXCEEDED` + separate-tx `aml.flagged`; non-`ACTIVE` or rollback failure → separate-tx `account.deposit_failed`; `>= $10,000.00` → `amlFlagged: true` + same-tx `aml.flagged`. Commits `DEBIT CASH_CLEARING` / `CREDIT account`, `account_daily_balances`, `idempotency_keys`, and `outbox_events` (`account.deposit_completed`).
   - **Withdrawal (`SR-3.1`):** invalid string → `422 ERR_INVALID_AMOUNT`; `SELECT ... FOR UPDATE` serializes concurrent withdrawals (proving the mandatory `$200 + $500` overdraft concurrent `$400` race); UTC daily cap `> $2,000.00` → `422 ERR_DAILY_LIMIT_EXCEEDED`; Current `< -L_max` or Savings `< $100.00` → `422 ERR_INSUFFICIENT_FUNDS` (opens accessible `InsufficientFundsDialog`, backstopped by `trg_accounts_debit_within_floor`); non-`ACTIVE` → `409 ERR_ACCOUNT_STATE_INVALID`; lock timeout → `409 ERR_CONCURRENT_TX_CONFLICT`; failed attempts write separate-tx `account.withdrawal_failed`. Commits `DEBIT account` / `CREDIT CASH_CLEARING`, `account_daily_balances`, `idempotency_keys`, and `outbox_events` (`account.withdrawal_completed`).

---

## 6. Flow 3 — Atomic Double-Entry Transfers, Merchant Bill Payments, Overdraft & Gateway Recovery

- **Diagram Export:** [`flows/03-transfer-payment-overdraft.png`](./flows/03-transfer-payment-overdraft.png)
- **Editable Draw.io Source:** [`flows/03-transfer-payment-overdraft.drawio`](./flows/03-transfer-payment-overdraft.drawio)
- **SRS & ADR Trace:** `UR-6`, `UR-7`, `SR-1.4`, `SR-2.2`, `SR-2.3`, `SR-3.4`, `SR-3.5`, `DR-1`–`DR-3`, `UC-06`, `UC-07`, [ADR 0002](../adr/0002-error-model-and-error-codes.md), [ADR 0004](../adr/0004-idempotency-processing.md), [ADR 0006](../adr/0006-money-arithmetic.md), [ADR 0007](../adr/0007-concurrency-control-for-ledger-writes.md), [ADR 0012](../adr/0012-double-entry-ledger-and-gl-accounts.md)

![Flow 3: Atomic Double-Entry Transfers, Merchant Bill Payments, Overdraft & Gateway Recovery](./flows/03-transfer-payment-overdraft.png)

### 6.1 Shared Financial Client Guardrails

- Strict decimal string regex `/^(0|[1-9]\d{0,14})(\.\d{1,2})?$/` (zero `number` / `parseFloat` / `<input type="number">`).
- UUID v4 `X-Idempotency-Key` generated once per submit intent (`crypto.randomUUID()`) and preserved identically across retries; reset only on success or form-intent change.
- Submit disabled while `isPending`; zero optimistic balance mutation; zero receipt data passed via React Router `location.state`.

### 6.2 Branch A — Atomic Double-Entry Transfer (`POST /api/v1/transfers`)

1. **Form, Destination & Step-Up MFA:** Customer chooses `fromAccountId` and enters `toAccountNumber` (e.g., `SIGMA-000002`) **XOR** `toAccountId` (UUID) with zero recipient owner-name disclosure. Every transfer opens `ConfirmationDialog`; transfers with `amount > $2,500.00` (or receiving `403 ERR_STEP_UP_MFA_REQUIRED`) open `StepUpMfaDialog` → `POST /api/v1/auth/mfa/step-up` (`action: 'TRANSFER'`, bound payload hash matching the exact destination field and amount) → 5-minute single-use `X-Step-Up-Token` stored in Redis `auth:step_up:<sha256>`.
2. **Pre-Transaction & Domain Rejections (Outside DB Locks — [ADR 0007](../adr/0007-concurrency-control-for-ledger-writes.md)):**
   - `from === to` → `422 ERR_SELF_TRANSFER_NOT_ALLOWED` (rejected before opening a DB transaction).
   - For transfers `> $2,500.00`, `TransfersService` runs read-only pre-flight checks (ownership, destination, daily limits, capacity) so deterministic domain errors never burn the single-use token, then atomically verifies and consumes `X-Step-Up-Token` in Redis (Lua `GET+DEL`) **before** opening the row-locked `READ COMMITTED` transaction (zero Redis I/O inside DB locks).
   - Missing, `FROZEN`, or `CLOSED` destination → uniform non-enumerating `422 ERR_INVALID_DESTINATION_ACCOUNT`.
   - Cumulative UTC daily transfers `> $5,000.00` → `422 ERR_DAILY_LIMIT_EXCEEDED`.
   - Active 24h MFA-reset cooldown outbound total `> $200.00/day` → `422 ERR_RECOVERY_COOLDOWN_LIMIT`.
   - Overdraft (`-L_max`) or Savings floor (`$100.00`) breach → `422 ERR_INSUFFICIENT_FUNDS` (`InsufficientFundsDialog`).
3. **Deadlock-Free ACID Commit ([ADR 0007](../adr/0007-concurrency-control-for-ledger-writes.md)):** Inside one `READ COMMITTED` transaction (`SET LOCAL lock_timeout`), locks both accounts via `SELECT ... FOR UPDATE` in **ascending Account ID order**, verifies idempotency (`Idempotent-Replayed: true` on identical replay, `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` on altered body), debits `from` (`-M`), credits `to` (`+M`), writes balanced `journal_entries` ($\sum \text{debits} = \sum \text{credits} = M$), `idempotency_keys`, and `outbox_events` (`transfer.completed`; `>= $10,000.00` sets `amlFlagged = true` + `aml.flagged`) in one commit.
4. **Lock Contention & Receipt:** SQLSTATE `55P03`/`40P01`/`40001` rolls back completely, writes a separate-tx `transfer.failed` audit, and returns `409 ERR_CONCURRENT_TX_CONFLICT` (_"Retry with same idempotency key"_; for transfers `> $2,500.00`, the single-use step-up proof was already consumed pre-tx, so retry obtains a fresh `X-Step-Up-Token`). On `201 Created`, navigates to `/receipts/transfer/:transferId` and fetches fresh via `GET /api/v1/transfers/:transferId`.

### 6.3 Branch B — Three-Phase Bill / Merchant Payment (`GET /api/v1/merchants` → `POST /api/v1/payments`)

1. **Strict Contract Payload & Pre-Hold Circuit Gate:** `GET /api/v1/merchants` returns offset-paginated active billers (`page`, `pageSize`, `total`, `hasMore`). Submission sends strictly `{ fromAccountId, merchantId, invoiceReference, amount }` (`z.strictObject`; never any test/simulation flag in payload). Before opening Phase 1, `PaymentsService` checks idempotency replay and `PaymentCircuitBreaker.tryAcquireAttempt()` (`CLOSED` / `OPEN` after `5` consecutive infra failures / single-flight `HALF_OPEN`); if `OPEN`, it fast-fails immediately with **`504 ERR_PAYMENT_GATEWAY_TIMEOUT`** + pre-hold `payment.failed` audit and **zero DB hold**.
2. **Phase 1 Transaction (Hold Placement):** Locks advisory idempotency key + source account (`SELECT ... FOR UPDATE`), verifies active registered merchant (`422 ERR_INVALID_MERCHANT`), checks capacity for `totalAmount = P + Fee` (`422 ERR_INSUFFICIENT_FUNDS`) and 24h cooldown cap (`422 ERR_RECOVERY_COOLDOWN_LIMIT`), inserts `PENDING_SETTLEMENT` hold + transaction with **zero journal legs** ([ADR 0012](../adr/0012-double-entry-ledger-and-gl-accounts.md)), and commits Phase 1 before any network I/O.
3. **Phase 2 (Outside Any DB Transaction):** Calls the External Payment Gateway over TLS 1.3 propagating `X-Request-Id` with a strict `5s` `AbortController` timeout.
4. **Phase 3 Settlement or Compensating Release:**
   - **`SETTLED`:** Calls `circuitBreaker.recordSuccess()`, runs atomic finalize tx debiting source (`P + Fee`) **before** marking hold `COMPLETED` (`trg_accounts_verify_hold_settlement`), posts `DEBIT source (P + Fee)` / `CREDIT MERCHANT_SETTLEMENT (P)` / `CREDIT FEE_INCOME (Fee if > 0)`, writes `idempotency_keys` and `outbox_events` (`payment.completed`; `totalAmount >= $10,000.00` sets `amlFlagged = true` + `aml.flagged`) → `201 Created` → `/receipts/payment/:paymentId` (`GET /api/v1/payments/:paymentId`).
   - **`DECLINED`:** Calls `circuitBreaker.recordSuccess()` (business decline proves the gateway is responsive and does NOT trip the circuit breaker), runs compensating atomic tx marking `FAILED` and releasing `PENDING_SETTLEMENT` hold, writes separate-tx `payment.failed` audit (`reasonCode: ERR_PAYMENT_DECLINED`) → `422 ERR_PAYMENT_DECLINED`.
   - **`TIMEOUT / 5xx`:** Calls `circuitBreaker.recordInfraFailure()`, runs compensating atomic tx releasing the hold, writes separate-tx `payment.failed` audit (`reasonCode: ERR_PAYMENT_GATEWAY_TIMEOUT`) → **`504 ERR_PAYMENT_GATEWAY_TIMEOUT`**. The SPA renders a **caution** RFC 9457 banner advising that gateway settlement outcome is uncertain (the bank will reconcile) and **not to immediately retry the same invoice**, linking to `/transactions`.

---

## 7. Flow 4 — Admin RBAC, Read-Only Risk & Audit Reports, Governance & Outbox Hash Chain

- **Diagram Export:** [`flows/04-admin-audit-risk-freeze.png`](./flows/04-admin-audit-risk-freeze.png)
- **Editable Draw.io Source:** [`flows/04-admin-audit-risk-freeze.drawio`](./flows/04-admin-audit-risk-freeze.drawio)
- **SRS & ADR Trace:** `UR-9`, `SR-1.4`, `SR-1.5`, `SR-2.4`, `SR-4.1`–`SR-4.4`, `DR-4`, `UC-08`, `UC-09`, `UC-10`, [ADR 0003](../adr/0003-database-roles-and-schema-isolation.md), [ADR 0005](../adr/0005-outbox-worker-and-audit-hash-chain.md), [ADR 0013](../adr/0013-separation-of-duties-admin-auditor.md), [ADR 0015](../adr/0015-account-freeze-blocks-owner-login.md)

![Flow 4: Admin RBAC, Read-Only Risk/Audit Reports, Governance & Outbox Hash Chain](./flows/04-admin-audit-risk-freeze.png)

### 7.1 Step-by-Step Walkthrough

1. **RBAC Gate (`SR-4.1`):** `CUSTOMER` attempting any `/admin/*` UI route or administrative endpoint receives **`403 ERR_FORBIDDEN_ROLE`**, triggers an `auth.forbidden_role` security audit alert, and is redirected to `/forbidden`. `BANK_STAFF` and `ADMIN_AUDITOR` enter the Staff/Auditor Shell (`/admin` → `/admin/reports/risk`).
2. **Read-Only Reports & Tamper-Evident Exports (`sigma_reporting_login`, [ADR 0003](../adr/0003-database-roles-and-schema-isolation.md)):**
   - All reporting queries execute on the isolated `sigma_reporting_login` pool (`SELECT`-only grants on views, never joining a write transaction):
     - **Risk Exposure (`GET /admin/reports/risk-exposure`):** Computes $EL = PD(T) \times EAD \times LGD$ ($LGD = 0.75$, $PD \in \{0.02, 0.10, 0.25, 0.50\}$) and $NRP = GP - EL$, highlighting `consecutiveNegativeCycles >= 2` (`L_max -> $0.00`, `overdraftSuspended = true`).
     - **Financial Summary (`GET /admin/reports/financial-summary?from=&to=`):** Aggregates deposits, withdrawals, transfers, payments + fees, failed transactions, and AML counts (`reversed_transaction_id IS NULL` prevents double-counting; `from > to` → `422 ERR_INVALID_DATE_RANGE`).
     - **Security Audit & Cross-Account Ledger (`/admin/reports/audit`):** Queries cursor-paginated SHA-256 hash-chained `audit_logs` (`GET /admin/reports/security-audit`, filters `amlOnly`, `action`, `outcome`) alongside cross-account ledger history (`GET /transactions/history`) and registered merchants (`GET /merchants`).
   - **Audit Logging & Exports (`format=json|csv|pdf`):** Logs `admin.report_generated` on JSON views and `admin.report_exported` on CSV/PDF downloads via the write pool; CSV/PDF responses attach an **`X-Content-SHA256`** integrity checksum header.
3. **Account Inspection & Separation-of-Duties Governance (`/admin/accounts`, [ADR 0013](../adr/0013-separation-of-duties-admin-auditor.md), [ADR 0015](../adr/0015-account-freeze-blocks-owner-login.md)):**
   - Staff/auditors locate accounts via exact `accountNumber` XOR `userId` (`GET /api/v1/admin/accounts`, `no-store`, audited via `admin.account_lookup`) or direct UUID (`GET /api/v1/accounts/:accountId`), receiving strong **`ETag: "v<n>"`**.
   - **Freeze (`BANK_STAFF` + `ADMIN_AUDITOR`):** Opens confirmation dialog (`reasonCode`, `notes`) + `StepUpMfaDialog` (`ACCOUNT_FREEZE`) → `POST /accounts/:id/freeze` with `If-Match: "v<n>"` + `X-Step-Up-Token`. `AdminGovernanceService` pre-flights `404` / `412` (stale ETag) / `409` (non-`ACTIVE`) **before** consuming the single-use step-up proof, then runs a `READ COMMITTED` tx with deadlock-free lock order **`account row → user row`**: updates `accounts` (`ACTIVE → FROZEN`, `version + 1`), calls `SessionRevocationPort.freezeUserInTx` + `revokeSessionsInTx` to set `users.auth_status = 'FROZEN'` (blocking login per ADR 0015) and revoke PostgreSQL `sessions` in-tx, and commits `outbox_events` (`account.frozen` with `ownerAuthStatus`). Strictly **post-commit** (ADR 0007), it evicts owner `auth:session:<jti>` keys from Redis via `evictRevokedSessionsFromCache`. Handles `428 ERR_PRECONDITION_REQUIRED`, `412 ERR_PRECONDITION_FAILED` (reload latest ETag), `409 ERR_ACCOUNT_STATE_INVALID`, and `403 ERR_STEP_UP_MFA_REQUIRED`.
   - **Unfreeze (`[BANK_STAFF ONLY]` — ADR 0013):** Hidden from `ADMIN_AUDITOR` via `<RoleGate allowed={[ROLES.BANK_STAFF]}>` (accompanied by an explicit ADR 0013 boundary badge); direct API calls by `ADMIN_AUDITOR` return **`403 ERR_FORBIDDEN_ROLE`**. `BANK_STAFF` submits `If-Match: "v<n>"` + `reasonCode` + mandatory `complianceReference` (no step-up token) → matching lock order **`account row → user row`** → transitions `FROZEN → ACTIVE`, calls `SessionRevocationPort.releaseUserFreezeInTx` (restores `users.auth_status = 'ACTIVE'` **only if zero other accounts of that owner remain `FROZEN`** per ADR 0015), revokes stale DB sessions in-tx, commits dual-logged `account.unfrozen` (outbox + sanitized operational log), evicts Redis JTIs **post-commit**, and returns the new `ETag`.
   - **Early Unlock (`BANK_STAFF` + `ADMIN_AUDITOR`):** `StepUpMfaDialog` (`ACCOUNT_UNLOCK`) → `POST /auth/recover/unlock` transitions `LOCKED → ACTIVE` + audits `auth.account_unlocked`; explicitly **rejects `FROZEN` users** (auditing `auth.unlock_rejected_frozen`) so `ADMIN_AUDITOR` cannot lift a freeze through unlock.
   - **Staff KYC MFA Recovery Reference (`BANK_STAFF` + `ADMIN_AUDITOR`, ADR 0013 Amendment `#125`):** `StepUpMfaDialog` (`MFA_RECOVERY_REFERENCE`) → `POST /auth/recover/mfa/staff-reference` (`201 Created`, rejects self-issuance) returns a one-time 15-minute `KYC-CLR-…` reference (stored as SHA-256 hash) for the verified customer and logs `auth.staff_kyc_reference_issued`.
   - **Staff-Assisted Open Account (`[BANK_STAFF ONLY]`):** `<RoleGate allowed={[ROLES.BANK_STAFF]}>` submits `POST /api/v1/accounts` with `ownerUserId` under `UC-02` risk evaluation.
4. **Outbox Worker & Tamper-Evident SHA-256 Hash Chain ([ADR 0005](../adr/0005-outbox-worker-and-audit-hash-chain.md), `DR-4`):**
   - `OutboxWorkerService` (`@nestjs/schedule`) polls `audit_schema.outbox_events` (`status = 'PENDING' AND (next_retry_at IS NULL OR next_retry_at <= now())`) in **`seq_no` order** with `SELECT ... FOR UPDATE SKIP LOCKED`.
   - For each claimed event, it acquires `pg_advisory_xact_lock(<chain_key>)`, reads the current head `entry_hash` (genesis `'0'.repeat(64)`), computes $\text{entry\_hash} = \mathrm{SHA\text{-}256}(\text{prev\_hash} \parallel \mathrm{RFC8785}(\text{12-key payload}))$, inserts idempotently (`uq_audit_logs_event_id`) into `audit_schema.audit_logs`, and leases `next_retry_at` so downstream notification dispatch runs **outside** the advisory lock/DB tx before marking the outbox row `PROCESSED`.
   - PostgreSQL grants restrict `sigma_app` to `SELECT, INSERT` ONLY on `audit_logs` (`UPDATE`, `DELETE`, `TRUNCATE` revoked), ensuring neither `BANK_STAFF` nor `ADMIN_AUDITOR` can alter or delete historical audit records (retained `>= 7 years`). Poison messages back off exponentially and transition to `FAILED` with an error alert visible to staff without stalling subsequent events.

---

## 8. RFC 9457 Error-Recovery Summary Across All Four Flows

| Error Code                                          | HTTP  | Flows      | UI Recovery Behaviour (Zero Dead Ends)                                                                                                                                       |
| :-------------------------------------------------- | :---: | :--------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ERR_RECOVERY_TOKEN_INVALID`                        | `400` | Flow 1     | Inline `role="alert"` on `/recover/password` or `/recover/mfa`; re-request token or contact Bank Staff                                                                       |
| `ERR_IDEMPOTENCY_KEY_INVALID`                       | `400` | Flows 2, 3 | Client regenerates valid UUID v4 `X-Idempotency-Key` and displays RFC 9457 banner                                                                                            |
| `ERR_INVALID_CREDENTIALS`                           | `401` | Flow 1     | Uniform message for wrong password OR wrong TOTP (never leaks factor); inline retry                                                                                          |
| `ERR_UNAUTHORIZED_ACCESS`                           | `401` | Flows 1–4  | Redirect to `/session-expired` (displays `requestId`) → CTA `/login`                                                                                                         |
| `ERR_ACCOUNT_FROZEN`                                | `403` | Flows 1, 4 | Inline frozen banner on `/login` (`[PUBLIC]`) directing customer to Bank Staff compliance clearance (ADR 0015)                                                               |
| `ERR_CSRF_INVALID`                                  | `403` | Flows 1–4  | RFC 9457 `role="alert"` prompting page refresh / re-authentication                                                                                                           |
| `ERR_FORBIDDEN_RESOURCE`                            | `403` | Flows 2, 3 | RFC 9457 `role="alert"` + security audit alert (`auth.forbidden_resource`) + CTA `/dashboard`                                                                                |
| `ERR_FORBIDDEN_ROLE`                                | `403` | Flow 4     | Security audit alert + redirect to `/forbidden` (`CUSTOMER`) or ADR 0013 boundary alert (`ADMIN_AUDITOR`)                                                                    |
| `ERR_STEP_UP_MFA_REQUIRED`                          | `403` | Flows 3, 4 | Opens accessible `StepUpMfaDialog` (`POST /auth/mfa/step-up`), obtains 5m `X-Step-Up-Token`, retries mutation                                                                |
| `ERR_NOT_FOUND`                                     | `404` | Flows 2–4  | Inline not-found state / lookup retry with safe navigation CTA                                                                                                               |
| `ERR_ACCOUNT_STATE_INVALID`                         | `409` | Flows 2–4  | RFC 9457 conflict banner explaining account is not in the required `ACTIVE`/`FROZEN` state                                                                                   |
| `ERR_CONCURRENT_TX_CONFLICT`                        | `409` | Flows 2, 3 | RFC 9457 banner keeping `X-Idempotency-Key` intact with **"Retry with same idempotency key"** button                                                                         |
| `ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`                  | `409` | Flows 2, 3 | RFC 9457 alert instructing user to confirm altered fields with a fresh submission intent                                                                                     |
| `ERR_PRECONDITION_FAILED`                           | `412` | Flow 4     | Prompts reload of latest account `ETag` (`GET /accounts/:id`) before retrying freeze/unfreeze                                                                                |
| `ERR_DEPOSIT_CEILING_EXCEEDED`                      | `422` | Flows 1, 2 | RFC 9457 banner explaining `> $50,000.00` requires staff verification + separate AML audit logged                                                                            |
| `ERR_DAILY_LIMIT_EXCEEDED`                          | `422` | Flows 2, 3 | RFC 9457 banner quoting UTC daily limit (`$2,000` withdrawal / `$5,000` transfer)                                                                                            |
| `ERR_INSUFFICIENT_FUNDS`                            | `422` | Flows 2, 3 | Opens accessible `InsufficientFundsDialog` (restores focus to amount input on close)                                                                                         |
| `ERR_INVALID_AMOUNT` / `ERR_INVALID_DEPOSIT_AMOUNT` | `422` | Flows 1–3  | Inline field error enforcing positive decimal string with at most 2 decimal places                                                                                           |
| `ERR_INVALID_DATE_RANGE`                            | `422` | Flows 2, 4 | Inline date-range error (`from > to`) with Reset Filters button                                                                                                              |
| `ERR_INVALID_DESTINATION_ACCOUNT`                   | `422` | Flow 3     | Uniform non-enumerating RFC 9457 alert on destination field                                                                                                                  |
| `ERR_INVALID_MERCHANT`                              | `422` | Flow 3     | RFC 9457 alert prompting selection of an active registered merchant                                                                                                          |
| `ERR_KYC_MANUAL_REVIEW_REQUIRED`                    | `422` | Flow 1     | RFC 9457 alert explaining `T < 30` (`CRITICAL`) requires Bank Staff manual KYC review                                                                                        |
| `ERR_MIN_BALANCE_FLOOR`                             | `422` | Flow 1     | RFC 9457 alert requiring `>= $100.00` opening deposit for `SAVINGS`                                                                                                          |
| `ERR_PASSWORD_REUSE_NOT_ALLOWED`                    | `422` | Flow 1     | Inline form error enforcing last-5 password non-reuse (`SR-1.3`)                                                                                                             |
| `ERR_PAYMENT_DECLINED`                              | `422` | Flow 3     | RFC 9457 alert confirming hold was atomically released; verify invoice or contact merchant                                                                                   |
| `ERR_RECOVERY_COOLDOWN_LIMIT`                       | `422` | Flows 1, 3 | RFC 9457 alert citing active 24h `$200.00/day` outbound cooldown (`SR-1.4`)                                                                                                  |
| `ERR_RISK_THRESHOLD_EXCEEDED`                       | `422` | Flow 1     | RFC 9457 alert guiding `HIGH`-tier customer (`30 <= T < 50`) to open a `SAVINGS` account instead                                                                             |
| `ERR_SELF_TRANSFER_NOT_ALLOWED`                     | `422` | Flow 3     | Inline RFC 9457 alert instructing customer to choose a different destination account                                                                                         |
| `ERR_VALIDATION_FAILED`                             | `422` | Flows 1–4  | Maps RFC 6901 `errors[].pointer` directly to form inputs without echoing raw submitted values                                                                                |
| `ERR_ACCOUNT_LOCKED`                                | `423` | Flow 1     | Navigates to `/locked` displaying live `Retry-After` countdown and recovery/staff unlock exits                                                                               |
| `ERR_PRECONDITION_REQUIRED`                         | `428` | Flow 4     | Reloads strong `ETag` before re-submitting `If-Match`                                                                                                                        |
| `ERR_RATE_LIMITED`                                  | `429` | Flows 1–4  | Displays `Retry-After` cooldown notice before allowing resubmission                                                                                                          |
| `ERR_TX_ROLLBACK` / `ERR_INTERNAL`                  | `500` | Flows 1–4  | RFC 9457 banner quoting `requestId` for support; confirms zero partial balance change                                                                                        |
| `ERR_PAYMENT_GATEWAY_TIMEOUT`                       | `504` | Flow 3     | Caution RFC 9457 banner: hold released atomically (or zero hold on open circuit), gateway outcome uncertain (do NOT immediately retry same invoice; monitor `/transactions`) |

> **Full 41 / 41 Frozen Catalog Coverage:** The 36 business and protocol codes tabulated above are complemented across all routes by the 5 HTTP-framing/generic protocol codes synthesized by `ProblemDetailsFilter` (`400 ERR_BAD_REQUEST`, `405 ERR_METHOD_NOT_ALLOWED`, `409 ERR_CONFLICT`, `413 ERR_PAYLOAD_TOO_LARGE`, `415 ERR_UNSUPPORTED_MEDIA_TYPE`), completing the frozen 41-code catalog in [`error_catalog.md`](./error_catalog.md) and [ADR 0002](../adr/0002-error-model-and-error-codes.md). Every response renders an accessible RFC 9457 `role="alert"` banner with `errorCode`, safe `detail`, and `requestId`.
