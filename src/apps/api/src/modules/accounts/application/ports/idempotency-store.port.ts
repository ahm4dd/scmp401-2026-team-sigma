import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

export const IDEMPOTENCY_STORE_PORT_TOKEN = Symbol('IDEMPOTENCY_STORE_PORT_TOKEN')

export interface IdempotencyScope {
  readonly userId: string
  readonly method: string
  readonly path: string
  readonly idempotencyKey: string
}

export interface IdempotencyStoredResponse {
  readonly requestHash: string
  readonly responseStatus: number
  readonly responseBody: Record<string, unknown>
}

export type IdempotencyLookupResult =
  | { readonly found: false }
  | ({ readonly found: true } & IdempotencyStoredResponse)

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
  saveRecord(tx: TransactionContext, input: SaveIdempotencyRecordInput): Promise<void>
}
