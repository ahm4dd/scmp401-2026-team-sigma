# 0005 — Outbox Worker and Audit Hash Chain

- **Status:** Proposed
- **Date:** 2026-12-09 (amended 2026-12-11 for `#75`: poison-message handling; `#69`: `OutboxWriter` port and envelope; `#90`: outbox pruning, DR-4 security events in chain, pinned canonical hash spec)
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

### Poison Messages (amendment, `#75`)

Because appends are serialized, one event that can never be appended would otherwise be retried forever at the head of the queue and stall the whole chain. Audit appends MUST NOT be blockable by request input.

- Each event is appended in its own transaction (or savepoint), so a failure rolls back only that event's audit row and never a sibling's.
- A failed append increments `retry_count` and sets `next_retry_at` with exponential backoff. The poll selects only `status = 'PENDING' AND (next_retry_at IS NULL OR next_retry_at <= now())`, so a row waiting to retry MUST NOT hold back later rows.
- After a bounded number of attempts, or at once for a non-retryable error (SQLSTATE class `22` data exceptions, or class `23` constraint violations other than the `event_id` unique replay), the worker MUST set `status = 'FAILED'` and `processed_at`, and raise an alert: an `error` log line with `event_id`, `event_type`, the SQLSTATE and the attempt count, never the payload. The attempt limit is a named constant or validated config value chosen by S3-23.
- The chain links only rows that were appended: the next entry's `prev_hash` is the `entry_hash` of the last committed audit row. A `FAILED` event leaves no entry and no placeholder. Chain verification MUST follow `prev_hash` links and MUST NOT assume `chain_seq` is gap-free (identity values are consumed by rolled-back appends).
- Chain order is append order. A retried event may be appended after later events; `occurred_at` keeps the business time.
- A `FAILED` row is never edited into the chain. After the cause is fixed, an operator re-queues it (new attempt, `PENDING`) and it is appended at the current head. Unresolved `FAILED` rows MUST be visible to `BANK_STAFF`/`ADMIN_AUDITOR` (Admin Risk Report or an operational view), because each one is a missing DR-4 audit record until resolved.
- Producers bound audit-bound fields at the source so poison rows stay exceptional: the request id is validated at ingress to fit `request_id varchar(64)` (Rule 02), and `OutboxWriter` SHOULD reject a payload whose audit fields exceed their column widths before the business transaction commits.

The BullMQ mention in the architecture specification is superseded by this ADR.

### Amendment (2026-12-11, #69): `OutboxWriter` port, payload envelope, and `risk.overdraft_suspended`

