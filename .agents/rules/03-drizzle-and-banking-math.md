# Rule 03: Drizzle ORM, Schema Isolation, Money & Transactions

> **Applies to:** `src/packages/database/**`, `src/apps/api/src/modules/**/infrastructure/**`, `src/apps/api/src/shared-kernel/**`, `src/apps/api/src/app/database/**`

## Schema Ownership

Tables are defined only in `src/packages/database/src/schemas/<schema>/` using Drizzle `pgSchema`:

| Schema            | Owner context | Contains                                                                     |
| :---------------- | :------------ | :--------------------------------------------------------------------------- |
| `auth_schema`     | `auth`        | users, credentials, sessions, MFA factors, recovery tokens, password history |
| `risk_schema`     | `risk`        | trust profiles, risk evaluations, EL/NRP snapshots                           |
| `accounts_schema` | `accounts`    | accounts, balances, overdraft/floor configuration, versions                  |
| `ledger_schema`   | `accounts`    | ledger transactions, double-entry journal, holds, idempotency keys           |
| `audit_schema`    | `outbox`      | hash-chained audit entries, login logs, `outbox_events`                      |

- `accounts` is the Accounts & Ledger context and owns the transaction boundary (`UnitOfWork`, `AccountLedgerPort`). `transfers` and `payments` never issue SQL; they call the port.
- Producers insert `outbox_events` only through the `OutboxWriter` port, bound to the caller's transaction.
- `@workspace/database` exposes one subpath export per schema (`@workspace/database/accounts`, …). Only the owning module's `infrastructure/` may import a subpath (ADR 0003, enforced by dependency-cruiser).
- A sixth schema, or moving a table between schemas, requires an ADR.

## Roles & Grants (ADR 0003)

- `sigma_migrator` runs migrations and seeds; `sigma_app` runs the API and outbox worker; `sigma_reporting` is a read-only pool for reporting views.
- These are `NOLOGIN` group roles. Processes connect as login roles that inherit exactly one of them: `sigma_app_login` (`DATABASE_URL`, the API), `sigma_migrator_login` (`MIGRATOR_DATABASE_URL`, migrations, seeds, `drizzle-kit`), `sigma_reporting_login` (`REPORTING_DATABASE_URL`). The API MUST NOT connect as a superuser, `BYPASSRLS`/elevated role, table/schema-object owner, or migrator; `NODE_ENV=production` requires fail-closed startup verification (`DatabaseRoleVerifier`) with bounded retries, and non-production gates `pool.query`/`pool.connect` until verified.
- Login roles and passwords are never in migrations. `pnpm --filter @workspace/database db:bootstrap` (superuser via `DATABASE_ADMIN_URL`, local and CI only) provisions them from the connection strings before `db:migrate`.
- Default privileges give tables created by later migrations `SELECT` only for `sigma_app`. A migration that creates a table MUST grant any `INSERT`, column-level `UPDATE`, or `DELETE` it needs explicitly.
- Tests run as `sigma_app_login` and MUST NOT delete rows the app role cannot delete; isolate test data with random IDs and `globalThis.e2ePrefix`.
- Journal tables and audit tables: `sigma_app` has `SELECT, INSERT` only. `UPDATE`, `DELETE`, and `TRUNCATE` are revoked. Corrections are new compensating rows, never edits.
- `sigma_app` never has table-wide `UPDATE`. It gets column-level `UPDATE` only on the columns a documented state transition changes (the matrix in ADR 0003). Identifiers, ownership, amounts, fees, and payloads are immutable; `BEFORE UPDATE` triggers also reject changes to them on `accounts`, `ledger_transactions`, `payment_holds`, and `outbox_events`. A migration that adds a mutable column grants its `UPDATE` explicitly; one that renames or drops a trigger-listed column updates the trigger.
- Roles and grants are created by committed migrations, never by hand.

## Drizzle Conventions

- One file per table; a directory per schema with an `index.ts`. Relations live only in `relations.ts`.
- Schemas reference each other by relative path (Drizzle Kit does not resolve TS aliases).
- `drizzle.config.ts` sets `schemaFilter` to the five schemas and `out: './drizzle'`.
- Migrations come from `pnpm db:generate` and are reviewed in the PR. Never hand-edit files under `drizzle/`. `db:push` is for throwaway local databases only; CI and shared environments use `db:migrate`.
- After a schema change, rebuild the package (`pnpm --filter @workspace/database build`) before using new types downstream.
- No business logic in `@workspace/database`. No hard-coded connection strings.
- Every `update`/`delete` has a `where` clause (oxlint `drizzle/enforce-*-with-where`).
- Primary keys are UUIDs; timestamps are `timestamp with time zone` in UTC.

## Money (ADR 0006)

Every monetary column:

```ts
numeric('balance', { precision: 19, scale: 4 })
```

Drizzle returns `numeric` as a string. Business code uses the `Money` value object from `shared-kernel/domain/value-objects/money.vo.ts`:

