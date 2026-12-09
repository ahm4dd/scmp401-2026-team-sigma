---
paths:
  - src/packages/database/**
  - src/apps/api/src/modules/**/infrastructure/**
  - src/apps/api/src/shared-kernel/**
---

# Rule 03: Drizzle ORM, Multi-Schema Isolation & Financial Math

## Schema Ownership

Define tables only in `src/packages/database/src/schemas/` using Drizzle `pgSchema`:

| Schema            | Owner      | Contains                                                           |
| :---------------- | :--------- | :----------------------------------------------------------------- |
| `auth_schema`     | `auth`     | users, credentials, sessions, MFA factors, recovery tokens         |
| `risk_schema`     | `risk`     | trust profiles, risk evaluations, EL/NRP snapshots                 |
| `accounts_schema` | `accounts` | accounts, balances, overdraft/floor configuration                  |
| `ledger_schema`   | `accounts` | ledger transactions, double-entry journal, idempotency keys, holds |
| `audit_schema`    | `outbox`   | hash-chained audit entries, login logs, outbox events              |

`accounts` is the **Accounts & Ledger** context: it owns both `accounts_schema` and `ledger_schema`. `transfers` and `payments` are orchestration contexts that use exported `UnitOfWork`/`AccountLedgerPort` contracts; they never issue SQL against either schema directly. The transaction boundary and schema role remain owned by `accounts`.

Rules:

- One schema per domain file or a directory when the domain has multiple tables.
- Centralize relations in `relations.ts`.
- Schemas reference each other by relative path; Drizzle Kit does not resolve TS path aliases.
- Never edit generated migrations by hand.
- `drizzle.config.ts` must set the multi-schema filter and the migration output directory.
- Each module connects with a schema-scoped role; cross-schema queries are forbidden.

## Money

Every monetary column uses:

```ts
numeric('balance', { precision: 19, scale: 4 })
```

Drizzle returns `numeric` as a string. Parse with `Money`:

```ts
import Decimal from 'decimal.js'

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_EVEN })

export class Money {
  static fromDb(value: string): Decimal {
    return new Decimal(value)
  }

  static parse(value: string): Decimal {
    const amount = new Decimal(value)
    if (!amount.isFinite() || amount.decimalPlaces() > 2) {
      throw new ProblemException(ErrorCode.ERR_INVALID_AMOUNT, 'Invalid monetary precision.')
    }
    return amount
  }

  static parsePositive(value: string): Decimal {
    const amount = Money.parse(value)
    if (amount.lte(0)) {
      throw new ProblemException(ErrorCode.ERR_INVALID_AMOUNT, 'Amount must be positive.')
    }
    return amount
  }

  static toDbString(value: Decimal): string {
    return value.toFixed(4)
  }

  static monthlyInterest(minDailyBalance: Decimal, annualRate = '0.025'): Decimal {
    return minDailyBalance.mul(annualRate).div(12).toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN)
  }
}
```

Never use `number` arithmetic on a balance, interest rate, fee, overdraft limit, or risk amount.

## Transactions and Locking

Every balance mutation runs inside `db.transaction(async (tx) => { ... })`.

For transfers:

1. Validate `sourceId !== destinationId`.
2. Sort `[sourceId, destinationId]` ascending.
3. `SELECT ... FOR UPDATE` in sorted order.
4. Validate account status, ownership, daily limits, overdraft/floor, recovery cooldown, and step-up MFA.
5. Debit and credit the aggregates.
6. Persist both balances with `version = version + 1`.
7. Insert the ledger transaction, both double-entry rows, the idempotency record, and the outbox event in the same transaction.
8. Commit. Never perform network calls inside the database transaction.

The snippet below lives in `accounts/infrastructure/` and is invoked through the account/ledger port by the `transfers` use case. It is not SQL owned by `transfers`:

```ts
const [firstId, secondId] = [sourceId, destinationId].sort()
const [first] = await tx.select().from(accounts).where(eq(accounts.id, firstId)).for('update')
const [second] = await tx.select().from(accounts).where(eq(accounts.id, secondId)).for('update')
```

If locks cannot be acquired before the configured timeout, roll back and throw `ERR_CONCURRENT_TX_CONFLICT`.

## Double-Entry and Outbox

- Every transfer/payment writes one `DEBIT` and one `CREDIT` journal row. Sum of debits must equal sum of credits.
- Insert `outbox_events` in the same transaction as the balance mutation. The outbox worker appends the SHA-256 hash-chained audit row after commit.
- Financial contexts insert the outbox row through the exported `OutboxWriter` port, implemented in `outbox/infrastructure` and bound to the same transaction client. They never execute SQL against `audit_schema` directly.
- The outbox worker uses `FOR UPDATE SKIP LOCKED` or a single-consumer queue; hash-chain appends must be serialized.
- Failed transactions write no ledger rows and no outbox events.

## Idempotency

Create an idempotency table with a unique constraint on `(user_id, method, path, idempotency_key)` and columns for `request_hash`, `response_status`, `response_body`, and `expires_at`. Insert the row inside the financial transaction. Same key + same hash returns the stored response; same key + different hash throws `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`.

Redis may cache idempotency responses, but the database unique constraint is the source of truth.

## Seeds and DDL

- Seed at least: Low-Risk Alice with `$500` overdraft, High-Risk Bob with `$0` overdraft/Savings, and an `ADMIN_AUDITOR`.
- Generate migrations with `db:generate`; never hand-write the migration history.
- Export human-readable PostgreSQL DDL to `docs/database/schema.sql` and a reference `acid_transfer.sql` for Milestone 3 grading.
