import { loginLogs } from '@workspace/database/audit'
import { describe, expect, it, vi } from 'vitest'

import { runInDrizzleTransaction } from '@/app/database/drizzle-transaction.js'
import { DrizzleLoginLogWriter } from '@/modules/outbox/infrastructure/adapters/drizzle-login-log-writer.adapter.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { LoginLogEntry } from '@/modules/outbox/application/ports/login-log-writer.port.js'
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

  return { db, insert, values }
}

const BASE_ENTRY: LoginLogEntry = {
  userId: '11111111-1111-4111-8111-111111111111',
  emailAttempted: '  Alice@Sigma.Local ',
  outcome: 'SUCCESS',
  failureReason: null,
  ipAddress: '::ffff:192.168.1.42',
  userAgent: 'Mozilla/5.0',
  requestId: 'req_123',
  occurredAt: new Date('2026-12-12T00:00:00.000Z'),
}

describe('drizzle login log writer adapter (ADR 0003)', () => {
  it('inserts normalized login log rows on the caller transaction', async () => {
    const writer = new DrizzleLoginLogWriter()
    const { db, insert, values } = createFakeDb()

    await runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
      await writer.append(tx, BASE_ENTRY)
    })

    expect(insert).toHaveBeenCalledWith(loginLogs)
    expect(values).toHaveBeenCalledWith({
      userId: BASE_ENTRY.userId,
      emailAttempted: 'alice@sigma.local',
      outcome: 'SUCCESS',
      failureReason: null,
      ipAddress: '192.168.1.42',
      userAgent: 'Mozilla/5.0',
      requestId: 'req_123',
      occurredAt: BASE_ENTRY.occurredAt,
    })
  })

  it('normalizes invalid IP addresses to 0.0.0.0 and truncates oversized fields', async () => {
    const writer = new DrizzleLoginLogWriter()
    const { db, values } = createFakeDb()

    await runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
      await writer.append(tx, {
        userId: null,
        emailAttempted: 'a'.repeat(300),
        outcome: 'FAILURE',
        failureReason: 'R'.repeat(100),
        ipAddress: 'not-an-ip',
        userAgent: '   ',
        requestId: 'q'.repeat(80),
        occurredAt: BASE_ENTRY.occurredAt,
      })
    })

    expect(values).toHaveBeenCalledWith({
      userId: null,
      emailAttempted: 'a'.repeat(255),
      outcome: 'FAILURE',
      failureReason: 'R'.repeat(64),
      ipAddress: '0.0.0.0',
      userAgent: null,
      requestId: 'q'.repeat(64),
      occurredAt: BASE_ENTRY.occurredAt,
    })
  })

  it('preserves valid IPv6 addresses', async () => {
    const writer = new DrizzleLoginLogWriter()
    const { db, values } = createFakeDb()

    await runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
      await writer.append(tx, { ...BASE_ENTRY, ipAddress: '::1' })
    })

    expect(values).toHaveBeenCalledWith(expect.objectContaining({ ipAddress: '::1' }))
  })

  it('fails closed with ERR_INTERNAL when given an invalid transaction context', async () => {
    const writer = new DrizzleLoginLogWriter()
    const bogusTx = Object.freeze({}) as TransactionContext

    await expect(writer.append(bogusTx, BASE_ENTRY)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })

  it('translates database driver errors into DomainError via toPersistenceError', async () => {
    const writer = new DrizzleLoginLogWriter()
    const { db } = createFakeDb(async () => {
      throw Object.assign(new Error('lock timeout'), { code: '55P03' })
    })

    await expect(
      runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
        await writer.append(tx, BASE_ENTRY)
      }),
    ).rejects.toThrowError(DomainError)
  })
})
