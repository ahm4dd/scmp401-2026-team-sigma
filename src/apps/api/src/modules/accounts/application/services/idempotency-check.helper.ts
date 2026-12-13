import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type {
  IdempotencyScope,
  IdempotencyStorePort,
} from '@/modules/accounts/application/ports/idempotency-store.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

export interface ScopedIdempotencyContext extends IdempotencyScope {
  readonly requestHash: string
}

export interface StoredIdempotencyReplay {
  readonly replayed: true
  readonly responseStatus: number
  readonly responseBody: Record<string, unknown>
}

export async function checkIdempotencyInTxWithStore(
  idempotencyStore: IdempotencyStorePort,
  tx: TransactionContext,
  context: ScopedIdempotencyContext,
  now: Date,
): Promise<StoredIdempotencyReplay | null> {
  const scope: IdempotencyScope = {
    userId: context.userId,
    method: context.method,
    path: context.path,
    idempotencyKey: context.idempotencyKey,
  }
  const existing = await idempotencyStore.findActiveRecord(tx, scope, now)
  if (existing.found) {
    if (existing.requestHash !== context.requestHash) {
      throw new DomainError(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
    }
    return {
      replayed: true,
      responseStatus: existing.responseStatus,
      responseBody: existing.responseBody,
    }
  }

  await idempotencyStore.deleteExpiredRecord(tx, scope, now)
  return null
}

export async function findIdempotencyOutsideTxWithStore(
  idempotencyStore: IdempotencyStorePort,
  context: ScopedIdempotencyContext,
  now: Date,
): Promise<StoredIdempotencyReplay | null> {
  const existing = await idempotencyStore.findActiveRecordOutsideTx(
    {
      userId: context.userId,
      method: context.method,
      path: context.path,
      idempotencyKey: context.idempotencyKey,
    },
    now,
  )
  if (!existing.found) {
    return null
  }
  if (existing.requestHash !== context.requestHash) {
    throw new DomainError(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
  }
  return {
    replayed: true,
    responseStatus: existing.responseStatus,
    responseBody: existing.responseBody,
  }
}
