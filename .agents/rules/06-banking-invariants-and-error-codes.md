# Rule 06: Banking Invariants & Error-Code Contract

> **Applies to:** `src/apps/api/src/modules/**/domain/**`, `src/apps/api/src/modules/**/application/**`, `src/apps/api/src/shared-kernel/**`, `src/apps/api/src/app/errors/**`, `src/apps/api/src/app/filters/**`, `tests/**`

## Error Model (ADR 0002)

- Customer and business-rule failures in `domain/` and `application/` throw `DomainError(ErrorCode.X, safeDetail)` from `shared-kernel/domain/errors/`. Never `HttpException` or `ProblemException` there.
- Unreachable programmer precondition assertions and database-corruption guards (e.g., `Money.fromDb` on malformed/non-finite strings, `Money.dividedBy('0')`, `version < 1`, empty internal IDs/`requestId`, negative stored `ead`) throw `RangeError` or `TypeError`, which `ProblemDetailsFilter` maps to `500 ERR_INTERNAL` with error-level alerting. Their messages MUST be static/sanitized and MUST NEVER interpolate raw untrusted inputs or database payloads.
- HTTP-protocol failures (validation, idempotency header, preconditions, CSRF, rate limit) throw `ProblemException` from `app/` or `presentation/`.
- `ProblemDetailsFilter` maps codes to statuses from one table in `error-code.ts`. Services never return error objects.

### Allowed Codes (Frozen by S3-02 `#20` + `#107`)

The canonical 41-code catalog and HTTP status map are frozen in [`docs/ui-ux/error_catalog.md`](../../docs/ui-ux/error_catalog.md) and [ADR 0002](../../docs/adr/0002-error-model-and-error-codes.md). Only these codes exist:

**SRS-defined business codes (23, authoritative):** `ERR_ACCOUNT_FROZEN`, `ERR_ACCOUNT_LOCKED`, `ERR_ACCOUNT_STATE_INVALID`, `ERR_CONCURRENT_TX_CONFLICT`, `ERR_DAILY_LIMIT_EXCEEDED`, `ERR_FORBIDDEN_RESOURCE`, `ERR_FORBIDDEN_ROLE`, `ERR_INSUFFICIENT_FUNDS`, `ERR_INVALID_AMOUNT`, `ERR_INVALID_CREDENTIALS`, `ERR_INVALID_DEPOSIT_AMOUNT`, `ERR_INVALID_DESTINATION_ACCOUNT`, `ERR_INVALID_MERCHANT`, `ERR_KYC_MANUAL_REVIEW_REQUIRED`, `ERR_MIN_BALANCE_FLOOR`, `ERR_PAYMENT_DECLINED`, `ERR_PAYMENT_GATEWAY_TIMEOUT`, `ERR_RECOVERY_COOLDOWN_LIMIT`, `ERR_RECOVERY_TOKEN_INVALID`, `ERR_RISK_THRESHOLD_EXCEEDED`, `ERR_SELF_TRANSFER_NOT_ALLOWED`, `ERR_TX_ROLLBACK`, `ERR_UNAUTHORIZED_ACCESS`.

**Protocol & infrastructure codes (15):** `ERR_BAD_REQUEST`, `ERR_VALIDATION_FAILED`, `ERR_IDEMPOTENCY_KEY_INVALID`, `ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`, `ERR_PRECONDITION_REQUIRED`, `ERR_PRECONDITION_FAILED`, `ERR_CSRF_INVALID`, `ERR_INVALID_DATE_RANGE`, `ERR_METHOD_NOT_ALLOWED`, `ERR_CONFLICT`, `ERR_PAYLOAD_TOO_LARGE`, `ERR_UNSUPPORTED_MEDIA_TYPE`, `ERR_RATE_LIMITED`, `ERR_NOT_FOUND`, `ERR_INTERNAL`.

**Approved SRS-implied extension codes (3):** `ERR_STEP_UP_MFA_REQUIRED`, `ERR_PASSWORD_REUSE_NOT_ALLOWED`, `ERR_DEPOSIT_CEILING_EXCEEDED`.

Any other condition: do not invent a code; stop and propose a change to `docs/ui-ux/error_catalog.md` and ADR 0002.

### Code by Use Case

