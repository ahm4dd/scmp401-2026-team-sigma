import { Inject, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { auditLogs, outboxEvents } from '@workspace/database/audit'
import { and, asc, desc, eq, isNull, lte, or, sql } from 'drizzle-orm'

import { DB_TOKEN } from '@/app/database/database.tokens.js'
import {
  drizzleExecutorOf,
  getPgErrorDetails,
  runInDrizzleTransaction,
  toPersistenceError,
} from '@/app/database/drizzle-transaction.js'
import {
  AUDIT_CHAIN_ADVISORY_LOCK_KEY,
  OutboxPoisonPayloadError,
  parseOutboxWorkerPayload,
} from '@/modules/outbox/domain/outbox-envelope.js'
import {
  AUDIT_CHAIN_GENESIS_PREV_HASH,
  computeAuditEntryHash,
} from '@/modules/outbox/infrastructure/audit-hash-chain.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type {
  FailedOutboxEventRecord,
  OutboxClaimAndAuditResult,
  OutboxWorkerRepositoryPort,
} from '@/modules/outbox/application/ports/outbox-worker.port.js'

const AUDIT_LOGS_EVENT_ID_CONSTRAINT = 'uq_audit_logs_event_id'
const DEFAULT_FAILED_LIST_LIMIT = 100

interface ClaimedOutboxRow {
  readonly outboxId: string
  readonly eventId: string
  readonly eventType: string
  readonly payload: unknown
  readonly retryCount: number
}

function isNonRetryableSqlState(
  sqlState: string | undefined,
  constraint: string | undefined,
): boolean {
  if (sqlState === undefined) {
    return false
  }
  if (sqlState === '23505' && constraint === AUDIT_LOGS_EVENT_ID_CONSTRAINT) {
    return false
  }
  return sqlState.startsWith('22') || sqlState.startsWith('23')
}

/**
 * Drizzle repository implementing transactional `audit_schema.outbox_events` polling,
 * serialized `pg_advisory_xact_lock` SHA-256 hash-chain appends into `audit_schema.audit_logs`,
 * and poison-message classification (ADR 0003, ADR 0005).
 */
@Injectable()
export class DrizzleOutboxWorkerRepository implements OutboxWorkerRepositoryPort {
  constructor(
    @Inject(DB_TOKEN)
    private readonly db: DrizzleExecutor | null,
    private readonly config: ConfigService,
  ) {}

