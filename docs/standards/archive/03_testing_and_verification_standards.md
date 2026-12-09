# 03. Testing & Verification Standards
**Framework:** Jest + Supertest (Aligned with Milestone 1 SRS v2.0 RTM)

AI-generated code is considered **incomplete** until automated tests verify happy paths, boundary formulas, error codes, and concurrent race conditions.

---

## 1. Test Pyramid & Directory Mapping

| Test Type | Location | Speed & Isolation | Required Coverage |
| :--- | :--- | :--- | :--- |
| **Domain & Use-Case Unit Tests** | `/src/backend/src/modules/<mod>/**/*.spec.ts` | `< 50ms` each; mocks Driven Ports (`ACCOUNT_REPO_PORT`) | 100% of math (`Trust Score`, `EL`, `NRP`, `Interest`, `Overdraft`) & state transitions |
| **RTM Integration & ACID Suites** | `/tests/<SuiteName>.spec.ts` | Hits real Docker PostgreSQL (`schema.sql`) | Maps 1:1 to SRS v2.0 Section 8 RTM |
| **Concurrency & Fault Tests** | `/tests/ConcurrencyAndResilience.spec.ts` | Parallel `Promise.all` requests | Proves zero double-spend & zero deadlock |

---

## 2. Mandatory SRS v2.0 RTM Test Files (`/tests/`)
Every file below maps directly to Section 8 of `/docs/software_requirements_specification.md`:
1. `AuthenticationLogic.spec.ts` — BCrypt-12 verification, TOTP MFA (`ERR_INVALID_MFA`), 3-fail 15m lockout (`ERR_ACCOUNT_LOCKED`).
2. `AccountCreationAndRisk.spec.ts` — Trust Score $T$ formula, `$500/$200/$0` tiers, `$100` Savings floor (`ERR_MIN_BALANCE_FLOOR`, `ERR_RISK_THRESHOLD_EXCEEDED`).
3. `BalanceInquiry.spec.ts` — Read consistency, `< 1.5s` response, cross-user `ERR_FORBIDDEN_RESOURCE`.
4. `DepositAtomic.spec.ts` — Positive `DECIMAL(19,4)`, AML flag at `>= $10,000`, negative deposit `ERR_INVALID_DEPOSIT_AMOUNT`.
5. `WithdrawalAtomic.spec.ts` — Current overdraft boundary (`-$500.00` passes, `-$500.01` rolls back), Savings `$100` floor, daily limit.
6. `TransferAtomic.spec.ts` — Zero-sum `double_entry_journal`, self-transfer rejection, step-up MFA `>$2,500`, idempotency key deduplication.
7. `PaymentGatewayAtomic.spec.ts` — `PENDING_SETTLEMENT` hold, mocked 5s timeout releasing hold (`ERR_PAYMENT_GATEWAY_TIMEOUT`), Circuit Breaker trip after 5 failures.
8. `CredentialRecovery.spec.ts` — SHA-256 reset token expiration, last-5 password reuse rejection, active session revocation, 24h `$200` MFA-reset cooldown (`ERR_RECOVERY_COOLDOWN_LIMIT`).
9. `AdminRiskReporting.spec.ts` — RBAC `403 ERR_FORBIDDEN_ROLE` for Customers, $EL = PD \times EAD \times LGD$ & $NRP = GP - EL$ math, negative-NRP overdraft suspension, Freeze/Unfreeze + SHA-256 audit chain integrity.
10. `SecurityAndResilience.spec.ts` — Concurrent `Promise.all` race test (2 simultaneous `$400` withdrawals on `$200` balance w/ `$500` overdraft: **assert 1 returns `200`, 1 returns `422`, final balance = `-$200.0000`**).

---

## 3. Test Quality Rules
* **AAA Structure:** Arrange $\rightarrow$ Act $\rightarrow$ Assert cleanly separated.
* **No `test.skip` or Hardcoded Sleeps:** Never use `setTimeout(1000)` to wait for outbox jobs; poll deterministically or test the worker method directly.
* **CI Gate:** Minimum **85% line/branch coverage** across `*/domain/` and `*/application/` before PR approval.