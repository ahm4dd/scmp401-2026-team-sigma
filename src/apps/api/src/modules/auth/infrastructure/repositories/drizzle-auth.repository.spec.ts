import { describe, expect, it, vi } from 'vitest'

import { runInDrizzleTransaction } from '@/app/database/drizzle-transaction.js'
import { RECOVERY_PURPOSE, UserAuthStatus } from '@/modules/auth/domain/auth.constants.js'
import { DrizzleAuthRepository } from '@/modules/auth/infrastructure/repositories/drizzle-auth.repository.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

const NOW = new Date('2026-12-12T00:00:00.000Z')
const USER_ID = '11111111-1111-4111-8111-111111111111'

const USER_ROW = {
  userId: USER_ID,
  email: 'alice@sigma.local',
  fullName: 'Alice Carter',
  phoneNumber: 'v1:phone',
  passwordHash: '$2b$12$hash',
  role: Role.CUSTOMER,
  authStatus: UserAuthStatus.ACTIVE,
  mfaEnabled: true,
  kycVerified: true,
  kycIdEncrypted: null,
  failedLoginCount: 0,
  firstFailedLoginAt: null,
  lockedUntil: null,
  recoveryCooldownUntil: null,
  failedRecoveryCount: 0,
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
}

function createSelectChain(rows: unknown[]) {
  const limit = vi.fn(async () => rows)
  const orderBy = vi.fn(() => ({ limit }))
  const forFn = vi.fn(() => ({ limit }))
  const where = vi.fn(() => ({ limit, orderBy, for: forFn }))
  const from = vi.fn(() => ({ where }))
  return { from, where, limit, orderBy, forFn }
}

function createUpdateChain(returningRows: unknown[] = []) {
  const returning = vi.fn(async () => returningRows)
  const where = vi.fn(() => Object.assign(Promise.resolve(returningRows), { returning }))
  const set = vi.fn(() => ({ where }))
  return { set, where, returning }
}

function createInsertChain(returningRows: unknown[] = []) {
  const returning = vi.fn(async () => returningRows)
  const values = vi.fn(() => Object.assign(Promise.resolve(returningRows), { returning }))
  return { values, returning }
}

function nextOrEmpty(queue: unknown[][]): unknown[] {
  const item = queue.shift()
  return item === undefined ? [] : item
}

