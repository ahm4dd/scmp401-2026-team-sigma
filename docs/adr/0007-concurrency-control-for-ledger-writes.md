# 0007 — Concurrency Control for Ledger Writes

- **Status:** Proposed
- **Date:** 2026-12-09
- **Deciders:** System Architects, Database & Back-End Lead
- **Requirements:** SR-3 preamble, SR-3.1, SR-3.4, SR-3.5, NFR Safety, RTM `SecurityAndResilience.spec.ts`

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

## Consequences

- Positive: deterministic `422` for business-rule races; deadlock-free by construction; the timeout path is testable.
- Negative: hot accounts serialize. Acceptable at the SRS load target (50 concurrent users, p95 < 1.5 s).
- Open question for S3-02: the calendar-day boundary (timezone) for daily limits. Until decided, use UTC and flag it in the PR.
