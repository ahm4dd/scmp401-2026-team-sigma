# Demo Personas & Acceptance Test Scenarios (`S3-03`)

**Project:** Secure Web-Based Banking System (`scmp401-2026-team-sigma`)
**Deliverable:** `S3-03` / Issue `#21`
**Status:** Authoritative Persona & Acceptance Baseline (100% reconciled with [`docs/database/seed.sql`](../database/seed.sql), [`src/packages/database/scripts/seed.mjs`](../../src/packages/database/scripts/seed.mjs), [`api_contract.md`](./api_contract.md), [`error_catalog.md`](./error_catalog.md), [`ADR 0013`](../adr/0013-separation-of-duties-admin-auditor.md), and [SRS v2.1](../software_requirements_specification.md))

---

## 1. Purpose & Downstream Consumers

This document defines the canonical seeded demo personas, synthetic ephemeral test fixtures, and end-to-end acceptance scenarios (`S1`–`S17`) for Team SIGMA's Secure Web-Based Banking System. Every UUID, email, balance, trust score, merchant code, HTTP header, request/response field, and `ERR_*` code below is reconciled verbatim against the committed contracts so UI, backend, database, and QA workstreams share a single deterministic baseline.

| #     | Downstream Consumer              | Issue / Deliverable                                                                                                           | How This Document Is Consumed                                                                                                                                                                         |
| :---- | :------------------------------- | :---------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **Database Seed Contract**       | [`docs/database/seed.sql`](../database/seed.sql) & [`seed.mjs`](../../src/packages/database/scripts/seed.mjs) (`S3-11` `#29`) | Already seeded with 100% parity: 4 users, trust profiles, evaluations, `2026-12` EL/NRP snapshots, 2 customer accounts, 3 merchants, opening `CASH_CLEARING` deposits, and genesis audit chain entry. |
| **2** | **OpenAPI Contract & Types**     | [`docs/ui-ux/openapi.yaml`](./openapi.yaml) & `@workspace/api-types` (`S3-13` `#31`)                                          | Schema examples and payloads for Alice, Bob, Elena (`ADMIN_AUDITOR`), Marcus (`BANK_STAFF`), and registered merchants mirror the exact identifiers and decimal-string values specified here.          |
| **3** | **UI Wireframes & React SPA**    | `#24`, `#25`, `#38`, `#39`, `#40`, `#41`, `#42`                                                                               | Drives role-based dashboard states (`CUSTOMER` vs `BANK_STAFF` vs `ADMIN_AUDITOR`), Trust Tier badges, overdraft/floor banners, step-up MFA modals, and RFC 9457 error alert banners.                 |
| **4** | **SRS RTM & Concurrency Suites** | `tests/*.spec.ts` (`S3-24` `#43`)                                                                                             | Provides exact preconditions, HTTP calls, boundary values, error assertions, and ledger/outbox/audit assertions across all 10 mandatory SRS §8 RTM suites.                                            |

---

## 2. Persona Specifications (Seeded Baseline)

> [!CAUTION]
> **Security & Non-Production Fixture Notice:** All passwords, TOTP Base32 secrets, and backup codes listed in this section are **strictly non-production, local-development-only fixtures** matching `.env.example` and [`src/packages/database/scripts/seed.mjs`](../../src/packages/database/scripts/seed.mjs). `seed.mjs` aborts immediately if `NODE_ENV=production`. In PostgreSQL (`seed.sql`), passwords are stored only as BCrypt cost-12 hashes (`$2b$12$...`), MFA secrets/KYC IDs/phone numbers as AES-256-GCM ciphertexts (`v1:<iv>:<tag>:<ciphertext>`), and backup codes as salted HMAC-SHA256 digests (`BACKUP_CODE_PEPPER`). Never reuse these fixtures in deployed environments or commit real PII.

### 2.1 Seeded Personas Overview

| #     | Persona Label                                                       | `userId` (UUID)                        | Email & Display Name                    | Role            | `authStatus` / MFA / KYC                          | Trust Profile (`risk_schema`)       | Seeded Account (`accounts_schema`)                                                     |
| :---- | :------------------------------------------------------------------ | :------------------------------------- | :-------------------------------------- | :-------------- | :------------------------------------------------ | :---------------------------------- | :------------------------------------------------------------------------------------- |
| **1** | **Low-Risk Alice** _(Issue `#21` Core Persona 1)_                   | `11111111-1111-4111-8111-111111111111` | `alice@sigma.local` / `Alice Carter`    | `CUSTOMER`      | `ACTIVE`, `mfaEnabled: true`, `kycVerified: true` | `LOW` (`T = 88`), `L_max = $500.00` | `SIGMA-000001` (`CURRENT`, `"1250.0000"`, avail `"1750.0000"`, `v2`)                   |
| **2** | **High-Risk Bob** _(Issue `#21` Core Persona 2)_                    | `22222222-2222-4222-8222-222222222222` | `bob@sigma.local` / `Bob Mercer`        | `CUSTOMER`      | `ACTIVE`, `mfaEnabled: true`, `kycVerified: true` | `HIGH` (`T = 42`), `L_max = $0.00`  | `SIGMA-000002` (`SAVINGS`, `"500.0000"`, floor `"100.0000"`, avail `"400.0000"`, `v2`) |
| **3** | **Admin Auditor Elena** _(Issue `#21` Core Persona 3)_              | `33333333-3333-4333-8333-333333333333` | `auditor@sigma.local` / `Elena Vance`   | `ADMIN_AUDITOR` | `ACTIVE`, `mfaEnabled: true`, `kycVerified: true` | N/A (staff/auditor persona)         | None (no retail deposit accounts)                                                      |
| **4** | **Bank Staff Marcus** _(Companion Persona for `SR-1.5` & ADR 0013)_ | `44444444-4444-4444-8444-444444444444` | `staff@sigma.local` / `Marcus Holloway` | `BANK_STAFF`    | `ACTIVE`, `mfaEnabled: true`, `kycVerified: true` | N/A (staff persona)                 | None (no retail deposit accounts)                                                      |

---

### 2.2 Persona 1 — Low-Risk Alice (`CUSTOMER`, Core Persona 1)

- **Identity (`auth_schema.users`):**
  - `userId`: `11111111-1111-4111-8111-111111111111`
  - `email`: `alice@sigma.local` | `fullName`: `Alice Carter`
  - `role`: `CUSTOMER` | `authStatus`: `ACTIVE` | `mfaEnabled`: `true` | `kycVerified`: `true` | `failedLoginCount`: `0`
- **Trust Score & Risk Profile (`risk_schema.trust_profiles` & `el_nrp_snapshots`, `SR-2.1`, `SR-2.4`):**
  - `riskProfileId`: `a1111111-1111-4111-8111-111111111111`
  - `trustScore`: **`88`** (`riskTier: "LOW"`) = `38 (K_KYC) + 30 (H_credit) + 20 (B_tenure) - 0 (F_flags)`
  - `probabilityOfDefault`: `"0.0200"` | `lossGivenDefault`: `"0.7500"` | `exposureAtDefault`: `"0.0000"` | `expectedLoss`: `"0.0000"`
  - `grossProfit`: `"18.5000"` | `netRiskAdjustedProfit`: `"18.5000"` (`lastEvaluatedCycle: "2026-12"`, `consecutiveNegativeCycles: 0`, `overdraftSuspended: false`)
  - Initial `risk_evaluations` record: `evaluationId = a1111111-dddd-4111-8111-111111111101` (`triggerReason: "INITIAL_ACCOUNT_ONBOARDING"`, `assignedOverdraftLimit: "500.0000"`)
- **Account (`accounts_schema.accounts`):**
  - `accountId`: `550e8400-e29b-41d4-a716-446655440000` | `accountNumber`: **`SIGMA-000001`**
  - `accountType`: `CURRENT` | `accountStatus`: `ACTIVE` | `currency`: `USD`
  - `balance`: **`"1250.0000"`** | `overdraftLimit`: **`"500.0000"`** | `minBalanceFloor`: `"0.0000"` | `availableBalance`: **`"1750.0000"`** | `interestRate`: `"0.0000"`
  - `version`: **`2`** (`ETag: "v2"` — incremented from `1` when opening deposit `550e8400-d000-41d4-a716-446655440000` posted)
- **RBAC Access Boundaries:**
  - **Allowed:** `POST /auth/login`, `/auth/mfa/verify`, `/auth/mfa/step-up`, `GET /auth/me`, `POST /auth/logout`, `POST /accounts` (both `CURRENT` with `$500` overdraft and `SAVINGS` with `>= $100` deposit), `GET /accounts/me`, `GET /accounts/550e8400-...`, `GET /transactions/history` (own accounts), `POST /accounts/550e8400-.../deposits`, `/withdrawals`, `POST /transfers` (from own account), `GET /transfers/:id` (participant), `GET /merchants`, `POST /payments` (from own account), `GET /payments/:id` (own), self-service recovery (`password/*`, `mfa`).
  - **Denied:** Accessing Bob's `660e8400-...` (`403 ERR_FORBIDDEN_RESOURCE`), all `/admin/reports/*` (`403 ERR_FORBIDDEN_ROLE`), `POST /accounts/:id/freeze` & `/unfreeze` (`403 ERR_FORBIDDEN_ROLE`), `POST /auth/recover/unlock` (`403 ERR_FORBIDDEN_ROLE`).