```ts
import Decimal from 'decimal.js'

import { DomainError } from '../errors/domain-error.js'

import type { ErrorCodeValue } from '../errors/error-code.js'

const D = Decimal.clone({ precision: 34, rounding: Decimal.ROUND_HALF_EVEN })
const AMOUNT_INPUT = /^(0|[1-9]\d{0,14})(\.\d{1,2})?$/

export class Money {
  readonly #value: Decimal

  private constructor(value: Decimal) {
    this.#value = value
  }

  static fromDb(value: string): Money {
    return new Money(new D(value))
  }

  static parsePositiveAmount(value: string, invalidCode: ErrorCodeValue): Money {
    if (!AMOUNT_INPUT.test(value) || new D(value).lte(0)) {
      throw new DomainError(invalidCode, 'Amount must be positive with at most 2 decimal places.')
    }
    return new Money(new D(value))
  }

  plus(other: Money): Money {
    return new Money(this.#value.plus(other.#value))
  }

  minus(other: Money): Money {
    return new Money(this.#value.minus(other.#value))
  }

  times(rate: string): Money {
    return new Money(this.#value.times(rate))
  }

  lt(other: Money): boolean {
    return this.#value.lt(other.#value)
  }

  toDb(): string {
    return this.#value.toFixed(4)
  }
}
```

- Never call `Decimal.set`. Never use `number`, `parseFloat`, `Number()`, `Math.*`, or `toFixed` on a raw number for balances, rates, fees, limits, or risk values.
- Rates are named decimal-string constants (`SAVINGS_ANNUAL_RATE = '0.025'`, `LGD = '0.75'`).
- Round once with `ROUND_HALF_EVEN` at the documented boundary. Interest: `I = B_min_daily × r / 12`, rounded to 4 dp.
- Do not copy the boilerplate `Money` value object (`parseFloat`, `CNY`).

## Transactions & Locking (ADR 0007)

Every balance mutation runs inside `UnitOfWork` → `db.transaction(async (tx) => { ... })` at `READ COMMITTED`:

1. `SET LOCAL lock_timeout = '<DB_LOCK_TIMEOUT_MS>ms'`.
2. Transfers: reject `sourceId === destinationId` (`ERR_SELF_TRANSFER_NOT_ALLOWED`) before opening the transaction.
3. Sort account IDs ascending; `SELECT ... FOR UPDATE` each row in that order.
4. Validate status, ownership, daily limits (summed inside this transaction), overdraft/floor, recovery cooldown, step-up proof.
5. Call aggregate methods (`debit`, `credit`); persist with `version = version + 1`.
6. Insert the ledger transaction, both journal rows, the idempotency record, and the outbox event.
7. Commit. No network calls inside the transaction.

```ts
const [firstId, secondId] = [sourceId, destinationId].toSorted()
const [first] = await tx.select().from(accounts).where(eq(accounts.id, firstId)).for('update')
const [second] = await tx.select().from(accounts).where(eq(accounts.id, secondId)).for('update')
```

Infrastructure maps SQLSTATE to domain errors: `55P03`, `40P01`, `40001` → `ERR_CONCURRENT_TX_CONFLICT`; `23505` on the idempotency key → replay path (ADR 0004); `23514` with constraint `trg_accounts_debit_within_floor` → `ERR_INSUFFICIENT_FUNDS`; `23514` with constraint `trg_accounts_opening_floor` → `ERR_MIN_BALANCE_FLOOR`; `23514` with `trg_ledger_transactions_double_entry` or `trg_accounts_balance_matches_journal` and anything else → `ERR_TX_ROLLBACK` (ADR 0007, ADR 0012).

Overdraft (`-L_max`) and Savings floor (`B_min`) limits gate **debits only** (SR-2.2, SR-3.1). Never add a static `CHECK` on `balance`: lowering `L_max` on an overdrawn account (SR-2.4) MUST succeed. The aggregate enforces the limit; the trigger `trg_accounts_debit_within_floor` is the database backstop. A payment settlement debits the balance before it marks its hold `COMPLETED` (ADR 0007).

Payments: commit the `PENDING_SETTLEMENT` hold → call the gateway outside any transaction (5 s timeout, circuit breaker after 5 failures) → commit the finalize or the compensating release.

## Double-Entry & Outbox

- Every completed or reversed ledger transaction (`DEPOSIT`, `WITHDRAWAL`, `TRANSFER`, `PAYMENT`, `INTEREST`) writes balanced `DEBIT` and `CREDIT` journal rows (`Σ debits = Σ credits = amount + fee_amount`, no account on both sides), using `ledger_schema.gl_accounts` (`CASH_CLEARING`, `MERCHANT_SETTLEMENT`, `FEE_INCOME`, `INTEREST_EXPENSE`) for non-customer legs (ADR 0012). `PENDING_SETTLEMENT` and `FAILED` transactions post zero legs.
- Customer accounts follow the bank-liability sign convention (`accounts.balance = Σ credits − Σ debits`). Commit-time `DEFERRABLE INITIALLY DEFERRED` constraint triggers (`trg_ledger_transactions_double_entry`, `trg_journal_entries_double_entry`, `trg_accounts_balance_matches_journal`, `trg_accounts_opening_floor`) enforce conservation, reconciliation, and opening floors at `COMMIT`. New accounts open at `0.0000` and post their opening `DEPOSIT` in the same transaction.
- A failed transaction writes no balance change, no journal row, no idempotency row, and no outbox event.
- The outbox worker polls with `FOR UPDATE SKIP LOCKED`, serializes audit appends with `pg_advisory_xact_lock`, and is idempotent on `event_id` (ADR 0005).

## Seeds & DDL Exports

- Seed at least: Low-Risk Alice (Current, `$500` overdraft), High-Risk Bob (Savings only, `$100` floor, `L_max = $0`), an `ADMIN_AUDITOR`, and a `BANK_STAFF` user. Seeds print local-only credentials; never commit real-looking secrets.
- Export the human-readable DDL to `docs/database/schema.sql` and the reference `acid_transfer.sql` for Milestone 3 (S3-11, S3-12).
