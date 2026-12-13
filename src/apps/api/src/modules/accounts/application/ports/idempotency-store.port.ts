import type {
  IdempotencyLookupResult,
  IdempotencyScope,
  IdempotencyStoredResponse,
} from '@/shared-kernel/application/ports/idempotency-lookup.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

export const IDEMPOTENCY_STORE_PORT_TOKEN = Symbol('IDEMPOTENCY_STORE_PORT_TOKEN')

export type { IdempotencyLookupResult, IdempotencyScope, IdempotencyStoredResponse }

export interface SaveIdempotencyRecordInput extends IdempotencyScope {
  readonly requestHash: string
  readonly responseStatus: number
  readonly responseBody: Record<string, unknown>
  readonly createdAt: Date
  readonly expiresAt: Date
}

export interface IdempotencyStorePort {
  findActiveRecord(
    tx: TransactionContext,
    scope: IdempotencyScope,
    now: Date,
  ): Promise<IdempotencyLookupResult>
  findActiveRecordOutsideTx(scope: IdempotencyScope, now: Date): Promise<IdempotencyLookupResult>
  deleteExpiredRecord(tx: TransactionContext, scope: IdempotencyScope, now: Date): Promise<void>
  deleteExpiredRecords(now: Date, batchSize?: number): Promise<number>
  saveRecord(tx: TransactionContext, input: SaveIdempotencyRecordInput): Promise<void>
}