- `OutboxModule` (`@Global()`) exports `OUTBOX_WRITER_PORT_TOKEN` (`OutboxWriterPort`), implemented by `DrizzleOutboxWriter` — the only module code allowed to import `@workspace/database/audit` (ADR 0003). Producers call `outbox.append(tx, messages)` on their open `TransactionContext` (ADR 0007 amendment) before calling `clearDomainEvents()`, so events commit or roll back with the state change. Promote the port to `shared-kernel/application/ports/` when the second producer (`accounts`, #35) adopts it (Rule 01).
- Every `outbox_events.payload` uses versioned envelope `{ schemaVersion: 1, audit, data }`:
  - `audit` carries the exact producer-supplied `audit_schema.audit_logs` columns (`actorId`, `role`, `accountId`, `action`, `resourceType`, `resourceId`, `amount`, `outcome`, `reasonCode`, `requestId`, `occurredAt`), with money as 4-dp decimal strings and timestamps in ISO 8601 UTC.
  - `data` carries event-specific facts for downstream consumers.
  - `eventType` (and `audit.action`) uses `<owning-context>.<snake_case_past_tense>`.
- `risk.overdraft_suspended` consumer contract for `accounts` (#35): emitted once when a customer hits two consecutive negative-NRP UTC calendar months (SR-2.4), carrying `data.userId` and `data.overdraftLimit = "0.0000"`. Because `accounts` does not yet exist at this stage and #67 fixes the balance/overdraft CHECK constraint for already-overdrawn accounts, `accounts` (#35) MUST enforce `min(account.overdraft_limit, riskProfile.currentOverdraftLimit)` on debits and consume `risk.overdraft_suspended` to lower `accounts.overdraft_limit` to `0.0000` for every Current Account owned by `data.userId`.
- The DR-3 single-transaction AML threshold (`>= $10,000.00`) is raised by the ledger transaction that moves the money (`accounts`, #35), not by `risk`; the unused `AmlThresholdFlaggedEvent` and `AML_REPORTING_THRESHOLD` constant were removed from `risk`.

### Amendment (2026-12-11, #90 / F14): Outbox Pruning, DR-4 Security Event Chaining, and Pinned Canonical Hash Specification

1. **Outbox pruning without blocking 7-year audit retention:** The physical foreign key from `audit_schema.audit_logs.event_id` to `audit_schema.outbox_events.event_id` (`ON DELETE RESTRICT`) is dropped while retaining `UNIQUE (event_id)` (`uq_audit_logs_event_id`) on `audit_logs`. Idempotency of audit appends remains DB-enforced via `uq_audit_logs_event_id`, and processed `outbox_events` rows may now be pruned on an operational schedule without blocking or altering 7-year immutable `audit_logs` retention.
2. **DR-4 security events in the hash chain:** Security-relevant authentication and recovery events — including failed logins, account lockouts (`SR-1.2`), password/MFA recovery attempts and lockouts (`UC-08`, `SR-1.3`, `SR-1.4`), and staff unlocks (`SR-1.5`) — MUST be routed through `audit_schema.outbox_events` → `audit_schema.audit_logs` so they enter the tamper-evident SHA-256 hash chain. `audit_schema.login_logs` remains the operational, high-volume query log for login history and rate/IP telemetry, not the sole DR-4 compliance record.
3. **Pinned canonical audit entry hash specification:**
   - **Hashed object (exact 12 keys, alphabetical UTF-16 order per RFC 8785 / JCS):**
     `{ accountId, action, actorId, amount, eventId, occurredAt, outcome, reasonCode, requestId, resourceId, resourceType, role }`
   - **Field normalization:**
     - All 12 keys MUST be present; nullable columns (`accountId`, `actorId`, `amount`, `reasonCode`, `resourceId`, `resourceType`, `role`) MUST be serialized as explicit JSON `null` (never omitted).
     - `occurredAt`: ISO 8601 UTC millisecond timestamp (`YYYY-MM-DDTHH:mm:ss.sssZ`, matching `Date.prototype.toISOString()`).
     - `amount`: 4-decimal-place string matching `numeric(19,4)` (e.g. `"1250.0000"`) or `null`.
     - `outcome`: `"SUCCESS"` or `"FAILURE"`.
     - Surrogate DB identifiers (`audit_id`, `chain_seq`) are excluded; `eventId` uniquely binds the entry to its originating event.
   - **Genesis `prev_hash`:** `'0'.repeat(64)` (`0000000000000000000000000000000000000000000000000000000000000000`).
   - **Hash formula:** `entry_hash = SHA-256(prev_hash || canonicalJson)` encoded as 64 lowercase hexadecimal characters over the UTF-8 concatenation of `prev_hash` and the RFC 8785 canonical JSON string.
   - **Reference verifier:** `src/apps/api/src/modules/outbox/domain/audit-canonical-payload.ts` and `src/apps/api/src/modules/outbox/infrastructure/audit-hash-chain.ts`, verified end-to-end against the seeded genesis entry and multi-entry chains in `audit-hash-chain.e2e-spec.ts`.

## Consequences

- Positive: no new infrastructure; one source of truth; chain order is guaranteed by the database.
- Negative: polling adds latency (seconds) to audit and notification delivery. Acceptable: both are asynchronous by design (architecture spec §2.3, AP side).
- Negative: a `FAILED` event is a missing audit record until an operator resolves it; the alert and the staff-visible list exist so it cannot go unnoticed.
- Follow-up: S3-11 adds `outbox_events` and audit tables (`outbox_status_enum` already has `FAILED`; `retry_count` and `next_retry_at` exist); S3-23 implements the worker, including the poison-message path; S3-24 verifies chain integrity in `AdminRiskReporting.spec.ts`, including that a poison event becomes `FAILED` and later events still chain.