### 2.3 Persona 2 — High-Risk Bob (`CUSTOMER`, Core Persona 2)

- **Identity (`auth_schema.users`):**
  - `userId`: `22222222-2222-4222-8222-222222222222`
  - `email`: `bob@sigma.local` | `fullName`: `Bob Mercer`
  - `role`: `CUSTOMER` | `authStatus`: `ACTIVE` | `mfaEnabled`: `true` | `kycVerified`: `true` | `failedLoginCount`: `0`
- **Trust Score & Risk Profile (`risk_schema.trust_profiles` & `el_nrp_snapshots`, `SR-2.1`, `SR-2.4`):**
  - `riskProfileId`: `b2222222-2222-4222-8222-222222222222`
  - `trustScore`: **`42`** (`riskTier: "HIGH"`) = `25 (K_KYC) + 15 (H_credit) + 12 (B_tenure) - 10 (F_flags)`
  - `probabilityOfDefault`: `"0.2500"` | `lossGivenDefault`: `"0.7500"` | `exposureAtDefault`: `"0.0000"` | `expectedLoss`: `"0.0000"`
  - `grossProfit`: `"6.2500"` | `netRiskAdjustedProfit`: `"6.2500"` (`lastEvaluatedCycle: "2026-12"`, `consecutiveNegativeCycles: 0`, `overdraftSuspended: false`)
  - Initial `risk_evaluations` record: `evaluationId = b2222222-dddd-4222-8222-222222222201` (`triggerReason: "INITIAL_ACCOUNT_ONBOARDING"`, `assignedOverdraftLimit: "0.0000"`)
- **Account (`accounts_schema.accounts`):**
  - `accountId`: `660e8400-e29b-41d4-a716-446655440001` | `accountNumber`: **`SIGMA-000002`**
  - `accountType`: `SAVINGS` | `accountStatus`: `ACTIVE` | `currency`: `USD`
  - `balance`: **`"500.0000"`** | `overdraftLimit`: **`"0.0000"`** | `minBalanceFloor`: **`"100.0000"`** | `availableBalance`: **`"400.0000"`** | `interestRate`: **`"0.0250"`** (`2.50%` nominal annual rate, credited monthly)
  - `version`: **`2`** (`ETag: "v2"` — incremented from `1` when opening deposit `660e8400-d000-41d4-a716-446655440001` posted)
  - **Spendable Floor Note:** Because `SIGMA-000002` enforces a `$100.0000` Savings minimum balance floor (`SR-2.3`, `SR-3.1`) on an opening balance of `$500.0000`, Bob's effective spendable/withdrawable capacity is strictly **`"400.0000"`**.
- **RBAC Access Boundaries:**
  - **Allowed:** Same authenticated customer routes on own account `SIGMA-000002`, plus `POST /accounts` for `SAVINGS` (`openingDeposit >= "100.00"`).
  - **Denied:** `POST /accounts` with `accountType: "CURRENT"` (`422 ERR_RISK_THRESHOLD_EXCEEDED`), accessing Alice's `550e8400-...` (`403 ERR_FORBIDDEN_RESOURCE`), all `/admin/reports/*`, `/freeze`, `/unfreeze`, and `/auth/recover/unlock` (`403 ERR_FORBIDDEN_ROLE`).

### 2.4 Persona 3 — Admin Auditor Elena (`ADMIN_AUDITOR`, Core Persona 3)

- **Identity (`auth_schema.users`):**
  - `userId`: `33333333-3333-4333-8333-333333333333`
  - `email`: `auditor@sigma.local` | `fullName`: `Elena Vance`
  - `role`: `ADMIN_AUDITOR` | `authStatus`: `ACTIVE` | `mfaEnabled`: `true` | `kycVerified`: `true`
- **Risk Profile & Retail Accounts:** None (`ADMIN_AUDITOR` holds no retail deposit accounts).
- **RBAC Access Boundaries ([`ADR 0013`](../adr/0013-separation-of-duties-admin-auditor.md)):**
  - **Allowed:**
    - Read-only compliance & risk reporting (`sigma_reporting_login`): `GET /api/v1/admin/reports/financial-summary`, `GET /api/v1/admin/reports/security-audit`, `GET /api/v1/admin/reports/risk-exposure` (JSON, CSV, PDF with `X-Content-SHA256`).
    - Read-only inspection of accounts, transfers, payments, and history (`GET /accounts/:id`, `GET /transactions/history`, `GET /transfers/:id`, `GET /payments/:id`, `GET /merchants`).
    - Emergency containment (`SR-4.4`, `UC-10`, ADR 0013): `POST /api/v1/accounts/:accountId/freeze` (requires `X-CSRF-Token`, `If-Match`, `X-Step-Up-Token`, mandatory `reasonCode`).
    - Lockout recovery (`SR-1.5`, `UC-08`, ADR 0013): `POST /api/v1/auth/recover/unlock` (requires `X-CSRF-Token`, `X-Step-Up-Token`, mandatory `reasonCode`).
  - **Denied:**
    - **`POST /api/v1/accounts/:accountId/unfreeze`** → **`403 ERR_FORBIDDEN_ROLE`** (`ADR 0013` asymmetric boundary: unfreeze is restricted exclusively to `BANK_STAFF` so an auditor cannot unilaterally freeze and restore funds).
    - Retail customer mutations (`POST /accounts`, `GET /accounts/me`, `/deposits`, `/withdrawals`, `POST /transfers`, `POST /payments`) → **`403 ERR_FORBIDDEN_ROLE`**.

### 2.5 Persona 4 — Bank Staff Marcus (`BANK_STAFF`, Companion Persona for `SR-1.5` & ADR 0013)

- **Identity (`auth_schema.users`):**
  - `userId`: `44444444-4444-4444-8444-444444444444`
  - `email`: `staff@sigma.local` | `fullName`: `Marcus Holloway`
  - `role`: `BANK_STAFF` | `authStatus`: `ACTIVE` | `mfaEnabled`: `true` | `kycVerified`: `true`
- **Risk Profile & Retail Accounts:** None.
- **RBAC Access Boundaries (`SR-1.5`, `SR-4.1`–`SR-4.4`, `ADR 0013`):**
  - **Allowed:**
    - All reporting routes (`GET /api/v1/admin/reports/*`) and read-only inspection (`GET /accounts/:id`, `GET /transactions/history`, `GET /transfers/:id`, `GET /payments/:id`, `GET /merchants`).
    - Staff-assisted customer onboarding: `POST /api/v1/accounts` with `ownerUserId`.
    - `POST /api/v1/accounts/:accountId/freeze` (with `X-CSRF-Token`, `If-Match`, `X-Step-Up-Token`, `reasonCode`).
    - **Exclusively permitted unfreeze:** `POST /api/v1/accounts/:accountId/unfreeze` (with `X-CSRF-Token`, `If-Match`, `reasonCode`, `complianceReference`, optional `approverNote`, dual-logged audit).
    - `POST /api/v1/auth/recover/unlock` (with `X-CSRF-Token`, `X-Step-Up-Token`, `reasonCode`).
  - **Denied:** Customer self-service endpoints (`GET /accounts/me`, `/deposits`, `/withdrawals`, `POST /transfers`, `POST /payments`) → **`403 ERR_FORBIDDEN_ROLE`**.

### 2.6 Local-Dev-Only Credential Fixtures (`seed.mjs`)

| Email                 | Role            | Local-Only Password    | TOTP Base32 Secret                 | Seeded Backup Codes | Primary Demo Backup Code |
| :-------------------- | :-------------- | :--------------------- | :--------------------------------- | :------------------ | :----------------------- |
| `alice@sigma.local`   | `CUSTOMER`      | `SigmaDev!Alice2026`   | `SIGMADEVALICETOTPSECRET234567234` | `2`                 | `ALICE2026A`             |
| `bob@sigma.local`     | `CUSTOMER`      | `SigmaDev!Bob2026`     | `SIGMADEVBOBTOTPSECRET23456723456` | `2`                 | `BOBDEV2026`             |
| `auditor@sigma.local` | `ADMIN_AUDITOR` | `SigmaDev!Auditor2026` | `SIGMADEVAUDITORTOTPSECRET2345672` | `1`                 | `AUDIT2026A`             |
| `staff@sigma.local`   | `BANK_STAFF`    | `SigmaDev!Staff2026`   | `SIGMADEVSTAFFTOTPSECRET234567234` | `1`                 | `STAFF2026A`             |

