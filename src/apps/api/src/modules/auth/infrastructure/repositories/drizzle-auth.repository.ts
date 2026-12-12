import { Inject, Injectable } from '@nestjs/common'
import {
  mfaBackupCodes,
  mfaFactors,
  passwordHistory,
  recoveryTokens,
  sessions,
  users,
} from '@workspace/database/auth'
import { and, desc, eq, isNull, sql } from 'drizzle-orm'

import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { drizzleExecutorOf, toPersistenceError } from '@/app/database/drizzle-transaction.js'
import { RECOVERY_PURPOSE } from '@/modules/auth/domain/auth.constants.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'
import type {
  AuthBackupCodeRecord,
  AuthMfaFactorRecord,
  AuthRecoveryTokenRecord,
  AuthRepositoryPort,
  AuthSessionRecord,
  AuthUserRecord,
  CreateRecoveryTokenInput,
  CreateSessionInput,
  UpdateUserAuthStateInput,
} from '@/modules/auth/application/ports/auth-repository.port.js'
import type { RecoveryPurposeValue } from '@/modules/auth/domain/auth.constants.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type {
  MfaBackupCodeRow,
  MfaFactorRow,
  RecoveryTokenRow,
  SessionRow,
  UserRow,
} from '@workspace/database/auth'

