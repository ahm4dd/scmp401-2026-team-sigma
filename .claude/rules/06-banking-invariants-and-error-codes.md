---
paths:
  - src/apps/api/src/modules/**/domain/**
  - src/apps/api/src/modules/**/application/**
  - src/apps/api/src/shared-kernel/**
  - tests/**
---

# Rule 06: Banking Invariants & Error-Code Contract

## Error-Code Contract (Owned by S3-02)

The canonical `ERR_*` catalog and the shared JSON/API contract are frozen by **S3-02 (`#20`)**, not by this setup issue. Until `#20` closes:

- The **SRS is the authoritative source** for business error conditions.
- Do **not** invent ad-hoc error strings or add a new local code.
- Throw `ProblemException`; all API errors are RFC 9457 `application/problem+json` with `errorCode` and `requestId`.
- Codes used in examples across the rules and standards (for example, `ERR_INSUFFICIENT_FUNDS`) are SRS conditions, not a frozen extension list.
- Once `#20` closes, mirror the frozen catalog here and in the committed OpenAPI contract. Never create local variants.

## Banking Invariants

### Trust Score and Tiers (`SR-2.1`)

```text
T = clamp(K_KYC[0..40] + H_credit[0..35] + B_tenure[0..25] - F_flags, 0, 100)
```

| Tier     | Score          | Current Account | Savings                           |
| :------- | :------------- | :-------------- | :-------------------------------- |
| Low      | `T >= 75`      | `L_max = $500`  | Yes                               |
| Medium   | `50 <= T < 75` | `L_max = $200`  | Yes                               |
| High     | `30 <= T < 50` | Rejected        | Yes, `L_max = $0`, `B_min = $100` |
| Critical | `T < 30`       | Rejected        | Manual review only                |

Flags: `-15` per recent default/chargeback, `-10` per suspicious security lockout.

### Limits and Floors

- Current Account: reject if `balance_new < -L_max`.
- Savings: `B_min = $100`, `L_max = $0`; reject if `balance_new < B_min`.
- Withdrawal: `<= $2,000/day`.
- Transfer: `<= $5,000/day`; step-up MFA above `$2,500`.
- Deposit: `<= $50,000` single deposit; AML flag at `>= $10,000`.
- MFA reset: outbound cap `$200/day` for 24 hours.
- Savings interest: `I = B_min_daily × 0.025 / 12`, credited on the last calendar day.

### Risk and P&L (`SR-2.4`)

```text
EL  = PD(T) × EAD × LGD
NRP = GP - EL
```

PD: Low `2%`, Medium `10%`, High `25%`, Critical `50%`. LGD: `0.75`. EAD: `|min(0, balance)| + pending unsettled debits`. If `NRP < 0` for two consecutive billing cycles, suspend overdraft (`L_max → 0`) and flag the account.

### Auth and Recovery

- BCrypt cost `12`; TOTP 6 digits, 30s window; 15-minute idle session.
- MFA secrets are encrypted at rest with AES-256-GCM; the key comes from `MFA_ENCRYPTION_KEY`, never from source control.
- 3 failed attempts in 5 minutes → `LOCKED` for 15 minutes.
- Reset token: 256-bit random, SHA-256 at rest, 15-minute single use.
- Last five passwords cannot be reused.
- Revoke all sessions on password reset, MFA reset, and freeze/unfreeze.
- MFA reset requires backup code or staff KYC; applies the 24h/`$200` cooldown.

### Audit (`DR-4`)

Every monetary transaction, lockout, reset, freeze, and AML flag emits an immutable UTC audit record with `{event_id, timestamp, actor_id, role, account_id, action, amount, outcome, prev_hash, entry_hash}`. The hash chain is SHA-256 and append-only; never update or delete audit rows.

## Error Handling Rules

1. Throw `ProblemException` from application/domain code; never return error objects from services.
2. The global `ProblemDetailsFilter` formats all exceptions. Do not send `{ error: "..." }` payloads.
3. Log the error code and `requestId`; never log credentials, tokens, OTPs, or raw PII.
4. A failed financial transaction rolls back completely: zero balance mutations, zero ledger rows, zero outbox events.
5. Do not leak internal SQL, stack traces, or account existence details in `detail`.
