# 0007 — Concurrency Control for Ledger Writes

- **Status:** Accepted
- **Date:** 2026-12-09
- **Deciders:** System Architects, Database & Back-End Lead
- **Requirements:** SR-3 preamble, SR-2.2, SR-2.3, SR-2.4, SR-3.1, SR-3.4, SR-3.5, NFR Safety, RTM `SecurityAndResilience.spec.ts`

## Context

The SRS requires mutating financial requests to run under "`SERIALIZABLE` / pessimistic row-level locking (`SELECT ... FOR UPDATE`)", with deadlock-free ordered locks for transfers and `ERR_CONCURRENT_TX_CONFLICT` on lock-contention timeout. The earlier rules never stated the isolation level, how the lock timeout is set, or which database errors map to the SRS code.

The RTM concurrency proof requires deterministic business outcomes: two simultaneous `$400` withdrawals against `$200` with a `$500` overdraft must return exactly one `200` and one `422`, final balance `-$200.0000`.

## Options Considered

1. `SERIALIZABLE` isolation — the second withdrawal would often fail with serialization error `40001` (a `409`) instead of the required `422`, unless the app retries automatically. Retries add latency and complexity.
2. `READ COMMITTED` (PostgreSQL default) plus pessimistic `SELECT ... FOR UPDATE` in ascending ID order — the second request waits for the lock, re-reads the committed balance, and fails the business rule with `422`.

## Decision

Option 2 (the SRS's "pessimistic row-level locking" branch).

- Every balance-mutating use case MUST run in one `db.transaction()` at `READ COMMITTED`, owned by `accounts` and exposed through `UnitOfWork`.
- The first statement in the transaction MUST be `SET LOCAL lock_timeout = '<DB_LOCK_TIMEOUT_MS>ms'` (configuration, default `2000`).
- Rows MUST be locked with `SELECT ... FOR UPDATE` in ascending account-ID order, **before** any balance or limit check.
- Daily-limit sums (SR-3.1, SR-3.4) MUST be computed inside the same transaction, after the account row is locked, so the lock serializes them.
- These SQLSTATEs MUST roll back and map to `ERR_CONCURRENT_TX_CONFLICT` (`409`): `55P03` (lock not available), `40P01` (deadlock detected), `40001` (serialization failure). The API MUST NOT retry automatically inside the request; the client retries with the same `X-Idempotency-Key`, which is safe (ADR 0004).
- Any other database failure inside a financial transaction rolls back and maps to `ERR_TX_ROLLBACK` with no internal detail.
- No network call (payment gateway, notification, HTTP) may run inside a database transaction. Payments use three steps: commit the `PENDING_SETTLEMENT` hold → call the gateway (5 s timeout, circuit breaker) → commit the finalize or the compensating release.

### Database backstop for overdraft and Savings floor (#67)

SR-2.2 and SR-3.1 state the overdraft and Savings floor as rules on a **debit** (`Balance_new < -L_max`, `Balance_old - A >= B_min`). SR-2.4 lowers `L_max` to `0` precisely on overdrawn accounts, and tier downgrades lower it from `500` to `200`. A static `CHECK (balance + overdraft_limit >= 0)` is evaluated on every update, so it blocked both. The static CHECKs are replaced by one trigger:

- The `Account` aggregate (S3-22) is the primary enforcement and returns `ERR_INSUFFICIENT_FUNDS` before any write. The database is a backstop against application bugs, not a second business rule.
- `accounts_schema.trg_accounts_debit_within_floor` (`BEFORE INSERT OR UPDATE OF balance`) uses the floor `-overdraft_limit` for Current accounts, `min_balance_floor` (`B_min`) for open Savings accounts, and `0` for a Savings account being `CLOSED`.
  - `INSERT`: the opening balance MUST be at or above the floor.
  - `UPDATE`: only a balance **decrease** that ends below the floor is rejected. Credits, limit changes, floor changes, and status changes always pass, so an overdrawn account can be suspended or downgraded; it then accepts credits and rejects further debits.
  - The settlement debit of a payment hold is a forced post: the gateway has already moved the money. To prevent arbitrary debits from bypassing the floor whenever an open hold exists (`#103` / C1), the settlement transaction MUST bind the exemption explicitly via `SELECT set_config('sigma.settling_payment_hold_id', '<payment_id>', true)` (`SET LOCAL`) before debiting `accounts`. `trg_accounts_debit_within_floor` verifies the exact `payment_id` is `PENDING_SETTLEMENT` on that account with `amount + fee_amount = OLD.balance - NEW.balance`, marks the exemption single-use per transaction (`sigma.settling_payment_hold_consumed`), and the `DEFERRABLE INITIALLY DEFERRED` trigger `trg_accounts_verify_hold_settlement` asserts at `COMMIT` that both `payment_holds` and its linked `PAYMENT` `ledger_transactions` row transitioned to `COMPLETED`. `trg_payment_holds_status_transition` forbids transitioning finalized holds back to `PENDING_SETTLEMENT`.
- The trigger raises SQLSTATE `23514` (`check_violation`) with constraint name `trg_accounts_debit_within_floor`. The shared persistence mapper (`app/database/drizzle-transaction.ts`) MUST map `trg_accounts_debit_within_floor` to `422 ERR_INSUFFICIENT_FUNDS`, `trg_accounts_opening_floor` to `422 ERR_MIN_BALANCE_FLOOR`, and every other `23514` to `500 ERR_TX_ROLLBACK`.

### Amendment (2026-12-11, #68): non-ledger transactions and the transaction handle

- A context that must commit several rows atomically without mutating balances (for example `risk`: trust profile + EL/NRP snapshot rows + outbox event for one billing cycle, SR-2.4) MUST use its **own** unit-of-work port (`RiskUnitOfWorkPort`), not the accounts `UnitOfWork`. It follows the same rules: `READ COMMITTED`, `lock_timeout` first, `SELECT ... FOR UPDATE` on the row it changes, the SQLSTATE mapping above, and no network calls.
- The transaction crosses ports as an opaque `TransactionContext` (`shared-kernel/application/ports/transaction-context.ts`). Application code never sees a Drizzle type; only infrastructure creates or unwraps a handle (`app/database/drizzle-transaction.ts`), and a handle is rejected once its transaction has finished. No ambient (CLS) transaction is used: every port call that must be atomic receives the handle explicitly.
- `23505` (unique violation) is **not** a concurrency conflict. It maps to the idempotency replay path where ADR 0004 applies and to `ERR_TX_ROLLBACK` everywhere else.

## Consequences

- Positive: deterministic `422` for business-rule races; deadlock-free by construction; the timeout path is testable.
- Negative: hot accounts serialize. Acceptable at the SRS load target (50 concurrent users, p95 < 1.5 s).
- Open question for S3-02: the calendar-day boundary (timezone) for daily limits. Until decided, use UTC and flag it in the PR.
