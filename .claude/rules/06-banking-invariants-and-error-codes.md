---
paths:
  - src/apps/api/src/modules/**/domain/**
  - src/apps/api/src/modules/**/application/**
  - src/apps/api/src/shared-kernel/**
  - src/apps/api/src/app/errors/**
  - src/apps/api/src/app/filters/**
  - tests/**
---

# Rule 06: Banking Invariants & Error-Code Contract

## Error Model (ADR 0002)

- Business rules in `domain/` and `application/` throw `DomainError(ErrorCode.X, safeDetail)` from `shared-kernel/domain/errors/`. Never `HttpException` or `ProblemException` there.
- HTTP-protocol failures (validation, idempotency header, preconditions, CSRF, rate limit) throw `ProblemException` from `app/` or `presentation/`.
- `ProblemDetailsFilter` maps codes to statuses from one table in `error-code.ts`. Services never return error objects.

### Allowed Codes

S3-02 (`#20`) freezes the final catalog and replaces `error-code.ts`. Until then, only these codes exist:

**SRS-defined (authoritative):** `ERR_ACCOUNT_FROZEN`, `ERR_ACCOUNT_LOCKED`, `ERR_ACCOUNT_STATE_INVALID`, `ERR_CONCURRENT_TX_CONFLICT`, `ERR_DAILY_LIMIT_EXCEEDED`, `ERR_FORBIDDEN_RESOURCE`, `ERR_FORBIDDEN_ROLE`, `ERR_INSUFFICIENT_FUNDS`, `ERR_INVALID_AMOUNT`, `ERR_INVALID_CREDENTIALS`, `ERR_INVALID_DEPOSIT_AMOUNT`, `ERR_INVALID_DESTINATION_ACCOUNT`, `ERR_INVALID_MERCHANT`, `ERR_KYC_MANUAL_REVIEW_REQUIRED`, `ERR_MIN_BALANCE_FLOOR`, `ERR_PAYMENT_DECLINED`, `ERR_PAYMENT_GATEWAY_TIMEOUT`, `ERR_RECOVERY_COOLDOWN_LIMIT`, `ERR_RECOVERY_TOKEN_INVALID`, `ERR_RISK_THRESHOLD_EXCEEDED`, `ERR_SELF_TRANSFER_NOT_ALLOWED`, `ERR_TX_ROLLBACK`, `ERR_UNAUTHORIZED_ACCESS`.

**Provisional protocol codes (use only for the named condition):** `ERR_VALIDATION_FAILED`, `ERR_IDEMPOTENCY_KEY_INVALID`, `ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`, `ERR_PRECONDITION_REQUIRED`, `ERR_PRECONDITION_FAILED`, `ERR_CSRF_INVALID`, `ERR_INVALID_DATE_RANGE`, `ERR_RATE_LIMITED`, `ERR_NOT_FOUND`, `ERR_INTERNAL`.

Any other condition: do not add a code. Record it on `#20` and stop.

### Code by Use Case

| Condition                                            | Code                                                   |
| :--------------------------------------------------- | :----------------------------------------------------- |
| Wrong password or wrong TOTP (do not reveal which)   | `ERR_INVALID_CREDENTIALS`                              |
| 3 failures in 5 min / login while locked             | `ERR_ACCOUNT_LOCKED`                                   |
| Login while frozen (UC-01 1a)                        | `ERR_ACCOUNT_FROZEN`                                   |
| Expired/invalid session                              | `ERR_UNAUTHORIZED_ACCESS`                              |
| Another user's account                               | `ERR_FORBIDDEN_RESOURCE`                               |
| Customer on staff/admin route                        | `ERR_FORBIDDEN_ROLE`                                   |
| Money op on non-`ACTIVE` account                     | `ERR_ACCOUNT_STATE_INVALID`                            |
| Withdrawal/transfer/payment amount invalid           | `ERR_INVALID_AMOUNT`                                   |
| Deposit amount invalid                               | `ERR_INVALID_DEPOSIT_AMOUNT`                           |
| Overdraft or Savings floor breached                  | `ERR_INSUFFICIENT_FUNDS`                               |
| Savings opening deposit `< $100`                     | `ERR_MIN_BALANCE_FLOOR`                                |
| Daily cap breached                                   | `ERR_DAILY_LIMIT_EXCEEDED`                             |
| Outbound over `$200/day` during MFA-reset cooldown   | `ERR_RECOVERY_COOLDOWN_LIMIT`                          |
| Source equals destination                            | `ERR_SELF_TRANSFER_NOT_ALLOWED`                        |
| Destination missing, `FROZEN`, or `CLOSED`           | `ERR_INVALID_DESTINATION_ACCOUNT`                      |
| Lock timeout, deadlock, serialization failure        | `ERR_CONCURRENT_TX_CONFLICT`                           |
| Other DB failure in a financial transaction          | `ERR_TX_ROLLBACK`                                      |
| `T < 30` at account creation                         | `ERR_KYC_MANUAL_REVIEW_REQUIRED`                       |
| `30 <= T < 50` requesting Current Account            | `ERR_RISK_THRESHOLD_EXCEEDED`                          |
| Unknown/inactive merchant                            | `ERR_INVALID_MERCHANT`                                 |
| Gateway declined / timed out or 5xx                  | `ERR_PAYMENT_DECLINED` / `ERR_PAYMENT_GATEWAY_TIMEOUT` |
| Expired/invalid reset token or > 3 recovery failures | `ERR_RECOVERY_TOKEN_INVALID`                           |

## Banking Invariants

### Trust Score and Tiers (SR-2.1)

```text
T = clamp(K_KYC[0..40] + H_credit[0..35] + B_tenure[0..25] - F_flags, 0, 100)
```

| Tier     | Score          | Current Account | Savings                           |
| :------- | :------------- | :-------------- | :-------------------------------- |
| Low      | `T >= 75`      | `L_max = $500`  | Yes                               |
| Medium   | `50 <= T < 75` | `L_max = $200`  | Yes                               |
| High     | `30 <= T < 50` | Rejected        | Yes, `L_max = $0`, `B_min = $100` |
| Critical | `T < 30`       | Rejected        | Blocked; manual staff review      |

Flags: `15` per recent default/chargeback, `10` per suspicious security lockout (subtracted via `F_flags`). No Current Account with overdraft is activated without verified KYC (DR-3).

### Limits and Floors

- Current Account: reject if `balance_new < -L_max` (SR-2.2).
- Savings: `B_min = $100`, `L_max = $0`; reject if `balance_new < B_min`. Opening deposit `>= $100`.
- Withdrawal: `<= $2,000/day`. Transfer: `<= $5,000/day`; step-up MFA when amount `> $2,500`.
- Deposit: AML audit flag when any single transaction `>= $10,000` (DR-3). Above `$50,000`: AML flag and staff verification (SR-3.2) — see open questions.
- MFA reset: outbound transfers and payments capped at `$200/day` for 24 hours.
- Savings interest: `I = B_min_daily × 0.025 / 12`, credited on the last calendar day of the month.

### Risk and P&L (SR-2.4)

```text
EL  = PD(T) × EAD × LGD
NRP = GP - EL
```

PD: Low `0.02`, Medium `0.10`, High `0.25`, Critical `0.50`. LGD `0.75`. EAD `= |min(0, balance)| + pending unsettled debits`. If `NRP < 0` for two consecutive billing cycles, set `L_max → 0` and flag the account in the Admin Risk Report. All values use `Money`/decimal strings.

### Auth and Recovery

- BCrypt cost `12`; TOTP 6 digits, 30 s step; 15-minute idle session (server-enforced).
- MFA secrets and KYC identifiers encrypted at rest with AES-256-GCM; key from `MFA_ENCRYPTION_KEY`, unique IV per value.
- 3 failed attempts in 5 minutes → `LOCKED` for 15 minutes; notify the customer; audit.
- Reset token: 256-bit random, stored as SHA-256, 15-minute single use. Backup codes: 10 characters, stored hashed, single use.
- Last five passwords cannot be reused.
- Revoke all sessions on password reset, MFA reset, and freeze/unfreeze.
- `FROZEN → ACTIVE` only by `BANK_STAFF` with a reason code and dual-logged audit (SR-1.5, SR-4.4).

### Audit (DR-4)

Every monetary transaction (including failed ones), lockout, reset, freeze/unfreeze, unauthorized access attempt, and AML flag emits an outbox event that becomes an immutable UTC audit record `{event_id, timestamp, actor_id, role, account_id, action, amount, outcome, request_id, prev_hash, entry_hash}`. SHA-256 chain, append-only, retained ≥ 7 years (ADR 0005).

## Open SRS Questions (route to S3-02 `#20`; do not resolve locally)

| #   | Question                                                                                   | Working default until answered                                                       |
| :-- | :----------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- |
| 1   | HTTP status for each SRS code not fixed in ADR 0002                                        | None — ask                                                                           |
| 2   | Deposit `> $50,000`: held for staff, or rejected? Which code?                              | None — do not invent a code; ask                                                     |
| 3   | Is `FROZEN`/`CLOSED` a property of a bank account, a customer, or both? (`LOCKED` is auth) | `users.auth_status ∈ {ACTIVE, LOCKED}`; `accounts.status ∈ {ACTIVE, FROZEN, CLOSED}` |
| 4   | Code for a wrong TOTP                                                                      | `ERR_INVALID_CREDENTIALS` (does not reveal the failed factor)                        |
| 5   | Daily-limit day boundary and timezone                                                      | UTC calendar day                                                                     |
| 6   | Interest posted at 2 dp or 4 dp                                                            | 4 dp, `ROUND_HALF_EVEN`                                                              |
| 7   | Length of a "billing cycle" and the GP evaluation period                                   | Calendar month                                                                       |
| 8   | Idempotency payload mismatch: `409` or `422`                                               | `409` (ADR 0004)                                                                     |
| 9   | Payment fee schedule (`P + Fee`, SR-3.5)                                                   | Fee configured per merchant; `0.0000` in seeds                                       |
| 10  | Which outbound operations are "high-risk" during the MFA-reset cooldown                    | All outbound transfers and payments                                                  |
| 11  | Gateway timeout: release hold, or `PENDING_RECONCILIATION`                                 | Release hold                                                                         |

## Error-Handling Rules

1. A failed financial transaction rolls back completely: zero balance changes, zero journal rows, zero idempotency rows, zero outbox events. The **failure** audit event is written in a separate transaction after the rollback.
2. Log the error code and `requestId`; never credentials, tokens, OTPs, or raw PII.
3. `detail` never leaks SQL, stack traces, or whether another user's account exists.