function toUserRecord(row: UserRow): AuthUserRecord {
  return {
    userId: row.userId,
    email: row.email,
    fullName: row.fullName,
    phoneNumber: row.phoneNumber,
    passwordHash: row.passwordHash,
    role: row.role,
    authStatus: row.authStatus,
    mfaEnabled: row.mfaEnabled,
    kycVerified: row.kycVerified,
    kycIdEncrypted: row.kycIdEncrypted,
    failedLoginCount: row.failedLoginCount,
    firstFailedLoginAt: row.firstFailedLoginAt,
    lockedUntil: row.lockedUntil,
    recoveryCooldownUntil: row.recoveryCooldownUntil,
    failedRecoveryCount: row.failedRecoveryCount,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function toSessionRecord(row: SessionRow): AuthSessionRecord {
  return {
    sessionId: row.sessionId,
    userId: row.userId,
    jti: row.jti,
    issuedAt: row.issuedAt,
    lastActiveAt: row.lastActiveAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
  }
}

function toMfaFactorRecord(row: MfaFactorRow): AuthMfaFactorRecord {
  if (row.factorType !== 'TOTP') {
    throw new TypeError('Unsupported MFA factor type stored in database.')
  }
  return {
    mfaFactorId: row.mfaFactorId,
    userId: row.userId,
    factorType: 'TOTP',
    mfaSecretEncrypted: row.mfaSecretEncrypted,
    isActive: row.isActive,
    verifiedAt: row.verifiedAt,
    createdAt: row.createdAt,
  }
}

function toRecoveryPurpose(raw: string): RecoveryPurposeValue {
  if (raw === RECOVERY_PURPOSE.PASSWORD_RESET) {
    return RECOVERY_PURPOSE.PASSWORD_RESET
  }
  if (raw === RECOVERY_PURPOSE.STAFF_KYC_MFA_RECOVERY) {
    return RECOVERY_PURPOSE.STAFF_KYC_MFA_RECOVERY
  }
  throw new TypeError('Unsupported recovery token purpose stored in database.')
}

function toRecoveryTokenRecord(row: RecoveryTokenRow): AuthRecoveryTokenRecord {
  return {
    recoveryTokenId: row.recoveryTokenId,
    userId: row.userId,
    resetTokenHash: row.resetTokenHash,
    purpose: toRecoveryPurpose(row.purpose),
    failedAttempts: row.failedAttempts,
    expiresAt: row.expiresAt,
    usedAt: row.usedAt,
    createdAt: row.createdAt,
  }
}

function toBackupCodeRecord(row: MfaBackupCodeRow): AuthBackupCodeRecord {
  return {
    backupCodeId: row.backupCodeId,
    userId: row.userId,
    backupCodeHash: row.backupCodeHash,
    usedAt: row.usedAt,
    createdAt: row.createdAt,
  }
}

/**
 * Drizzle repository over `auth_schema` (ADR 0003: only `modules/auth/infrastructure/`
 * may import `@workspace/database/auth`, and updates touch only `sigma_app` granted columns).
 */
@Injectable()
export class DrizzleAuthRepository implements AuthRepositoryPort {
  constructor(
    @Inject(DB_TOKEN)
    private readonly db: DrizzleExecutor | null,
  ) {}

  #requireDb(): DrizzleExecutor {
    if (!this.db) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    return this.db
  }

  async findUserByEmail(email: string): Promise<AuthUserRecord | null> {
    const db = this.#requireDb()
    try {
      const [row] = await db.select().from(users).where(eq(users.email, email)).limit(1)
      return row ? toUserRecord(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findUserById(userId: string): Promise<AuthUserRecord | null> {
    const db = this.#requireDb()
    try {
      const [row] = await db.select().from(users).where(eq(users.userId, userId)).limit(1)
      return row ? toUserRecord(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findUserByIdForUpdate(
    tx: TransactionContext,
    userId: string,
  ): Promise<AuthUserRecord | null> {
    const executor = drizzleExecutorOf(tx)
    try {
      const [row] = await executor
        .select()
        .from(users)
        .where(eq(users.userId, userId))
        .for('update')
        .limit(1)
      return row ? toUserRecord(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findUserByEmailForUpdate(
    tx: TransactionContext,
    email: string,
  ): Promise<AuthUserRecord | null> {
    const executor = drizzleExecutorOf(tx)
    try {
      const [row] = await executor
        .select()
        .from(users)
        .where(eq(users.email, email))
        .for('update')
        .limit(1)
      return row ? toUserRecord(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async updateUserAuthState(
    tx: TransactionContext,
    input: UpdateUserAuthStateInput,
  ): Promise<void> {
    const executor = drizzleExecutorOf(tx)
    const updates: Partial<typeof users.$inferInsert> = {
      updatedAt: input.updatedAt,
    }
    if (input.passwordHash !== undefined) updates.passwordHash = input.passwordHash
    if (input.authStatus !== undefined) updates.authStatus = input.authStatus
    if (input.mfaEnabled !== undefined) updates.mfaEnabled = input.mfaEnabled
    if (input.kycVerified !== undefined) updates.kycVerified = input.kycVerified
    if (input.kycIdEncrypted !== undefined) updates.kycIdEncrypted = input.kycIdEncrypted
    if (input.failedLoginCount !== undefined) updates.failedLoginCount = input.failedLoginCount
    if (input.firstFailedLoginAt !== undefined) {
      updates.firstFailedLoginAt = input.firstFailedLoginAt
    }
    if (input.lockedUntil !== undefined) updates.lockedUntil = input.lockedUntil
    if (input.recoveryCooldownUntil !== undefined) {
      updates.recoveryCooldownUntil = input.recoveryCooldownUntil
    }
    if (input.failedRecoveryCount !== undefined) {
      updates.failedRecoveryCount = input.failedRecoveryCount
    }

    try {
      const updated = await executor
        .update(users)
        .set({
          ...updates,
          version: sql`${users.version} + 1`,
        })
        .where(and(eq(users.userId, input.userId), eq(users.version, input.expectedVersion)))
        .returning({ userId: users.userId })

      if (updated.length === 0) {
        throw new DomainError(ErrorCode.ERR_CONCURRENT_TX_CONFLICT)
      }
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async createSession(
    tx: TransactionContext,
    input: CreateSessionInput,
  ): Promise<AuthSessionRecord> {
    const executor = drizzleExecutorOf(tx)
    try {
      const [row] = await executor
        .insert(sessions)
        .values({
          userId: input.userId,
          jti: input.jti,
          issuedAt: input.issuedAt,
          lastActiveAt: input.lastActiveAt,
          expiresAt: input.expiresAt,
        })
        .returning()

      if (!row) {
        throw new DomainError(ErrorCode.ERR_TX_ROLLBACK)
      }
      return toSessionRecord(row)
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async revokeSessionByJti(tx: TransactionContext, jti: string, revokedAt: Date): Promise<void> {
    const executor = drizzleExecutorOf(tx)
    try {
      await executor
        .update(sessions)
        .set({ revokedAt })
        .where(and(eq(sessions.jti, jti), isNull(sessions.revokedAt)))
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async revokeAllSessionsForUser(
    tx: TransactionContext,
    userId: string,
    revokedAt: Date,
  ): Promise<readonly string[]> {
    const executor = drizzleExecutorOf(tx)
    try {
      const rows = await executor
        .update(sessions)
        .set({ revokedAt })
        .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
        .returning({ jti: sessions.jti })
      return rows.map((row) => row.jti)
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findActiveTotpFactor(
    userId: string,
    tx?: TransactionContext,
  ): Promise<AuthMfaFactorRecord | null> {
    const executor = tx === undefined ? this.#requireDb() : drizzleExecutorOf(tx)
    try {
      const [row] = await executor
        .select()
        .from(mfaFactors)
        .where(
          and(
            eq(mfaFactors.userId, userId),
            eq(mfaFactors.factorType, 'TOTP'),
            eq(mfaFactors.isActive, true),
          ),
        )
        .limit(1)
      return row ? toMfaFactorRecord(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async replaceActiveTotpFactor(
    tx: TransactionContext,
    userId: string,
    mfaSecretEncrypted: string,
    now: Date,
  ): Promise<AuthMfaFactorRecord> {
    const executor = drizzleExecutorOf(tx)
    try {
      await executor
        .update(mfaFactors)
        .set({ isActive: false })
        .where(and(eq(mfaFactors.userId, userId), eq(mfaFactors.isActive, true)))

      const [row] = await executor
        .insert(mfaFactors)
        .values({
          userId,
          factorType: 'TOTP',
          mfaSecretEncrypted,
          isActive: true,
          verifiedAt: now,
        })
        .returning()

      if (!row) {
        throw new DomainError(ErrorCode.ERR_TX_ROLLBACK)
      }
      return toMfaFactorRecord(row)
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findRecentPasswordHashes(userId: string, limit: number): Promise<readonly string[]> {
    const db = this.#requireDb()
    try {
      const rows = await db
        .select({ passwordHash: passwordHistory.passwordHash })
        .from(passwordHistory)
        .where(eq(passwordHistory.userId, userId))
        .orderBy(desc(passwordHistory.createdAt))
        .limit(limit)
      return rows.map((row) => row.passwordHash)
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async insertPasswordHistory(
    tx: TransactionContext,
    userId: string,
    passwordHash: string,
  ): Promise<void> {
    const executor = drizzleExecutorOf(tx)
    try {
      await executor.insert(passwordHistory).values({
        userId,
        passwordHash,
      })
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async createRecoveryToken(
    tx: TransactionContext,
    input: CreateRecoveryTokenInput,
  ): Promise<AuthRecoveryTokenRecord> {
    const executor = drizzleExecutorOf(tx)
    try {
      const [row] = await executor
        .insert(recoveryTokens)
        .values({
          userId: input.userId,
          resetTokenHash: input.resetTokenHash,
          purpose: input.purpose,
          expiresAt: input.expiresAt,
        })
        .returning()

      if (!row) {
        throw new DomainError(ErrorCode.ERR_TX_ROLLBACK)
      }
      return toRecoveryTokenRecord(row)
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findRecoveryTokenByHash(
    resetTokenHash: string,
    purpose: RecoveryPurposeValue,
  ): Promise<AuthRecoveryTokenRecord | null> {
    const db = this.#requireDb()
    try {
      const [row] = await db
        .select()
        .from(recoveryTokens)
        .where(
          and(
            eq(recoveryTokens.resetTokenHash, resetTokenHash),
            eq(recoveryTokens.purpose, purpose),
          ),
        )
        .limit(1)
      return row ? toRecoveryTokenRecord(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findRecoveryTokenByHashForUpdate(
    tx: TransactionContext,
    resetTokenHash: string,
    purpose: RecoveryPurposeValue,
  ): Promise<AuthRecoveryTokenRecord | null> {
    const executor = drizzleExecutorOf(tx)
    try {
      const [row] = await executor
        .select()
        .from(recoveryTokens)
        .where(
          and(
            eq(recoveryTokens.resetTokenHash, resetTokenHash),
            eq(recoveryTokens.purpose, purpose),
          ),
        )
        .for('update')
        .limit(1)
      return row ? toRecoveryTokenRecord(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async incrementRecoveryTokenFailures(
    tx: TransactionContext,
    recoveryTokenId: string,
  ): Promise<number> {
    const executor = drizzleExecutorOf(tx)
    try {
      const [row] = await executor
        .update(recoveryTokens)
        .set({
          failedAttempts: sql`${recoveryTokens.failedAttempts} + 1`,
        })
        .where(eq(recoveryTokens.recoveryTokenId, recoveryTokenId))
        .returning({ failedAttempts: recoveryTokens.failedAttempts })

      return row?.failedAttempts ?? 0
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async markRecoveryTokenUsed(
    tx: TransactionContext,
    recoveryTokenId: string,
    usedAt: Date,
  ): Promise<boolean> {
    const executor = drizzleExecutorOf(tx)
    try {
      const rows = await executor
        .update(recoveryTokens)
        .set({ usedAt })
        .where(
          and(eq(recoveryTokens.recoveryTokenId, recoveryTokenId), isNull(recoveryTokens.usedAt)),
        )
        .returning({ recoveryTokenId: recoveryTokens.recoveryTokenId })
      return rows.length > 0
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findUnusedBackupCode(
    userId: string,
    backupCodeHash: string,
  ): Promise<AuthBackupCodeRecord | null> {
    const db = this.#requireDb()
    try {
      const [row] = await db
        .select()
        .from(mfaBackupCodes)
        .where(
          and(
            eq(mfaBackupCodes.userId, userId),
            eq(mfaBackupCodes.backupCodeHash, backupCodeHash),
            isNull(mfaBackupCodes.usedAt),
          ),
        )
        .limit(1)
      return row ? toBackupCodeRecord(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async findUnusedBackupCodeForUpdate(
    tx: TransactionContext,
    userId: string,
    backupCodeHash: string,
  ): Promise<AuthBackupCodeRecord | null> {
    const executor = drizzleExecutorOf(tx)
    try {
      const [row] = await executor
        .select()
        .from(mfaBackupCodes)
        .where(
          and(
            eq(mfaBackupCodes.userId, userId),
            eq(mfaBackupCodes.backupCodeHash, backupCodeHash),
            isNull(mfaBackupCodes.usedAt),
          ),
        )
        .for('update')
        .limit(1)
      return row ? toBackupCodeRecord(row) : null
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async markBackupCodeUsed(
    tx: TransactionContext,
    backupCodeId: string,
    usedAt: Date,
  ): Promise<boolean> {
    const executor = drizzleExecutorOf(tx)
    try {
      const rows = await executor
        .update(mfaBackupCodes)
        .set({ usedAt })
        .where(and(eq(mfaBackupCodes.backupCodeId, backupCodeId), isNull(mfaBackupCodes.usedAt)))
        .returning({ backupCodeId: mfaBackupCodes.backupCodeId })
      return rows.length > 0
    } catch (error) {
      throw toPersistenceError(error)
    }
  }
}
