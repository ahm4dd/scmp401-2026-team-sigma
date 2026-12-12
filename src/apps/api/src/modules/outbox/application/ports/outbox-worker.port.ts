import type { ParsedOutboxWorkerEnvelope } from '@/modules/outbox/domain/outbox-envelope.js'

export const OUTBOX_WORKER_REPOSITORY_PORT_TOKEN = Symbol('OUTBOX_WORKER_REPOSITORY_PORT_TOKEN')
export const OUTBOX_NOTIFICATION_PORT_TOKEN = Symbol('OUTBOX_NOTIFICATION_PORT_TOKEN')

export interface OutboxBatchResult {
  readonly claimedCount: number
  readonly processedCount: number
  readonly retriedCount: number
  readonly failedCount: number
  readonly stoppedEarly: boolean
}

export interface FailedOutboxEventRecord {
  readonly outboxId: string
  readonly seqNo: bigint
  readonly eventId: string
  readonly eventType: string
  readonly aggregateType: string
  readonly aggregateId: string
  readonly retryCount: number
  readonly createdAt: Date
  readonly processedAt: Date | null
}

export type OutboxClaimAndAuditResult =
  | { readonly status: 'EMPTY' }
  | {
      readonly status: 'READY_FOR_DISPATCH'
      readonly outboxId: string
      readonly eventId: string
      readonly eventType: string
      readonly retryCount: number
      readonly envelope: ParsedOutboxWorkerEnvelope
    }
  | {
      readonly status: 'POISON'
      readonly outboxId: string
      readonly eventId: string
      readonly eventType: string
      readonly retryCount: number
      readonly sqlState: string | null
    }
  | {
      readonly status: 'RETRYABLE_ERROR'
      readonly outboxId: string
      readonly eventId: string
      readonly eventType: string
      readonly retryCount: number
      readonly sqlState: string | null
    }
  | {
      readonly status: 'LOCK_CONTENTION'
      readonly outboxId: string
      readonly eventId: string
      readonly eventType: string
      readonly retryCount: number
      readonly sqlState: '55P03'
    }

export interface OutboxNotificationMessage {
  readonly eventId: string
  readonly eventType: string
  readonly recipientUserId: string | null
  readonly reasonCode: string | null
  readonly requestId: string
  readonly occurredAt: string
}

export interface OutboxNotificationPort {
  dispatch(message: OutboxNotificationMessage): Promise<void>
}

export interface OutboxWorkerRepositoryPort {
  /**
   * Claims the oldest eligible PENDING outbox row (`FOR UPDATE SKIP LOCKED`), appends its
   * hash-chained record into `audit_schema.audit_logs` under `pg_advisory_xact_lock`, and
   * leases the row via `next_retry_at` for downstream consumer dispatch (ADR 0005).
   */
  appendAuditAndLeaseNextPending(now: Date, leaseMs: number): Promise<OutboxClaimAndAuditResult>
  markProcessed(outboxId: string, processedAt: Date): Promise<void>
  scheduleRetry(
    outboxId: string,
    expectedRetryCount: number,
    nextRetryCount: number,
    nextRetryAt: Date,
  ): Promise<boolean>
  markFailed(
    outboxId: string,
    expectedRetryCount: number,
    nextRetryCount: number,
    processedAt: Date,
  ): Promise<boolean>
  listFailedEvents(limit?: number): Promise<readonly FailedOutboxEventRecord[]>
  countFailedEvents(): Promise<number>
}
