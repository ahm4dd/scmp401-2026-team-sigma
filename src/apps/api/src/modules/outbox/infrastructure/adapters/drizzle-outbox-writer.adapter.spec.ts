import { outboxEvents } from '@workspace/database/audit'
import { describe, expect, it, vi } from 'vitest'

import { runInDrizzleTransaction } from '@/app/database/drizzle-transaction.js'
import {
  DrizzleOutboxWriter,
  OUTBOX_PAYLOAD_SCHEMA_VERSION,
} from '@/modules/outbox/infrastructure/adapters/drizzle-outbox-writer.adapter.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { OutboxMessage } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

function createFakeDb(valuesImpl: (rows: unknown) => Promise<void> = async () => undefined) {
  const values = vi.fn(valuesImpl)
  const insert = vi.fn(() => ({ values }))
  const tx = {
    execute: vi.fn(async () => undefined),
    insert,
  }
  const db = {
    transaction: vi.fn(async (callback: (executor: typeof tx) => Promise<unknown>) => callback(tx)),
  } as unknown as DrizzleExecutor

  return { db, tx, insert, values }
}

const SAMPLE_MESSAGE: OutboxMessage = {
  eventId: 'e1111111-1111-4111-8111-111111111111',
  eventType: 'risk.overdraft_suspended',
  aggregateType: 'risk_profile',
  aggregateId: 'a1111111-1111-4111-8111-111111111111',
  audit: {
    actorId: null,
    role: null,
    accountId: null,
    action: 'risk.overdraft_suspended',
    resourceType: 'risk_profile',
    resourceId: 'a1111111-1111-4111-8111-111111111111',
    amount: null,
    outcome: 'SUCCESS',
    reasonCode: 'NEGATIVE_NRP_CONSECUTIVE_CYCLES',
    requestId: 'job_risk_2026-12',
    occurredAt: '2026-12-31T23:59:59.000Z',
  },
  data: {
    userId: '11111111-1111-4111-8111-111111111111',
    overdraftLimit: '0.0000',
  },
}

describe('drizzle outbox writer adapter (ADR 0003, ADR 0005)', () => {
  it('inserts outbox rows with schemaVersion on the caller transaction', async () => {
    const writer = new DrizzleOutboxWriter()
    const { db, insert, values } = createFakeDb()

    await runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
      await writer.append(tx, [SAMPLE_MESSAGE])
    })

    expect(insert).toHaveBeenCalledTimes(1)
    expect(insert).toHaveBeenCalledWith(outboxEvents)
    expect(values).toHaveBeenCalledWith([
      {
        eventId: SAMPLE_MESSAGE.eventId,
        aggregateType: SAMPLE_MESSAGE.aggregateType,
        aggregateId: SAMPLE_MESSAGE.aggregateId,
        eventType: SAMPLE_MESSAGE.eventType,
        payload: {
          schemaVersion: OUTBOX_PAYLOAD_SCHEMA_VERSION,
          audit: SAMPLE_MESSAGE.audit,
          data: SAMPLE_MESSAGE.data,
        },
      },
    ])
  })

  it('returns without issuing an insert when messages is empty on an open transaction', async () => {
    const writer = new DrizzleOutboxWriter()
    const { db, insert } = createFakeDb()

    await runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
      await writer.append(tx, [])
    })

    expect(insert).not.toHaveBeenCalled()
  })

  it('fails closed with ERR_INTERNAL when given an invalid or closed transaction context', async () => {
    const writer = new DrizzleOutboxWriter()
    const bogusTx = Object.freeze({}) as TransactionContext

    await expect(writer.append(bogusTx, [])).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })

  it('translates database driver errors into DomainError via toPersistenceError', async () => {
    const writer = new DrizzleOutboxWriter()
    const { db } = createFakeDb(async () => {
      throw Object.assign(new Error('lock timeout'), { code: '55P03' })
    })

    await expect(
      runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
        await writer.append(tx, [SAMPLE_MESSAGE])
      }),
    ).rejects.toThrowError(DomainError)

    const { db: rollbackDb } = createFakeDb(async () => {
      throw new Error('connection dropped')
    })

    await expect(
      runInDrizzleTransaction(rollbackDb, { lockTimeoutMs: 2000 }, async (tx) => {
        await writer.append(tx, [SAMPLE_MESSAGE])
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }))
  })

  it('rejects oversized producer fields before inserting into outbox_events (ADR 0005)', async () => {
    const writer = new DrizzleOutboxWriter()
    const { db, insert } = createFakeDb()

    await expect(
      runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
        await writer.append(tx, [
          {
            ...SAMPLE_MESSAGE,
            audit: { ...SAMPLE_MESSAGE.audit, requestId: 'x'.repeat(65) },
          },
        ])
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }))

    expect(insert).not.toHaveBeenCalled()
  })
})