  #requireDb(): DrizzleExecutor {
    if (!this.db) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    return this.db
  }

  #lockTimeoutMs(): number {
    return this.config.getOrThrow<number>('DB_LOCK_TIMEOUT_MS')
  }

  async appendAuditAndLeaseNextPending(
    now: Date,
    leaseMs: number,
  ): Promise<OutboxClaimAndAuditResult> {
    const db = this.#requireDb()
    let claimed: ClaimedOutboxRow | null = null
    let rawError: unknown = null

    try {
      const result = await runInDrizzleTransaction(
        db,
        { lockTimeoutMs: this.#lockTimeoutMs() },
        async (tx) => {
          const executor = drizzleExecutorOf(tx)
          try {
            const [row] = await executor
              .select({
                outboxId: outboxEvents.outboxId,
                eventId: outboxEvents.eventId,
                eventType: outboxEvents.eventType,
                payload: outboxEvents.payload,
                retryCount: outboxEvents.retryCount,
              })
              .from(outboxEvents)
              .where(
                and(
                  eq(outboxEvents.status, 'PENDING'),
                  or(isNull(outboxEvents.nextRetryAt), lte(outboxEvents.nextRetryAt, now)),
                ),
              )
              .orderBy(asc(outboxEvents.seqNo))
              .limit(1)
              .for('update', { skipLocked: true })

            if (!row) {
              return { status: 'EMPTY' } satisfies OutboxClaimAndAuditResult
            }
            claimed = row

            const envelope = parseOutboxWorkerPayload(row.eventId, row.payload)

            await executor.execute(
              sql`SELECT pg_advisory_xact_lock(${AUDIT_CHAIN_ADVISORY_LOCK_KEY})`,
            )

            const existingAudit = await executor
              .select({ auditId: auditLogs.auditId })
              .from(auditLogs)
              .where(eq(auditLogs.eventId, row.eventId))
              .limit(1)

            if (existingAudit.length === 0) {
              const [head] = await executor
                .select({ entryHash: auditLogs.entryHash })
                .from(auditLogs)
                .orderBy(desc(auditLogs.chainSeq))
                .limit(1)

              const prevHash = head?.entryHash ?? AUDIT_CHAIN_GENESIS_PREV_HASH
              const entryHash = computeAuditEntryHash(prevHash, envelope.audit)

              await executor
                .insert(auditLogs)
                .values({
                  eventId: row.eventId,
                  actorId: envelope.audit.actorId,
                  accountId: envelope.audit.accountId,
                  occurredAt: new Date(envelope.audit.occurredAt),
                  role: envelope.audit.role,
                  action: envelope.audit.action,
                  resourceType: envelope.audit.resourceType,
                  resourceId: envelope.audit.resourceId,
                  amount: envelope.audit.amount,
                  outcome: envelope.audit.outcome,
                  reasonCode: envelope.audit.reasonCode,
                  requestId: envelope.audit.requestId,
                  prevHash,
                  entryHash,
                })
                .onConflictDoNothing({ target: auditLogs.eventId })
            }

            // Lease the claimed row while downstream consumers run outside this lock/tx.
            await executor
              .update(outboxEvents)
              .set({ nextRetryAt: new Date(now.getTime() + leaseMs) })
              .where(
                and(eq(outboxEvents.outboxId, row.outboxId), eq(outboxEvents.status, 'PENDING')),
              )

            return {
              status: 'READY_FOR_DISPATCH',
              outboxId: row.outboxId,
              eventId: row.eventId,
              eventType: row.eventType,
              retryCount: row.retryCount,
              envelope,
            } satisfies OutboxClaimAndAuditResult
          } catch (error) {
            rawError = error
            throw error
          }
        },
      )

      return result
    } catch (txError) {
      const failure = rawError ?? txError
      if (claimed === null) {
        throw failure
      }
      const claimedRow: ClaimedOutboxRow = claimed
      const pgDetails = getPgErrorDetails(failure)
      if (
        failure instanceof OutboxPoisonPayloadError ||
        isNonRetryableSqlState(pgDetails.sqlState, pgDetails.constraint)
      ) {
        return {
          status: 'POISON',
          outboxId: claimedRow.outboxId,
          eventId: claimedRow.eventId,
          eventType: claimedRow.eventType,
          retryCount: claimedRow.retryCount,
          sqlState: pgDetails.sqlState ?? null,
        }
      }

      if (pgDetails.sqlState === '55P03') {
        return {
          status: 'LOCK_CONTENTION',
          outboxId: claimedRow.outboxId,
          eventId: claimedRow.eventId,
          eventType: claimedRow.eventType,
          retryCount: claimedRow.retryCount,
          sqlState: '55P03',
        }
      }

      return {
        status: 'RETRYABLE_ERROR',
        outboxId: claimedRow.outboxId,
        eventId: claimedRow.eventId,
        eventType: claimedRow.eventType,
        retryCount: claimedRow.retryCount,
        sqlState: pgDetails.sqlState ?? null,
      }
    }
  }

  async markProcessed(outboxId: string, processedAt: Date): Promise<void> {
    const db = this.#requireDb()
    try {
      await db
        .update(outboxEvents)
        .set({
          status: 'PROCESSED',
          processedAt,
          nextRetryAt: null,
        })
        .where(and(eq(outboxEvents.outboxId, outboxId), eq(outboxEvents.status, 'PENDING')))
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async scheduleRetry(
    outboxId: string,
    expectedRetryCount: number,
    nextRetryCount: number,
    nextRetryAt: Date,
  ): Promise<boolean> {
    const db = this.#requireDb()
    try {
      const updated = await db
        .update(outboxEvents)
        .set({
          retryCount: nextRetryCount,
          nextRetryAt,
        })
        .where(
          and(
            eq(outboxEvents.outboxId, outboxId),
            eq(outboxEvents.status, 'PENDING'),
            eq(outboxEvents.retryCount, expectedRetryCount),
          ),
        )
        .returning({ outboxId: outboxEvents.outboxId })
      return updated.length === 1
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async markFailed(
    outboxId: string,
    expectedRetryCount: number,
    nextRetryCount: number,
    processedAt: Date,
  ): Promise<boolean> {
    const db = this.#requireDb()
    try {
      const updated = await db
        .update(outboxEvents)
        .set({
          status: 'FAILED',
          retryCount: nextRetryCount,
          processedAt,
          nextRetryAt: null,
        })
        .where(
          and(
            eq(outboxEvents.outboxId, outboxId),
            eq(outboxEvents.status, 'PENDING'),
            eq(outboxEvents.retryCount, expectedRetryCount),
          ),
        )
        .returning({ outboxId: outboxEvents.outboxId })
      return updated.length === 1
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async listFailedEvents(
    limit: number = DEFAULT_FAILED_LIST_LIMIT,
  ): Promise<readonly FailedOutboxEventRecord[]> {
    const db = this.#requireDb()
    const boundedLimit = Math.max(1, Math.min(limit, 500))
    try {
      return await db
        .select({
          outboxId: outboxEvents.outboxId,
          seqNo: outboxEvents.seqNo,
          eventId: outboxEvents.eventId,
          eventType: outboxEvents.eventType,
          aggregateType: outboxEvents.aggregateType,
          aggregateId: outboxEvents.aggregateId,
          retryCount: outboxEvents.retryCount,
          createdAt: outboxEvents.createdAt,
          processedAt: outboxEvents.processedAt,
        })
        .from(outboxEvents)
        .where(eq(outboxEvents.status, 'FAILED'))
        .orderBy(asc(outboxEvents.seqNo))
        .limit(boundedLimit)
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async countFailedEvents(): Promise<number> {
    const db = this.#requireDb()
    try {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(outboxEvents)
        .where(eq(outboxEvents.status, 'FAILED'))
      return row?.count ?? 0
    } catch (error) {
      throw toPersistenceError(error)
    }
  }
}