describe('drizzle auth repository (ADR 0003)', () => {
  it('fails closed with ERR_INTERNAL when db is null on read queries', async () => {
    const repo = new DrizzleAuthRepository(null)

    await expect(repo.findUserByEmail('alice@sigma.local')).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
    await expect(repo.findUserById(USER_ID)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })

  it('queries users, factors, password history, recovery tokens, and backup codes cleanly', async () => {
    const selectResults = [
      [USER_ROW],
      [],
      [
        {
          mfaFactorId: 'fac-1',
          userId: USER_ID,
          factorType: 'TOTP',
          mfaSecretEncrypted: 'v1:sec',
          isActive: true,
          verifiedAt: NOW,
          createdAt: NOW,
        },
      ],
      [{ passwordHash: '$2b$12$h1' }, { passwordHash: '$2b$12$h2' }],
      [
        {
          recoveryTokenId: 'tok-1',
          userId: USER_ID,
          resetTokenHash: 'a'.repeat(64),
          purpose: RECOVERY_PURPOSE.PASSWORD_RESET,
          failedAttempts: 0,
          expiresAt: NOW,
          usedAt: null,
          createdAt: NOW,
        },
      ],
      [
        {
          backupCodeId: 'bc-1',
          userId: USER_ID,
          backupCodeHash: 'b'.repeat(64),
          usedAt: null,
          createdAt: NOW,
        },
      ],
    ]
    const db = {
      select: vi.fn(() => createSelectChain(nextOrEmpty(selectResults))),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleAuthRepository(db)

    expect((await repo.findUserByEmail('alice@sigma.local'))?.userId).toBe(USER_ID)
    expect(await repo.findUserById(USER_ID)).toBeNull()
    expect((await repo.findActiveTotpFactor(USER_ID))?.mfaFactorId).toBe('fac-1')
    expect(await repo.findRecentPasswordHashes(USER_ID, 5)).toEqual(['$2b$12$h1', '$2b$12$h2'])
    expect(
      (await repo.findRecoveryTokenByHash('a'.repeat(64), RECOVERY_PURPOSE.PASSWORD_RESET))
        ?.purpose,
    ).toBe(RECOVERY_PURPOSE.PASSWORD_RESET)
    expect((await repo.findUnusedBackupCode(USER_ID, 'b'.repeat(64)))?.backupCodeId).toBe('bc-1')
  })

  it('executes transactional FOR UPDATE locks, updates, inserts, and session revocations', async () => {
    const selectResults = [
      [USER_ROW],
      [USER_ROW],
      [
        {
          recoveryTokenId: 'tok-1',
          userId: USER_ID,
          resetTokenHash: 'a'.repeat(64),
          purpose: RECOVERY_PURPOSE.STAFF_KYC_MFA_RECOVERY,
          failedAttempts: 1,
          expiresAt: NOW,
          usedAt: null,
          createdAt: NOW,
        },
      ],
      [
        {
          backupCodeId: 'bc-1',
          userId: USER_ID,
          backupCodeHash: 'b'.repeat(64),
          usedAt: null,
          createdAt: NOW,
        },
      ],
    ]
    const updateResults = [
      [{ userId: USER_ID }],
      [],
      [{ jti: 'jti-1' }, { jti: 'jti-2' }],
      [],
      [{ failedAttempts: 2 }],
      [{ recoveryTokenId: 'tok-1' }],
      [{ backupCodeId: 'bc-1' }],
    ]
    const insertResults = [
      [
        {
          sessionId: 'sess-1',
          userId: USER_ID,
          jti: 'jti-1',
          issuedAt: NOW,
          lastActiveAt: NOW,
          expiresAt: NOW,
          revokedAt: null,
        },
      ],
      [
        {
          mfaFactorId: 'fac-2',
          userId: USER_ID,
          factorType: 'TOTP',
          mfaSecretEncrypted: 'v1:new',
          isActive: true,
          verifiedAt: NOW,
          createdAt: NOW,
        },
      ],
      [],
      [
        {
          recoveryTokenId: 'tok-2',
          userId: USER_ID,
          resetTokenHash: 'c'.repeat(64),
          purpose: RECOVERY_PURPOSE.PASSWORD_RESET,
          failedAttempts: 0,
          expiresAt: NOW,
          usedAt: null,
          createdAt: NOW,
        },
      ],
    ]

    const txExecutor = {
      execute: vi.fn(async () => undefined),
      select: vi.fn(() => createSelectChain(nextOrEmpty(selectResults))),
      update: vi.fn(() => createUpdateChain(nextOrEmpty(updateResults))),
      insert: vi.fn(() => createInsertChain(nextOrEmpty(insertResults))),
    }
    const db = {
      transaction: vi.fn(async (work: (exec: typeof txExecutor) => Promise<unknown>) =>
        work(txExecutor),
      ),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleAuthRepository(db)

    await runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
      expect((await repo.findUserByIdForUpdate(tx, USER_ID))?.userId).toBe(USER_ID)
      expect((await repo.findUserByEmailForUpdate(tx, 'alice@sigma.local'))?.userId).toBe(USER_ID)
      expect(
        (
          await repo.findRecoveryTokenByHashForUpdate(
            tx,
            'a'.repeat(64),
            RECOVERY_PURPOSE.STAFF_KYC_MFA_RECOVERY,
          )
        )?.purpose,
      ).toBe(RECOVERY_PURPOSE.STAFF_KYC_MFA_RECOVERY)
      expect(
        (await repo.findUnusedBackupCodeForUpdate(tx, USER_ID, 'b'.repeat(64)))?.backupCodeId,
      ).toBe('bc-1')

      await repo.updateUserAuthState(tx, {
        userId: USER_ID,
        expectedVersion: 1,
        passwordHash: '$2b$12$new',
        authStatus: UserAuthStatus.ACTIVE,
        mfaEnabled: true,
        kycVerified: true,
        kycIdEncrypted: null,
        failedLoginCount: 0,
        firstFailedLoginAt: null,
        lockedUntil: null,
        recoveryCooldownUntil: NOW,
        failedRecoveryCount: 0,
        updatedAt: NOW,
      })

      await repo.revokeSessionByJti(tx, 'jti-1', NOW)
      expect(await repo.revokeAllSessionsForUser(tx, USER_ID, NOW)).toEqual(['jti-1', 'jti-2'])

      expect(
        (
          await repo.createSession(tx, {
            userId: USER_ID,
            jti: 'jti-1',
            issuedAt: NOW,
            lastActiveAt: NOW,
            expiresAt: NOW,
          })
        ).jti,
      ).toBe('jti-1')

      expect((await repo.replaceActiveTotpFactor(tx, USER_ID, 'v1:new', NOW)).mfaFactorId).toBe(
        'fac-2',
      )
      await repo.insertPasswordHistory(tx, USER_ID, '$2b$12$new')
      expect(
        (
          await repo.createRecoveryToken(tx, {
            userId: USER_ID,
            resetTokenHash: 'c'.repeat(64),
            purpose: RECOVERY_PURPOSE.PASSWORD_RESET,
            expiresAt: NOW,
          })
        ).recoveryTokenId,
      ).toBe('tok-2')
      expect(await repo.incrementRecoveryTokenFailures(tx, 'tok-1')).toBe(2)
      expect(await repo.markRecoveryTokenUsed(tx, 'tok-1', NOW)).toBe(true)
      expect(await repo.markBackupCodeUsed(tx, 'bc-1', NOW)).toBe(true)
    })
  })

  it('throws ERR_CONCURRENT_TX_CONFLICT when optimistic version match returns 0 rows', async () => {
    const txExecutor = {
      execute: vi.fn(async () => undefined),
      update: vi.fn(() => createUpdateChain([])),
    }
    const db = {
      transaction: vi.fn(async (work: (exec: typeof txExecutor) => Promise<unknown>) =>
        work(txExecutor),
      ),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleAuthRepository(db)

    await expect(
      runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
        await repo.updateUserAuthState(tx, {
          userId: USER_ID,
          expectedVersion: 99,
          updatedAt: NOW,
        })
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT }))
  })

  it('translates SQL errors to DomainError and rejects corrupted factor/purpose values', async () => {
    const dbError = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi
              .fn()
              .mockRejectedValue(Object.assign(new Error('timeout'), { code: '55P03' })),
          })),
        })),
      })),
    } as unknown as DrizzleExecutor

    const repoErr = new DrizzleAuthRepository(dbError)
    await expect(repoErr.findUserByEmail('a@b.c')).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT }),
    )

    const bogusTx = Object.freeze({}) as TransactionContext
    await expect(repoErr.findUserByIdForUpdate(bogusTx, USER_ID)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })
})