| Condition                                            | Code                                                                   |
| :--------------------------------------------------- | :--------------------------------------------------------------------- |
| Wrong password or wrong TOTP (do not reveal which)   | `ERR_INVALID_CREDENTIALS` (`401`)                                      |
| 3 failures in 5 min / login while locked             | `ERR_ACCOUNT_LOCKED` (`423`)                                           |
| Login while frozen (UC-01 1a)                        | `ERR_ACCOUNT_FROZEN` (`403`)                                           |
| Expired/invalid session                              | `ERR_UNAUTHORIZED_ACCESS` (`401`)                                      |
| Missing/expired step-up MFA proof (`> $2,500`)       | `ERR_STEP_UP_MFA_REQUIRED` (`403`)                                     |
| Another user's account                               | `ERR_FORBIDDEN_RESOURCE` (`403`)                                       |
| Customer on staff/admin route                        | `ERR_FORBIDDEN_ROLE` (`403`)                                           |
| Money op on non-`ACTIVE` account                     | `ERR_ACCOUNT_STATE_INVALID` (`409`)                                    |
| Withdrawal/transfer/payment amount invalid           | `ERR_INVALID_AMOUNT` (`422`)                                           |
| Deposit amount invalid                               | `ERR_INVALID_DEPOSIT_AMOUNT` (`422`)                                   |
| Deposit `> $50,000.00` ceiling (AML + staff review)  | `ERR_DEPOSIT_CEILING_EXCEEDED` (`422`)                                 |
| Overdraft or Savings floor breached                  | `ERR_INSUFFICIENT_FUNDS` (`422`)                                       |
| Savings opening deposit `< $100`                     | `ERR_MIN_BALANCE_FLOOR` (`422`)                                        |
| Daily cap breached                                   | `ERR_DAILY_LIMIT_EXCEEDED` (`422`)                                     |
| Outbound over `$200/day` during MFA-reset cooldown   | `ERR_RECOVERY_COOLDOWN_LIMIT` (`422`)                                  |
| Source equals destination                            | `ERR_SELF_TRANSFER_NOT_ALLOWED` (`422`)                                |
| Destination missing, `FROZEN`, or `CLOSED`           | `ERR_INVALID_DESTINATION_ACCOUNT` (`422`)                              |
| Lock timeout, deadlock, serialization failure        | `ERR_CONCURRENT_TX_CONFLICT` (`409`)                                   |
| Other DB failure in a financial transaction          | `ERR_TX_ROLLBACK` (`500`)                                              |
| `T < 30` at account creation                         | `ERR_KYC_MANUAL_REVIEW_REQUIRED` (`422`)                               |
| `30 <= T < 50` requesting Current Account            | `ERR_RISK_THRESHOLD_EXCEEDED` (`422`)                                  |
| Unknown/inactive merchant                            | `ERR_INVALID_MERCHANT` (`422`)                                         |
| Gateway declined / timed out or 5xx                  | `ERR_PAYMENT_DECLINED` (`422`) / `ERR_PAYMENT_GATEWAY_TIMEOUT` (`504`) |
| Expired/invalid reset token or > 3 recovery failures | `ERR_RECOVERY_TOKEN_INVALID` (`400`)                                   |
| Password reset reuses one of last 5 passwords        | `ERR_PASSWORD_REUSE_NOT_ALLOWED` (`422`)                               |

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
- Deposit: AML audit flag when any single transaction `>= $10,000` (DR-3). Above `$50,000`: reject self-service crediting with `422 ERR_DEPOSIT_CEILING_EXCEEDED` and record a separate AML + staff-verification audit event (SR-3.2).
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
- Last five passwords cannot be reused (`422 ERR_PASSWORD_REUSE_NOT_ALLOWED`).
- Revoke all sessions on password reset, MFA reset, and freeze/unfreeze.
- `FROZEN → ACTIVE` only by `BANK_STAFF` with a reason code and dual-logged audit (SR-1.5, SR-4.4).

### Audit (DR-4)

Every monetary transaction (including failed ones), lockout, reset, freeze/unfreeze, unauthorized access attempt, and AML flag emits an outbox event that becomes an immutable UTC audit record `{event_id, timestamp, actor_id, role, account_id, action, amount, outcome, request_id, prev_hash, entry_hash}`. SHA-256 chain, append-only, retained ≥ 7 years (ADR 0005).

## Resolved SRS Policy Decisions (Frozen by S3-02 `#20`)

Full details live in [`docs/ui-ux/api_contract.md`](../../docs/ui-ux/api_contract.md) and [`docs/ui-ux/error_catalog.md`](../../docs/ui-ux/error_catalog.md):

| #   | Topic                                           | Frozen Decision                                                                                       |
| :-- | :---------------------------------------------- | :---------------------------------------------------------------------------------------------------- |
| 1   | HTTP status for all 41 codes                    | Mapped in `docs/ui-ux/error_catalog.md` and ADR 0002                                                  |
| 2   | Deposit `> $50,000` ceiling (`SR-3.2`)          | Reject with `422 ERR_DEPOSIT_CEILING_EXCEEDED` + separate AML staff-verification audit event          |
| 3   | `LOCKED` vs `FROZEN` / `CLOSED` state ownership | `users.auth_status ∈ {ACTIVE, LOCKED, FROZEN}`; `accounts.status ∈ {ACTIVE, FROZEN, CLOSED}`          |
| 4   | Code for a wrong TOTP                           | `401 ERR_INVALID_CREDENTIALS` (does not reveal failed factor)                                         |
| 5   | Daily-limit day boundary and timezone           | UTC calendar day                                                                                      |
| 6   | Interest posting precision                      | 4 dp (`numeric(19,4)`), `ROUND_HALF_EVEN`                                                             |
| 7   | Billing cycle and `GP` evaluation period        | UTC calendar month                                                                                    |
| 8   | Idempotency payload mismatch status             | `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`                                                                |
| 9   | Payment fee schedule (`P + Fee`, `SR-3.5`)      | Per-merchant `fee_amount numeric(19,4)`; `"0.0000"` default in seeds                                  |
| 10  | Operations capped during MFA-reset cooldown     | All outbound transfers and payments combined (`<= $200/day` for 24 h)                                 |
| 11  | Gateway timeout behavior                        | Atomically release `PENDING_SETTLEMENT` hold, audit failure, return `504 ERR_PAYMENT_GATEWAY_TIMEOUT` |

## Error-Handling Rules

1. A failed financial transaction rolls back completely: zero balance changes, zero journal rows, zero idempotency rows, zero outbox events. The **failure** audit event is written in a separate transaction after the rollback.
2. Log the error code and `requestId`; never credentials, tokens, OTPs, or raw PII.
3. `detail` never leaks SQL, stack traces, or whether another user's account exists.
