import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

/**
 * Port through which every producer context writes `audit_schema.outbox_events` rows
 * (ADR 0003 "OutboxWriter port", ADR 0005, Rule 03).
 *
 * Location (Rule 01): owned by the `outbox` context, so it lives in the owner's
 * `application/ports/`; producers import it through that path (an allowed cross-context import).
 * It has one consumer today (`risk`); promote it to `shared-kernel/application/ports/` when the
 * second producer (`accounts`, #35) starts using it.
 */
export const OUTBOX_WRITER_PORT_TOKEN = Symbol('OUTBOX_WRITER_PORT_TOKEN')

export type OutboxJsonValue =
  | string
  | number
  | boolean
  | null
  | readonly OutboxJsonValue[]
  | { readonly [key: string]: OutboxJsonValue }

/**
 * Exactly the producer-supplied columns of `audit_schema.audit_logs` (api_contract §6.6). The
 * outbox worker (S3-23) copies them into the audit row and adds `event_id`, `prev_hash` and
 * `entry_hash` (ADR 0005). Money is a 4-dp decimal string; timestamps are ISO 8601 UTC.
 */
export interface OutboxAuditEnvelope {
  /** Authenticated user who caused the event, or `null` for a system job. */
  readonly actorId: string | null
  readonly role: RoleValue | null
  readonly accountId: string | null
  /** Same value as the message's `eventType`. */
  readonly action: string
  readonly resourceType: string | null
  readonly resourceId: string | null
  readonly amount: string | null
  readonly outcome: 'SUCCESS' | 'FAILURE'
  readonly reasonCode: string | null
  /** `X-Request-Id` of the HTTP request, or the correlation ID of the job run. */
  readonly requestId: string
  readonly occurredAt: string
}

/**
 * One outbox row. Stored as `payload = { schemaVersion: 1, audit, data }`.
 *
 * `eventType` naming: `<owning-context>.<snake_case_past_tense>` (for example
 * `risk.overdraft_suspended`), matching the dot-separated audit `action` (api_contract §6.6).
 */
export interface OutboxMessage {
  /** Unique, producer-generated UUID; the worker is idempotent on it (ADR 0005). */
  readonly eventId: string
  readonly eventType: string
  readonly aggregateType: string
  readonly aggregateId: string
  readonly audit: OutboxAuditEnvelope
  /** Event-specific facts consumers need (for example `userId` for `accounts`). */
  readonly data: Readonly<Record<string, OutboxJsonValue>>
}

export interface OutboxWriterPort {
  /**
   * Inserts `messages` on the caller's open transaction `tx`, so they commit or roll back with
   * the state change they describe. Fails closed if `tx` is not an open transaction.
   */
  append(tx: TransactionContext, messages: readonly OutboxMessage[]): Promise<void>
}