### 2.7 Seeded Registered Merchants & Opening Ledger / Genesis Audit Baseline (`seed.sql`)

| Entity                      | Identifier / Code                                                                                                                                            | Name & Category                                                                                                 | Fee / Amount & Currency                                                                                                    | Notes                                                                               |
| :-------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------- |
| **Merchant 1**              | `990e8400-e29b-41d4-a716-446655440004` (`UTIL-POWER-01`)                                                                                                     | `Metro Electric Utility` (`UTILITIES`)                                                                          | `"0.0000"` USD (`active: true`)                                                                                            | Zero-fee utility biller happy path                                                  |
| **Merchant 2**              | `990e8400-e29b-41d4-a716-446655440005` (`TELECOM-FIBER-01`)                                                                                                  | `Sigma Fiber Telecom` (`TELECOM`)                                                                               | `"1.5000"` USD (`active: true`)                                                                                            | Fee-bearing `P + Fee` verification (e.g., `"100.00"` payment debits `"101.5000"`)   |
| **Merchant 3**              | `990e8400-e29b-41d4-a716-446655440006` (`UTIL-WATER-01`)                                                                                                     | `City Water Works` (`UTILITIES`)                                                                                | `"0.0000"` USD (`active: true`)                                                                                            | Secondary zero-fee utility biller                                                   |
| **Opening Deposit (Alice)** | `transactionId`: `550e8400-d000-41d4-a716-446655440000`                                                                                                      | `DEBIT CASH_CLEARING` / `CREDIT SIGMA-000001`                                                                   | `"1250.0000"` USD (`COMPLETED`, `OPENING_BALANCE`)                                                                         | Ensures `balance = SUM(credits) - SUM(debits)` from initial boot (`DR-2`, ADR 0012) |
| **Opening Deposit (Bob)**   | `transactionId`: `660e8400-d000-41d4-a716-446655440001`                                                                                                      | `DEBIT CASH_CLEARING` / `CREDIT SIGMA-000002`                                                                   | `"500.0000"` USD (`COMPLETED`, `OPENING_BALANCE`)                                                                          | Ensures `balance = SUM(credits) - SUM(debits)` from initial boot (`DR-2`, ADR 0012) |
| **Genesis Audit & Outbox**  | `outboxId`: `bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1`<br>`eventId`: `cccccccc-cccc-4ccc-8ccc-ccccccccccc1`<br>`auditId`: `dddddddd-dddd-4ddd-8ddd-ddddddddddd1` | `system.seeded` (`actorId: 33333333-...`, `reasonCode: DEMO_BASELINE_INIT`, `requestId: req_seed_genesis_0001`) | `prev_hash`: `0000...0000` (64 zeroes)<br>`entry_hash`: `e9a58bf36faa1415b3938661d4897f84f674381b3cc2e47d024b242fb1d58148` | Root anchor for SHA-256 audit hash-chain verification (`DR-4`, ADR 0005)            |

---

## 3. Synthetic / Ephemeral Scenario Personas (For Non-Seeded Edge Cases)

These ephemeral user/account states MUST be provisioned dynamically inside `S3-24` integration suites (`tests/*.spec.ts`) using `globalThis.e2ePrefix` / isolated UUIDs and MUST NOT be hardcoded into production fixtures.

**Fixture isolation (Rule 05):** the seeded personas in §2 are **read-only** in RTM suites. Only `S1` (sign-in) and the reads in `S5` and `S14` may use them directly. Every scenario that changes state (`S2`, `S3`, `S6`–`S13`, `S15`, `S16`) MUST provision its own throwaway fixture of the same shape: an **Alice-shaped** (Low tier, Current, `"1250.0000"`, `L_max = "500.0000"`) or **Bob-shaped** (High tier, Savings, `"500.0000"`, `B_min = "100.0000"`) clone with fresh IDs, credentials and backup codes. Seeded IDs and values in §4 are shown for readability; suites use the fixture's own. Otherwise `S12` changes Alice's password (breaking `S1`), `S13` consumes `ALICE2026A`, `S6`–`S11` move Alice's balance and `version` (breaking `S5`), and runs become order-dependent. The CI e2e job runs with its own `MFA_ENCRYPTION_KEY` and `BACKUP_CODE_PEPPER`, so the seeded personas' encrypted TOTP secrets and hashed backup codes cannot be used there; the RTM suites therefore use ephemeral clones for `S1`, `S5` and `S14` too.

| Ephemeral Fixture                       | Target State / Score Breakdown                                                                                                                                                    | Used In Scenarios              | Purpose                                                                                                                                                                  |
| :-------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Medium-Risk Customer**                | `50 <= T < 75` (e.g., `T = 60` = `30 + 18 + 12 - 0`), `riskTier: "MEDIUM"`, `PD = "0.1000"`, `LGD = "0.7500"`, Current `L_max = "200.0000"`                                       | `S4`, `S14`                    | Verifies Medium-tier Current Account overdraft cap (`$200.0000`) vs Low-tier (`$500.0000`).                                                                              |
| **Critical / Unverified Customer**      | `T < 30` (e.g., `T = 22` = `15 + 10 + 12 - 15`), `riskTier: "CRITICAL"`, `PD = "0.5000"`, zero-balance ephemeral user (no initial accounts)                                       | `S4`                           | Verifies automated account creation blocking (`422 ERR_KYC_MANUAL_REVIEW_REQUIRED`) for both `CURRENT` and `SAVINGS`.                                                    |
| **Locked / Frozen Test Customer**       | Clone with `users.auth_status = 'LOCKED'` (`lockedUntil = now + 15m`) or `users.auth_status = 'FROZEN'` / `accounts.status = 'FROZEN'`                                            | `S2`, `S3`, `S13`, `S15`       | Verifies `423 ERR_ACCOUNT_LOCKED`, `403 ERR_ACCOUNT_FROZEN`, `409 ERR_ACCOUNT_STATE_INVALID`, and `POST /auth/recover/unlock` without mutating Alice/Bob baseline seeds. |
| **Post-MFA-Recovery Cooldown Customer** | `recoveryCooldownUntil = now + 24h`, `dailyOutboundCap = "200.0000"`                                                                                                              | `S13`                          | Verifies combined `$200.00/day` outbound cap across `POST /transfers` + `POST /payments` (`422 ERR_RECOVERY_COOLDOWN_LIMIT`).                                            |
| **Alice- / Bob-Shaped Clone**           | Same tier, account type, balance, `L_max` / `B_min` and MFA setup as the seeded persona, with fresh UUIDs, email (`globalThis.e2ePrefix`), password, TOTP secret and backup codes | `S2`, `S6`–`S13`, `S15`, `S16` | Lets state-changing scenarios run in any order and repeatedly without touching the read-only seeded personas.                                                            |
| **Pre-Race Current Account Setup**      | Current account with `balance = "200.0000"`, `overdraftLimit = "500.0000"` (`$700.0000` spendable capacity)                                                                       | `S8`                           | Verifies serialized `SELECT ... FOR UPDATE` concurrency proof (`Promise.all` of two `"400.00"` withdrawals → final balance `"-200.0000"`).                               |

---

## 4. Comprehensive Acceptance Test Scenarios (`S1`–`S17`)

Every scenario below covers all 6 verification dimensions required for `S3-24` (`tests/*.spec.ts`) and UI/API QA sign-off. All unsafe authenticated requests (`POST` after login) carry both the `sigma_session` cookie and `sigma_csrf` cookie + matching `X-CSRF-Token` header, and all financial mutations include a UUID v4 `X-Idempotency-Key` header.

### RTM Suite Coverage Summary

