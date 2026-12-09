# 0005 — Outbox Worker and Audit Hash Chain

- **Status:** Proposed
- **Date:** 2026-12-09
- **Deciders:** System Architects
- **Requirements:** DR-4, SR-1.2 (lockout audit + notification), SR-4.4, NFR External (Legal)

## Context

The architecture specification (§2.1) says the transactional outbox is processed by a "lightweight Redis/BullMQ worker". The engineering standards say the worker polls `outbox_events` with `FOR UPDATE SKIP LOCKED`. `technology-choices.md` lists no queue library. Audit entries form a SHA-256 hash chain, so appends must be strictly ordered.

## Options Considered

1. BullMQ on Redis — adds a dependency and a second source of truth; the outbox row still has to be read from PostgreSQL first.
2. Database polling with `@nestjs/schedule`, `FOR UPDATE SKIP LOCKED`, and a transaction-scoped advisory lock for chain appends.

## Decision

Option 2.

- The worker MUST run inside the API process via `@nestjs/schedule` and poll `audit_schema.outbox_events` for `status = 'PENDING'` in `id` order, in batches, using `SELECT ... FOR UPDATE SKIP LOCKED`.
- Audit appends MUST be serialized with `pg_advisory_xact_lock(<constant chain key>)` taken in the same transaction that reads the last `entry_hash` and inserts the new audit row.
- `entry_hash = SHA-256(prev_hash || canonicalJson(entry_without_hashes))`, using RFC 8785 canonical JSON (see ADR 0004). The genesis entry uses a documented constant `prev_hash`.
- Each outbox event carries a unique `event_id`. Audit insert and notification dispatch MUST be idempotent on `event_id`, so a retry after a crash never duplicates an entry.
- A notification failure marks the outbox row for retry with backoff. It never rolls back or alters the original ledger transaction.
- Tests call the worker's `processBatch()` method directly. No sleeps.

The BullMQ mention in the architecture specification is superseded by this ADR.

## Consequences

- Positive: no new infrastructure; one source of truth; chain order is guaranteed by the database.
- Negative: polling adds latency (seconds) to audit and notification delivery. Acceptable: both are asynchronous by design (architecture spec §2.3, AP side).
- Follow-up: S3-11 adds `outbox_events` and audit tables; S3-23 implements the worker; S3-24 verifies chain integrity in `AdminRiskReporting.spec.ts`.