| SRS §8 RTM Suite                 | Covered Scenarios                                                                                                                                        | Primary `UR` / `SR` / `DR` / `UC` Focus                                 |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------- |
| `AuthenticationLogic.spec.ts`    | `S1`, `S2`, `S3`                                                                                                                                         | `UR-1`, `SR-1.1`, `SR-1.2`, `DR-4`, `UC-01`                             |
| `AccountCreationAndRisk.spec.ts` | `S4`                                                                                                                                                     | `UR-2`, `SR-2.1`–`SR-2.3`, `DR-3`, `UC-02`                              |
| `BalanceInquiry.spec.ts`         | `S5`                                                                                                                                                     | `UR-3`, `SR-3.3`, `DR-1`, `UC-04`                                       |
| `DepositAtomic.spec.ts`          | `S6`                                                                                                                                                     | `UR-4`, `SR-3.2`, `DR-1`, `DR-3`, `UC-05`                               |
| `WithdrawalAtomic.spec.ts`       | `S7`, `S8`, `S16` (formula and ledger posting verified through the accounts repository ports; no posting service or month-end trigger exists until #118) | `UR-5`, `SR-2.2`, `SR-2.3`, `SR-3.1`, `DR-1`, `UC-03`                   |
| `TransferAtomic.spec.ts`         | `S9`, `S10`                                                                                                                                              | `UR-6`, `SR-3.4`, `DR-1`, `DR-2`, `UC-06`                               |
| `PaymentGatewayAtomic.spec.ts`   | `S11`                                                                                                                                                    | `UR-7`, `SR-3.5`, `DR-1`, `DR-2`, `UC-07`                               |
| `CredentialRecovery.spec.ts`     | `S12`, `S13`                                                                                                                                             | `UR-8`, `SR-1.3`, `SR-1.4`, `SR-1.5`, `UC-08`                           |
| `AdminRiskReporting.spec.ts`     | `S14`, `S15` (`S14` suspension tested via ports; trigger #118)                                                                                           | `UR-9`, `SR-1.5`, `SR-2.4`, `SR-4.1`–`SR-4.4`, `DR-4`, `UC-09`, `UC-10` |
| `SecurityAndResilience.spec.ts`  | `S8`, `S10`, `S17`                                                                                                                                       | SRS §6 NFRs, `DR-4`, ADR 0004, ADR 0005, ADR 0007                       |

---

### S1 — Two-Step & Inline Login + MFA Challenge

- **Preconditions & Persona:** Low-Risk Alice (`alice@sigma.local`, `authStatus: "ACTIVE"`, `mfaEnabled: true`). Local secret `SigmaDev!Alice2026` and valid 6-digit TOTP generated from `SIGMADEVALICETOTPSECRET234567234`.
- **Exact HTTP Request / UI Action:**
  - _Two-step UI flow:_ `POST /api/v1/auth/login` with `{ "email": "alice@sigma.local", "password": "SigmaDev!Alice2026" }`, followed by `POST /api/v1/auth/mfa/verify` with `{ "challengeToken": "<challengeToken>", "totpCode": "<6-digit>" }`.
  - _Inline single-step flow:_ `POST /api/v1/auth/login` with `{ "email": "alice@sigma.local", "password": "SigmaDev!Alice2026", "totpCode": "<6-digit>" }`.
  - Follow-up probe: `GET /api/v1/auth/me` with session cookie.
- **Expected Success Path:**
  - Step 1 (when `totpCode` omitted): `200 OK` `{ mfaRequired: true, challengeToken, challengeExpiresAt }` (5-min challenge in Redis).
  - Step 2 (or inline): `200 OK` `{ mfaRequired: false, user: { userId: "11111111-...", role: "CUSTOMER", authStatus: "ACTIVE", ... }, sessionIdleExpiresAt, sessionAbsoluteExpiresAt }`; sets `HttpOnly; Secure; SameSite=Strict` `sigma_session` cookie + readable `sigma_csrf` cookie. Redis stores JTI key with **15-min idle TTL** (refreshed by `GET /auth/me`) and **8-hour absolute TTL**.
- **Expected Error / Boundary Path:**
  - Submitting malformed email or non-6-digit `totpCode` (`"123"`) → `422 ERR_VALIDATION_FAILED` with `errors[]` RFC 6901 pointer (`/totpCode`) and no raw value echoed.
  - Expired/unknown `challengeToken` → `401 ERR_INVALID_CREDENTIALS`.
- **Audit / Outbox / Ledger Expectation:** `login_logs` row written with `outcome: "SUCCESS"`, `request_id`; `outbox_events` → `audit_logs` records `auth.login_succeeded`. Zero passwords/TOTP secrets logged.
- **Owning RTM Suite & SRS Trace:** `AuthenticationLogic.spec.ts` | `UR-1`, `SR-1.1`, `DR-4`, `UC-01`.

### S2 — Wrong Password/TOTP & 3-Strike Lockout

- **Preconditions & Persona:** Ephemeral `ACTIVE` test user (§3) with `failedLoginCount: 0`. Never a seeded persona: the lockout would block `S1`.
- **Exact HTTP Request / UI Action:**
  1. Attempt 1: `POST /api/v1/auth/login` with wrong password (or valid password + wrong 6-digit `totpCode` at `/api/v1/auth/mfa/verify`).
  2. Attempt 2: Second wrong password/TOTP within 5 minutes.
  3. Attempt 3: Third wrong password/TOTP within 5 minutes.
  4. Attempt 4: Valid credentials immediately after lockout.
- **Expected Success Path:** Not applicable (adversarial flow; after 15-minute `locked_until` expiry, login with valid credentials succeeds cleanly and resets `failed_login_count = 0`).
- **Expected Error / Boundary Path:**
  - Attempts 1 & 2: **`401 ERR_INVALID_CREDENTIALS`** uniformly for both wrong password and wrong TOTP (MUST NEVER return `ERR_INVALID_MFA` or distinguish which factor failed).
  - Attempt 3 & 4 (within 15 min): **`423 ERR_ACCOUNT_LOCKED`** with header `Retry-After: 900` (15 minutes); `users.auth_status` transitions to `LOCKED` (`locked_until = now + 15m`).
- **Audit / Outbox / Ledger Expectation:** Attempts 1–2 write `login_logs` (`FAILURE`); Attempt 3 emits `auth.account_locked` via `outbox_events` → `audit_logs` and triggers Notification Service alert stub. Zero ledger mutations.
- **Owning RTM Suite & SRS Trace:** `AuthenticationLogic.spec.ts` | `UR-1`, `SR-1.2`, `DR-4`, `UC-01` (2a, 2b).

### S3 — Frozen Account Login Block

- **Preconditions & Persona:** Ephemeral test user with an account frozen through `POST /api/v1/accounts/:accountId/freeze`, which sets both `accounts.status = 'FROZEN'` and the owner's `users.auth_status = 'FROZEN'` in one transaction ([ADR 0015](../adr/0015-account-freeze-blocks-owner-login.md)). Seeding only `accounts.status = 'FROZEN'` does **not** block login.
- **Exact HTTP Request / UI Action:** `POST /api/v1/auth/login` with valid email, password, and optional `totpCode`.
- **Expected Success Path:** Login is blocked while frozen; user is directed to compliance clearance / Bank Staff support (`SR-1.5`).
- **Expected Error / Boundary Path:** **`403 ERR_ACCOUNT_FROZEN`** (`detail: "Account is frozen. Contact bank staff for compliance clearance."`). Zero session cookies issued.
- **Audit / Outbox / Ledger Expectation:** `login_logs` + `outbox_events` → `audit_logs` records `auth.login_blocked_frozen` (`outcome: "FAILURE"`). Zero ledger mutations.
- **Owning RTM Suite & SRS Trace:** `AuthenticationLogic.spec.ts` | `UR-1`, `SR-1.5`, `UC-01` (1a).

### S4 — Risk-Aware Account Creation Boundaries

- **Preconditions & Persona:** Authenticated sessions for:
  - Low-Risk Alice (`T = 88`, `LOW`),
  - Medium-Risk Ephemeral User (`T = 60`, `MEDIUM`),
  - High-Risk Bob (`T = 42`, `HIGH`),
  - Critical Ephemeral User (`T = 22`, `CRITICAL`).
- **Exact HTTP Request / UI Action:** `POST /api/v1/accounts` (with `X-CSRF-Token`) testing:
  1. Alice: `{ "accountType": "CURRENT" }` and `{ "accountType": "SAVINGS", "openingDeposit": "100.00" }`.
  2. Medium-Risk (`T = 60`): `{ "accountType": "CURRENT" }`.
  3. High-Risk Bob (`T = 42`): `{ "accountType": "SAVINGS", "openingDeposit": "100.00" }`, `{ "accountType": "SAVINGS", "openingDeposit": "99.99" }`, and `{ "accountType": "CURRENT" }`.
  4. Critical (`T = 22`): `{ "accountType": "SAVINGS", "openingDeposit": "250.00" }` and `{ "accountType": "CURRENT" }`.
- **Expected Success Path:**
  - Alice Current: `201 Created` + `ETag: "v1"`, `overdraftLimit: "500.0000"`, `trustTier: "LOW"`.
  - Alice Savings (`"100.00"`): `201 Created`, `minBalanceFloor: "100.0000"`, `overdraftLimit: "0.0000"`, `interestRate: "0.0250"`, `balance: "100.0000"`, `availableBalance: "0.0000"`.
  - Medium-Risk Current (`T = 60`): `201 Created`, `overdraftLimit: "200.0000"`, `trustTier: "MEDIUM"`.
  - Bob Savings (`"100.00"`): `201 Created`, `overdraftLimit: "0.0000"`, `minBalanceFloor: "100.0000"`, `trustTier: "HIGH"`.
- **Expected Error / Boundary Path:**
  - Bob Savings with `"99.99"` (or `openingDeposit` omitted) → **`422 ERR_MIN_BALANCE_FLOOR`** (omitted field returns `422 ERR_VALIDATION_FAILED` per contract `superRefine`).
  - Bob Current (`30 <= T < 50`) → **`422 ERR_RISK_THRESHOLD_EXCEEDED`**.
  - Critical (`T < 30`, also tested at exact tier edge `T = 29` vs `30`) → **`422 ERR_KYC_MANUAL_REVIEW_REQUIRED`** (routed to Bank Staff manual review).
  - Unverified KYC requesting Current Account with overdraft → blocked per `DR-3`.
- **Audit / Outbox / Ledger Expectation:** Successful creations persist `accounts` (`0.0000` → opening `DEPOSIT` `DEBIT CASH_CLEARING` / `CREDIT account` in same commit), `risk_evaluations`, and `outbox_events` → `audit_logs` (`account.created`). Rejected creations roll back completely and emit failure audit event in a separate tx.
- **Owning RTM Suite & SRS Trace:** `AccountCreationAndRisk.spec.ts` | `UR-2`, `SR-2.1`–`SR-2.3`, `DR-3`, `UC-02`.

### S5 — Balance Inquiry, `ETag`/`If-None-Match`, & IDOR Protection

- **Preconditions & Persona:** Authenticated Alice (`11111111-...`) owning `SIGMA-000001` (`550e8400-e29b-41d4-a716-446655440000`, `version: 2`) and authenticated Bob (`22222222-...`). Read-only: holds only while no suite mutates the seeded accounts (see §3 fixture isolation).
- **Exact HTTP Request / UI Action:**
  1. Alice calls `GET /api/v1/accounts/550e8400-e29b-41d4-a716-446655440000` and `GET /api/v1/transactions/history?accountId=550e8400-e29b-41d4-a716-446655440000`.
  2. Alice re-reads `GET /api/v1/accounts/550e8400-e29b-41d4-a716-446655440000` with header `If-None-Match: "v2"`.
  3. Bob calls `GET /api/v1/accounts/550e8400-e29b-41d4-a716-446655440000` (IDOR probe).
- **Expected Success Path:**
  - Read 1: `200 OK`, header `ETag: "v2"`, `Cache-Control: no-store`, body `{ accountNumber: "SIGMA-000001", balance: "1250.0000", overdraftLimit: "500.0000", availableBalance: "1750.0000", trustTier: "LOW", version: 2 }`. History returns cursor list containing opening deposit `550e8400-d000-...`. Latency `< 1.5s`.
  - Read 2 (`If-None-Match: "v2"`): **`304 Not Modified`** with empty body.
- **Expected Error / Boundary Path:**
  - Bob reading Alice's account (or Alice reading Bob's `660e8400-...`) → **`403 ERR_FORBIDDEN_RESOURCE`** (never returns Alice's balance or existence details).
  - Non-existent UUID `00000000-0000-4000-8000-000000000000` → **`404 ERR_NOT_FOUND`** for every role, including customers (`accounts.service.ts` `getAccountById`). A customer can therefore tell a missing account (`404`) from another customer's (`403`); that difference is not tested here.
- **Audit / Outbox / Ledger Expectation:** Reads produce zero ledger mutations; Bob's IDOR attempt writes a security alert (`auth.forbidden_resource`, `outcome: "FAILURE"`) to `outbox_events` → `audit_logs`.
- **Owning RTM Suite & SRS Trace:** `BalanceInquiry.spec.ts` | `UR-3`, `SR-3.3`, `DR-1`, `UC-04`.

### S6 — Atomic Deposit, AML Flag (`$10,000`), & `$50,000` Ceiling

- **Preconditions & Persona:** Authenticated Alice-shaped clone (§3; Current, starting balance `"1250.0000"`), one per case so balances do not carry over.
- **Exact HTTP Request / UI Action:** `POST /api/v1/accounts/550e8400-e29b-41d4-a716-446655440000/deposits` (headers: `X-CSRF-Token`, distinct UUID v4 `X-Idempotency-Key` per test case):
  1. Happy path: `{ "amount": "250.00", "referenceNote": "Payroll deposit" }`.
  2. Invalid precision/sign: `{ "amount": "0.00" }` and `{ "amount": "10.123" }`.
  3. Below AML threshold: `{ "amount": "9999.99" }`.
  4. At AML threshold: `{ "amount": "10000.00" }`.
  5. Above ceiling: `{ "amount": "50000.01" }` (vs exact ceiling `"50000.00"`).
- **Expected Success Path:**
  - Case 1 (`"250.00"`): `201 Created`, `status: "COMPLETED"`, `amount: "250.0000"`, `balanceAfter: "1500.0000"`, `amlFlagged: false`.
  - Case 3 (`"9999.99"`): `201 Created`, `amlFlagged: false`.
  - Case 4 (`"10000.00"`): `201 Created`, `amlFlagged: true` (`DR-3` boundary triggered).
  - Case 5 at `"50000.00"`: `201 Created`, `amlFlagged: true`.
- **Expected Error / Boundary Path:**
  - `"0.00"` or `"10.123"` → **`422 ERR_INVALID_DEPOSIT_AMOUNT`**.
  - `"50000.01"` → **`422 ERR_DEPOSIT_CEILING_EXCEEDED`**; balance remains completely unchanged.
- **Audit / Outbox / Ledger Expectation:**
  - Each `201` writes `DEBIT CASH_CLEARING` / `CREDIT SIGMA-000001` (`Σ debits = Σ credits`), updates `balance` & `version`, inserts `idempotency_keys`, and emits `account.deposit_completed` in one commit. At `>= $10,000.00` the same commit also emits a separate `aml.flagged` event (`reasonCode: "AML_SINGLE_TX_THRESHOLD"`), and the response carries `amlFlagged: true`.
  - `"50000.01"` rolls back the financial transaction (zero balance/journal/idempotency changes) and writes a **separate** AML + staff-verification audit event (`aml.flagged`, `outcome: "FAILURE"`, `reasonCode: "ERR_DEPOSIT_CEILING_EXCEEDED"`).
- **Owning RTM Suite & SRS Trace:** `DepositAtomic.spec.ts` | `UR-4`, `SR-3.2`, `DR-1`, `DR-3`, `UC-05`.

### S7 — Current Overdraft Boundary, Savings Floor, & `$2,000/day` Withdrawal Cap

- **Preconditions & Persona:**
  - Alice-shaped clone (§3; `CURRENT`, `balance: "1250.0000"`, `L_max: "500.0000"`, capacity `"1750.0000"`).
  - Bob-shaped clone (§3; `SAVINGS`, `balance: "500.0000"`, `B_min: "100.0000"`, capacity `"400.0000"`).
  - Case 3 uses its **own** Alice-shaped clone: case 1's `"1750.00"` counts towards the same UTC-day `$2,000` cap and would hide the boundary.
- **Exact HTTP Request / UI Action:** `POST /api/v1/accounts/:accountId/withdrawals` (headers: `X-CSRF-Token`, `X-Idempotency-Key`):
  1. Alice withdraws `"1750.00"` (using seeded balance `"1250.0000"` + full `$500.00` overdraft) vs `"1750.01"`.
  2. Bob withdraws `"400.00"` (leaving exact `$100.00` floor) vs `"400.01"`.
  3. A fresh Alice-shaped clone executes withdrawals within one UTC calendar day totaling `"2000.00"` vs `"2000.01"` (e.g., `"1500.00"` then `"500.00"` succeeds; a further `"0.01"` fails).
- **Expected Success Path:**
  - Alice `"1750.00"`: `201 Created`, `balanceAfter: "-500.0000"`.
  - Bob `"400.00"`: `201 Created`, `balanceAfter: "100.0000"`.
  - Cumulative `<= "2000.00"` in UTC day: `201 Created`.
- **Expected Error / Boundary Path:**
  - Alice `"1750.01"` (`balance_new < -500.0000`) → **`422 ERR_INSUFFICIENT_FUNDS`** (rollback; backstop trigger `trg_accounts_debit_within_floor`).
  - Bob `"400.01"` (`balance_new < 100.0000`) → **`422 ERR_INSUFFICIENT_FUNDS`**.
  - Cumulative UTC daily withdrawals `> "2000.00"` → **`422 ERR_DAILY_LIMIT_EXCEEDED`**.
  - Invalid amount (`"0.00"`, `"-5.00"`, `"1.999"`) → **`422 ERR_INVALID_AMOUNT`**.
- **Audit / Outbox / Ledger Expectation:** Success posts `DEBIT customer_account` / `CREDIT CASH_CLEARING`, idempotency row, and `account.withdrawal_completed` outbox event. Failures (`ERR_INSUFFICIENT_FUNDS`, `ERR_DAILY_LIMIT_EXCEEDED`, `ERR_ACCOUNT_STATE_INVALID`) roll back zero legs and log `account.withdrawal_failed` in a separate tx.
- **Owning RTM Suite & SRS Trace:** `WithdrawalAtomic.spec.ts` | `UR-5`, `SR-2.2`, `SR-2.3`, `SR-3.1`, `DR-1`, `UC-03`.

### S8 — Concurrent Withdrawal Race Condition (`Promise.all` Mandatory SRS Proof)

- **Preconditions & Persona:** Ephemeral pre-race Current account (§3; Low tier, `L_max = "500.0000"`) with `balance = "200.0000"` (`$700.0000` total spendable capacity). Never Alice's seeded account.
- **Exact HTTP Request / UI Action:** Fire two simultaneous `POST /api/v1/accounts/:accountId/withdrawals` requests via `Promise.all([reqA, reqB])`, each with `{ "amount": "400.00" }`, valid `X-CSRF-Token`, and **two distinct** UUID v4 `X-Idempotency-Key` values.
- **Expected Success Path:** Serialized inside PostgreSQL via `READ COMMITTED` + `SET LOCAL lock_timeout` + `SELECT ... FOR UPDATE`:
  - **Strictly one** request returns **`201 Created`** (`balanceAfter: "-200.0000"`).
  - Final persisted `accounts.balance` MUST be **`"-200.0000"`** (never `"-600.0000"`).
  - _(`201 Created` per [`api_contract.md`](./api_contract.md) §7.4 and [Rule 05](../../.agents/rules/05-git-testing-and-workflow.md) §"Mandatory SRS RTM Suites".)_
- **Expected Error / Boundary Path:**
  - The second concurrent request MUST fail with **`422 ERR_INSUFFICIENT_FUNDS`** (since `"-200.0000" - "400.00" = "-600.0000" < -500.0000`). A `409 ERR_CONCURRENT_TX_CONFLICT` fails the proof: it means the second request never re-read the locked balance (Rule 05).
- **Audit / Outbox / Ledger Expectation:** Exactly one `COMPLETED` `WITHDRAWAL` transaction (`400.0000`) + balanced `DEBIT`/`CREDIT` legs; the losing request writes zero journal/idempotency rows and emits one separate-tx `account.withdrawal_failed` audit entry. `balance = SUM(credits) - SUM(debits)` holds (`-200.0000`).
- **Owning RTM Suite & SRS Trace:** `WithdrawalAtomic.spec.ts` & `SecurityAndResilience.spec.ts` | `UR-5`, `SR-3.1`, `DR-1`, NFR Safety, ADR 0007.

### S9 — Double-Entry Transfer, Daily Cap, Self-Transfer, Invalid Dest, & Step-Up MFA (`> $2,500`)

- **Preconditions & Persona:** Authenticated Alice-shaped clone (§3, funded sufficiently for `$2,500`+ tests) transferring to a Bob-shaped clone's Savings account (seeded equivalent: `SIGMA-000002`, `660e8400-e29b-41d4-a716-446655440001`).
- **Exact HTTP Request / UI Action:** `POST /api/v1/transfers` (headers: `X-CSRF-Token`, `X-Idempotency-Key`):
  1. Standard transfer: `{ "fromAccountId": "550e8400-...", "toAccountId": "660e8400-...", "amount": "100.00", "referenceNote": "Rent share" }`.
  2. At step-up boundary: `"2500.00"` (no `X-Step-Up-Token`).
  3. Above step-up boundary without proof: `"2500.01"` (no `X-Step-Up-Token`).
  4. Obtain step-up proof: `POST /api/v1/auth/mfa/step-up` with `{ "action": "TRANSFER", "totpCode": "<6-digit>", "fromAccountId": "550e8400-...", "toAccountId": "660e8400-...", "amount": "2500.01" }`, then retry `POST /api/v1/transfers` with `X-Step-Up-Token: <stepUpToken>`.
  5. Self-transfer: `fromAccountId === toAccountId`.
  6. Missing/frozen/closed destination account UUID.
  7. Cumulative UTC daily transfers `> "5000.00"`.
- **Expected Success Path:**
  - `"100.00"` and `"2500.00"`: `201 Created`, `status: "COMPLETED"`, `transactionType: "TRANSFER"`.
  - `"2500.01"` with bound `X-Step-Up-Token`: `201 Created`, single-use step-up token consumed in Redis.
- **Expected Error / Boundary Path:**
  - `"2500.01"` without `X-Step-Up-Token` (or payload-mismatched token) → **`403 ERR_STEP_UP_MFA_REQUIRED`**.
  - Self-transfer → **`422 ERR_SELF_TRANSFER_NOT_ALLOWED`** (rejected before opening DB transaction).
  - Unknown, `FROZEN`, or `CLOSED` destination → **`422 ERR_INVALID_DESTINATION_ACCOUNT`** (uniform non-enumerating detail).
  - Cumulative UTC daily transfers `> $5,000.00` → **`422 ERR_DAILY_LIMIT_EXCEEDED`**.
- **Audit / Outbox / Ledger Expectation:** Rows locked in ascending UUID order (`550e8400-...` before `660e8400-...`, deadlock-free per ADR 0007). Paired `journal_entries`: `DEBIT` Alice (`-M`) + `CREDIT` Bob (`+M`) (`Σ debits = Σ credits`, `DR-2`), idempotency row, and `transfer.completed` outbox event in the same commit.
- **Owning RTM Suite & SRS Trace:** `TransferAtomic.spec.ts` | `UR-6`, `SR-3.4`, `DR-1`, `DR-2`, `UC-06`.

### S10 — Idempotency Replay & Payload Mismatch

- **Preconditions & Persona:** Authenticated Alice-shaped clone (§3) executing a financial mutation (`POST /deposits`, `/withdrawals`, `/transfers`, or `/payments`) with one UUID v4 `X-Idempotency-Key` generated per test run (example `440e8400-e29b-41d4-a716-446655440099`). A hard-coded key would replay the previous run's response on the second run.
- **Exact HTTP Request / UI Action:**
  1. Initial request: `POST /api/v1/transfers` (`"100.00"` to Bob) with `X-Idempotency-Key: 440e8400-...`.
  2. Exact replay: Re-send identical method, path, JSON body (even with reordered keys producing identical RFC 8785 canonical JSON), and same `X-Idempotency-Key`.
  3. Payload mismatch: Re-send same `X-Idempotency-Key` with `{ "amount": "100.01", ... }` or altered `toAccountId`.
  4. Malformed/missing key: Re-send with `X-Idempotency-Key: "not-a-uuid"` or header omitted.
- **Expected Success Path:**
  - Initial: `201 Created`, balance debited once (`"1150.0000"`).
  - Exact replay: Returns exact stored **`201 Created`** response body + header **`Idempotent-Replayed: true`**; zero additional balance debit or journal rows.
- **Expected Error / Boundary Path:**
  - Altered payload with same key → **`409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`** (RFC 8785 canonical SHA-256 mismatch).
  - Missing or non-UUID-v4 key → **`400 ERR_IDEMPOTENCY_KEY_INVALID`**.
- **Audit / Outbox / Ledger Expectation:** Unique constraint `(user_id, method, path, idempotency_key)` inserted inside the original transaction guarantees at-most-once ledger execution even if Redis cache is cold. Mismatches produce zero ledger writes.
- **Owning RTM Suite & SRS Trace:** `TransferAtomic.spec.ts` & `SecurityAndResilience.spec.ts` | `SR-3` preamble, NFR Integrity, ADR 0004.

### S11 — Merchant Payment (`P + Fee`), Gateway Decline, Timeout Hold Release & Circuit Breaker

- **Preconditions & Persona:** Authenticated Alice-shaped clone (§3, `"1250.0000"`) paying `Sigma Fiber Telecom` (`990e8400-e29b-41d4-a716-446655440005`, `TELECOM-FIBER-01`, `feeAmount: "1.5000"`).
- **Exact HTTP Request / UI Action:** `POST /api/v1/payments` (headers: `X-CSRF-Token`, `X-Idempotency-Key`):
  1. Happy path: `{ "fromAccountId": "550e8400-...", "merchantId": "990e8400-e29b-41d4-a716-446655440005", "invoiceReference": "INV-2026-12-88412", "amount": "50.00" }`.
  2. Unknown or inactive merchant UUID.
  3. Gateway returns `DECLINED`.
  4. Gateway times out (`> 5s`) / returns 5xx across 5 consecutive failures.
- **Expected Success Path:**
  - Case 1: Places `PENDING_SETTLEMENT` hold for `"51.5000"`, calls gateway outside DB tx (5s timeout), finalizes `201 Created`: `{ status: "COMPLETED", amount: "50.0000", feeAmount: "1.5000", totalAmount: "51.5000", balanceAfter: "1198.5000" }`.
- **Expected Error / Boundary Path:**
  - Unknown/inactive merchant → **`422 ERR_INVALID_MERCHANT`** (rejected before hold).
  - Gateway decline → **`422 ERR_PAYMENT_DECLINED`** (compensating release of `PENDING_SETTLEMENT` hold; balance intact at `"1250.0000"`).
  - Gateway timeout (`> 5s`) or open circuit breaker (after 5 consecutive failures) → **`504 ERR_PAYMENT_GATEWAY_TIMEOUT`** (compensating atomic hold release; the gateway outcome is uncertain, so the payment needs reconciliation before it is retried or written off).
- **Audit / Outbox / Ledger Expectation:**
  - Settled payment writes balanced legs (`DEBIT` Alice `"51.5000"`, `CREDIT MERCHANT_SETTLEMENT` `"50.0000"`, `CREDIT FEE_INCOME` `"1.5000"` — `Σ debits = Σ credits`, ADR 0012) and `payment.completed` audit event.
  - Declined/timed-out payment leaves zero settled journal legs (`status: "FAILED"`/`hold` released) and writes `payment.failed` audit event.
- **Owning RTM Suite & SRS Trace:** `PaymentGatewayAtomic.spec.ts` | `UR-7`, `SR-3.5`, `DR-1`, `DR-2`, NFR Gateway/Safety, `UC-07`.

### S12 — Password Recovery & Last-5 Reuse Prevention

- **Preconditions & Persona:** Alice-shaped clone (§3; never seeded Alice, whose password `S1` relies on) with active authenticated session (`sigma_session` JTI in Redis) and BCrypt password history containing current + up to 4 prior passwords (`password_history` table).
- **Exact HTTP Request / UI Action:**
  1. `POST /api/v1/auth/recover/password/request` with `{ "email": "alice@sigma.local" }` (and again with `"unknown@sigma.local"`).
  2. `POST /api/v1/auth/recover/password/confirm` with `{ "resetToken": "<256-bit-token>", "newPassword": "NewSigmaPass!2026A", "totpCode": "<6-digit>" }` (or `"backupCode": "ALICE2026A"`).
  3. Attempt `confirm` reusing any of the last 5 passwords (`SigmaDev!Alice2026`).
  4. Attempt `confirm` with expired (`> 15 min`), reused, or `> 3` failed recovery attempts.
- **Expected Success Path:**
  - Step 1: Uniform **`202 Accepted`** `{ accepted: true, tokenTtlMinutes: 15 }` regardless of whether email exists (anti-enumeration). Reset token stored as SHA-256 with 15-min single-use TTL.
  - Step 2: **`200 OK`** `{ status: "PASSWORD_RESET_COMPLETED", sessionsRevoked: true, completedAt }`. All prior Redis JTI sessions immediately deleted (subsequent `GET /auth/me` with old cookie returns `401 ERR_UNAUTHORIZED_ACCESS`).
- **Expected Error / Boundary Path:**
  - Reusing any of last 5 passwords → **`422 ERR_PASSWORD_REUSE_NOT_ALLOWED`**.
  - Invalid/expired token or `> 3` failed recovery attempts → **`400 ERR_RECOVERY_TOKEN_INVALID`**.
  - Wrong TOTP during confirm → **`401 ERR_INVALID_CREDENTIALS`**.
- **Audit / Outbox / Ledger Expectation:** `outbox_events` → `audit_logs` records `auth.password_recovery_requested` and `auth.password_reset_completed` (or `auth.password_recovery_failed`). Zero plaintext tokens/passwords logged.
- **Owning RTM Suite & SRS Trace:** `CredentialRecovery.spec.ts` | `UR-8`, `SR-1.3`, `DR-4`, `UC-08`.

### S13 — MFA Recovery (`$200/day` 24h Cooldown) & Staff Early Unlock

- **Preconditions & Persona:**
  - Part A: Alice-shaped clone (§3) with its own backup codes (seeded `ALICE2026A` is single use, so never consume it) or a `STAFF_KYC_VERIFICATION` reference, for a lost MFA device.
  - Part B: Ephemeral `LOCKED` user (`authStatus: "LOCKED"`), plus authenticated `BANK_STAFF` Marcus (`44444444-...`) or `ADMIN_AUDITOR` Elena (`33333333-...`).
- **Exact HTTP Request / UI Action:**
  1. `POST /api/v1/auth/recover/mfa` with `{ "email": "alice@sigma.local", "recoveryMethod": "BACKUP_CODE", "backupCode": "ALICE2026A" }`.
  2. Re-authenticate Alice and execute outbound `POST /transfers` (`"150.00"`) followed by `POST /payments` (`"50.01"` — combined `"200.01"`) within 24 hours.
  3. Re-submit consumed `ALICE2026A`.
  4. Staff obtains `ACCOUNT_UNLOCK` `X-Step-Up-Token` via `POST /api/v1/auth/mfa/step-up`, then calls `POST /api/v1/auth/recover/unlock` with `{ "userId": "<lockedUserId>", "reasonCode": "CUSTOMER_KYC_VERIFIED_UNLOCK", "complianceNote": "ID verified" }`.
- **Expected Success Path:**
  - Step 1: **`200 OK`** `{ status: "MFA_RECOVERY_COMPLETED", sessionsRevoked: true, dailyOutboundCap: "200.0000", currency: "USD", recoveryCooldownUntil: "<now+24h>" }`. All sessions revoked.
  - Step 2 (`"150.00"` transfer): `201 Created`.
  - Step 4 (unlock): **`200 OK`** `{ userId, authStatus: "ACTIVE", unlockedBy, reasonCode: "CUSTOMER_KYC_VERIFIED_UNLOCK", unlockedAt }`.
- **Expected Error / Boundary Path:**
  - Step 2 (`"50.01"` payment pushing 24h combined outbound to `"200.01"`) → **`422 ERR_RECOVERY_COOLDOWN_LIMIT`** (boundary: `"200.00"` total succeeds, `"200.01"` fails).
  - Reusing single-use `ALICE2026A` → **`400 ERR_RECOVERY_TOKEN_INVALID`**.
  - Customer calling `/auth/recover/unlock` → **`403 ERR_FORBIDDEN_ROLE`**; Staff calling without `X-Step-Up-Token` → **`403 ERR_STEP_UP_MFA_REQUIRED`**.
- **Audit / Outbox / Ledger Expectation:** Emits `auth.mfa_recovery_completed` (single-use backup code marked used), `payment.failed` (cooldown breach), and `auth.account_unlocked` (`reasonCode`, `actorId`) to `audit_logs`.
- **Owning RTM Suite & SRS Trace:** `CredentialRecovery.spec.ts` | `UR-8`, `SR-1.4`, `SR-1.5`, `ADR 0013`, `UC-08`.

### S14 — Admin Reports, Signed CSV/PDF Exports & Negative-NRP Suspension

- **Preconditions & Persona:** Authenticated `ADMIN_AUDITOR` Elena (`33333333-...`), `BANK_STAFF` Marcus (`44444444-...`), and `CUSTOMER` Alice (`11111111-...`). Seeded/test risk profile exhibiting `NRP < 0` across 2 consecutive billing cycles (e.g., `EL > GP`).
- **Exact HTTP Request / UI Action:**
  1. Elena/Marcus calls `GET /api/v1/admin/reports/financial-summary?from=2026-12-01T00:00:00.000Z&to=2026-12-31T23:59:59.999Z&format=json` (and `format=csv`, `format=pdf`).
  2. Elena/Marcus calls `GET /api/v1/admin/reports/security-audit?from=...&to=...&format=json`.
  3. Elena/Marcus calls `GET /api/v1/admin/reports/risk-exposure?negativeNrpOnly=true&format=json` (and `format=csv`).
  4. Query with `from > to`.
  5. Alice (`CUSTOMER`) calls any `/api/v1/admin/reports/*` route.
- **Expected Success Path:**
  - JSON (`200 OK`) executed on isolated read-only `sigma_reporting_login` pool (`ADR 0003`, `ADR 0013`): returns exact 4-dp aggregates (`deposits`, `withdrawals`, `transfers`, `payments.feeVolume`, `failedTransactions`, `amlFlaggedCount`; security audit chain entries; risk cohorts `LOW`/`MEDIUM`/`HIGH`/`CRITICAL` with `EL = PD × EAD × LGD`, `NRP = GP - EL`).
  - CSV/PDF (`200 OK`): `Content-Type: text/csv; charset=utf-8` or `application/pdf`, `Content-Disposition`, and **`X-Content-SHA256`** matching SHA-256 of exported bytes.
  - **Tested via ports; the scheduled trigger remains #118 (no production scheduler yet):** profile with `consecutiveNegativeCycles >= 2`: automatically suspends overdraft (`overdraftLimit -> "0.0000"`, `overdraftSuspended: true`) and appears in `flaggedProfiles` even if account was already overdrawn (no static balance `CHECK` violation, Rule 03).
- **Expected Error / Boundary Path:**
  - `from > to` → **`422 ERR_INVALID_DATE_RANGE`**.
  - Alice (`CUSTOMER`) → **`403 ERR_FORBIDDEN_ROLE`**.
- **Audit / Outbox / Ledger Expectation:** JSON reports emit `admin.report_generated` and CSV/PDF exports emit `admin.report_exported` audit rows; Alice's unauthorized attempt emits an `auth.forbidden_role` security alert.
- **Owning RTM Suite & SRS Trace:** `AdminRiskReporting.spec.ts` | `UR-9`, `SR-2.4`, `SR-4.1`–`SR-4.3`, `DR-4`, `ADR 0013`, `UC-09`.

### S15 — Freeze vs Unfreeze (`If-Match`, Step-Up MFA & `ADR 0013`)

- **Preconditions & Persona:** Alice-shaped clone (§3; `ACTIVE`, `version: 2`, `ETag: "v2"`, active Redis session), `ADMIN_AUDITOR` Elena (`33333333-...`), and `BANK_STAFF` Marcus (`44444444-...`).
- **Exact HTTP Request / UI Action:**
  1. Elena obtains `ACCOUNT_FREEZE` `X-Step-Up-Token` via `POST /api/v1/auth/mfa/step-up` (`{ "action": "ACCOUNT_FREEZE", "totpCode": "...", "accountId": "550e8400-...", "reasonCode": "FRAUD_SUSPECTED" }`), then calls `POST /api/v1/accounts/550e8400-e29b-41d4-a716-446655440000/freeze` with `X-CSRF-Token`, `If-Match: "v2"`, `X-Step-Up-Token`, `{ "reasonCode": "FRAUD_SUSPECTED", "notes": "Velocity alert" }`.
  2. Alice attempts `GET /api/v1/auth/me` or `POST /api/v1/accounts/550e8400-.../withdrawals` after freeze.
  3. Elena (`ADMIN_AUDITOR`) attempts `POST /api/v1/accounts/550e8400-.../unfreeze` with `If-Match: "v3"`.
  4. Marcus (`BANK_STAFF`) calls `POST /api/v1/accounts/550e8400-.../unfreeze` with `X-CSRF-Token`, `If-Match: "v3"`, `{ "reasonCode": "COMPLIANCE_CLEARED", "complianceReference": "COMP-2026-99142", "approverNote": "Dual approval verified" }`.
  5. Repeat freeze/unfreeze with missing `If-Match` or stale `If-Match: "v1"`.
- **Expected Success Path:**
  - Step 1 (Elena freeze): **`200 OK`**, `ETag: "v3"`, `{ previousStatus: "ACTIVE", accountStatus: "FROZEN", reasonCode: "FRAUD_SUSPECTED", version: 3, sessionsRevoked: true, actorId: "33333333-..." }`. All Alice sessions immediately revoked in Redis.
  - Step 4 (Marcus unfreeze): **`200 OK`**, `ETag: "v4"`, `{ previousStatus: "FROZEN", accountStatus: "ACTIVE", reasonCode: "COMPLIANCE_CLEARED", version: 4, sessionsRevoked: true, actorId: "44444444-..." }`.
- **Expected Error / Boundary Path:**
  - Step 2 (Alice session revoked) → `401 ERR_UNAUTHORIZED_ACCESS`; Alice signing in again → **`403 ERR_ACCOUNT_FROZEN`** until her last frozen account is unfrozen ([ADR 0015](../adr/0015-account-freeze-blocks-owner-login.md)); any financial mutation on a `FROZEN` account → **`409 ERR_ACCOUNT_STATE_INVALID`**.
  - Step 3 (Elena `ADMIN_AUDITOR` attempting unfreeze) → **`403 ERR_FORBIDDEN_ROLE`** (`ADR 0013` strict separation).
  - Missing `If-Match` → **`428 ERR_PRECONDITION_REQUIRED`**; stale `If-Match` → **`412 ERR_PRECONDITION_FAILED`**; freezing an already `FROZEN` or `CLOSED` account → **`409 ERR_ACCOUNT_STATE_INVALID`**.
- **Audit / Outbox / Ledger Expectation:** Both freeze and unfreeze emit mandatory `reasonCode` / `complianceReference` audit records (`account.frozen`, `account.unfrozen` dual-logged) in the same commit as the account status update.
- **Owning RTM Suite & SRS Trace:** `AdminRiskReporting.spec.ts` | `UR-9`, `SR-1.5`, `SR-4.1`, `SR-4.4`, `DR-4`, `ADR 0013`, `UC-10`.

### S16 — Savings Monthly Interest (`SR-2.3`)

> **Formula and ledger posting verified through the accounts repository ports; no posting service or month-end trigger exists until #118.**

- **Preconditions & Persona:** Bob-shaped clone (§3; seeded equivalent `SIGMA-000002`, `SAVINGS`, `balance: "500.0000"`, `interestRate: "0.0250"`, `account_daily_balances.min_daily_balance: "500.0000"` across the UTC calendar month).
- **Exact HTTP Request / UI Action:** Month-end interest posting batch / service execution on the last calendar day of the UTC month (`I = B_min_daily × (0.0250 / 12)` computed with `Money` at 34-digit precision and rounded once via `ROUND_HALF_EVEN` to 4 decimal places).
- **Expected Success Path:**
  - Computed interest: `500.0000 × 0.0250 / 12 = 1.0416666...` → rounded `ROUND_HALF_EVEN` to 4 dp = **`"1.0417"`**.
  - Bob's `SIGMA-000002` balance increments from `"500.0000"` to **`"501.0417"`** (`version` incremented).
- **Expected Error / Boundary Path:**
  - Running interest posting twice for the same account & billing cycle is idempotent (no duplicate credit).
  - Current accounts (`interestRate: "0.0000"`) receive `"0.0000"` (skipped). SR-2.3 defines no exclusion for `FROZEN` Savings accounts, so none is assumed here.
- **Audit / Outbox / Ledger Expectation:** Commits `INTEREST` ledger transaction (`DEBIT INTEREST_EXPENSE` / `CREDIT SIGMA-000002` for `"1.0417"`, `Σ debits = Σ credits`, `DR-1`, `DR-2`, ADR 0012) and `account.interest_credited` outbox event.
- **Owning RTM Suite & SRS Trace:** `WithdrawalAtomic.spec.ts` / Accounts Ledger Month-End Tests | `UR-2`, `SR-2.3`, `DR-1`, `DR-2`, ADR 0006.

### S17 — Protocol Resilience (CSRF, Rate Limit, Session Idle Expiry, Hash Chain)

- **Preconditions & Persona:** Authenticated Alice (`11111111-...`), unauthenticated client on `/api/v1/auth/*`, and seeded/populated `audit_schema.audit_logs`.
- **Exact HTTP Request / UI Action:**
  1. Unsafe cookie-authenticated `POST` (`/api/v1/transfers`) with missing or mismatched `X-CSRF-Token`.
  2. `> 5` requests within 60 seconds to `POST /api/v1/auth/login` or `/api/v1/auth/recover/password/request` (or `> 100 req/min` on authenticated API).
  3. Call `GET /api/v1/auth/me` after `> 15 minutes` of inactivity (Redis JTI TTL expired).
  4. Verify full `audit_schema.audit_logs` chain integrity starting from genesis entry `cccccccc-cccc-4ccc-8ccc-ccccccccccc1`.
- **Expected Success Path:**
  - Hash chain verifier recomputes `SHA-256(prev_hash || RFC8785({accountId, action, actorId, amount, eventId, occurredAt, outcome, reasonCode, requestId, resourceId, resourceType, role}))` for every row from genesis `prev_hash = 0000...0000` (`entry_hash = e9a58bf36faa1415b3938661d4897f84f674381b3cc2e47d024b242fb1d58148`) with 0 broken links; `sigma_app` `UPDATE`/`DELETE`/`TRUNCATE` attempts on `audit_logs` fail at PostgreSQL grant/trigger level (`ADR 0003`, `ADR 0005`).
- **Expected Error / Boundary Path:**
  - Missing/mismatched `X-CSRF-Token` → **`403 ERR_CSRF_INVALID`**.
  - Rate limit exceeded → **`429 ERR_RATE_LIMITED`** with integer `Retry-After` header.
  - Idle session expired (`> 15 min`) or revoked → **`401 ERR_UNAUTHORIZED_ACCESS`**.
- **Audit / Outbox / Ledger Expectation:** All `4xx`/`5xx` responses return `Content-Type: application/problem+json`, `Cache-Control: no-store`, and `requestId` matching `X-Request-Id`. Zero PII/tokens leaked in Pino logs or RFC 9457 `detail`.
- **Owning RTM Suite & SRS Trace:** `SecurityAndResilience.spec.ts` | SRS §6 NFRs (Security, Safety, Reliability), `SR-1.1`, `DR-4`, ADR 0002, ADR 0003, ADR 0005.
