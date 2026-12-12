import type {
  RecoveryPurposeValue,
  UserAuthStatusValue,
} from '@/modules/auth/domain/auth.constants.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

export const AUTH_REPOSITORY_TOKEN = Symbol('AUTH_REPOSITORY_TOKEN')

export interface AuthUserRecord {
  readonly userId: string
  readonly email: string
  readonly fullName: string
  readonly phoneNumber: string
  readonly passwordHash: string
  readonly role: RoleValue
  readonly authStatus: UserAuthStatusValue
  readonly mfaEnabled: boolean
  readonly kycVerified: boolean
  readonly kycIdEncrypted: string | null
  readonly failedLoginCount: number
  readonly firstFailedLoginAt: Date | null
  readonly lockedUntil: Date | null
  readonly recoveryCooldownUntil: Date | null
  readonly failedRecoveryCount: number
  readonly version: number
  readonly createdAt: Date
  readonly updatedAt: Date
}

export interface AuthSessionRecord {
  readonly sessionId: string
  readonly userId: string
  readonly jti: string
  readonly issuedAt: Date
  readonly lastActiveAt: Date
  readonly expiresAt: Date
  readonly revokedAt: Date | null
}

export interface AuthMfaFactorRecord {
  readonly mfaFactorId: string
  readonly userId: string
  readonly factorType: 'TOTP'
  readonly mfaSecretEncrypted: string
  readonly isActive: boolean
  readonly verifiedAt: Date | null
  readonly createdAt: Date
}

export interface AuthRecoveryTokenRecord {
  readonly recoveryTokenId: string
  readonly userId: string
  readonly resetTokenHash: string
  readonly purpose: RecoveryPurposeValue
  readonly failedAttempts: number
  readonly expiresAt: Date
  readonly usedAt: Date | null
  readonly createdAt: Date
}

export interface AuthBackupCodeRecord {
  readonly backupCodeId: string
  readonly userId: string
  readonly backupCodeHash: string
  readonly usedAt: Date | null
  readonly createdAt: Date
}

export interface UpdateUserAuthStateInput {
  readonly userId: string
  readonly expectedVersion: number
  readonly passwordHash?: string
  readonly authStatus?: UserAuthStatusValue
  readonly mfaEnabled?: boolean
  readonly kycVerified?: boolean
  readonly kycIdEncrypted?: string | null
  readonly failedLoginCount?: number
  readonly firstFailedLoginAt?: Date | null
  readonly lockedUntil?: Date | null
  readonly recoveryCooldownUntil?: Date | null
  readonly failedRecoveryCount?: number
  readonly updatedAt: Date
}

export interface CreateSessionInput {
  readonly userId: string
  readonly jti: string
  readonly issuedAt: Date
  readonly lastActiveAt: Date
  readonly expiresAt: Date
}

export interface CreateRecoveryTokenInput {
  readonly userId: string
  readonly resetTokenHash: string
  readonly purpose: RecoveryPurposeValue
  readonly expiresAt: Date
}

export interface AuthRepositoryPort {
  findUserByEmail(email: string): Promise<AuthUserRecord | null>
  findUserById(userId: string): Promise<AuthUserRecord | null>
  findUserByIdForUpdate(tx: TransactionContext, userId: string): Promise<AuthUserRecord | null>
  findUserByEmailForUpdate(tx: TransactionContext, email: string): Promise<AuthUserRecord | null>
  updateUserAuthState(tx: TransactionContext, input: UpdateUserAuthStateInput): Promise<void>

  createSession(tx: TransactionContext, input: CreateSessionInput): Promise<AuthSessionRecord>
  revokeSessionByJti(tx: TransactionContext, jti: string, revokedAt: Date): Promise<void>
  revokeAllSessionsForUser(
    tx: TransactionContext,
    userId: string,
    revokedAt: Date,
  ): Promise<readonly string[]>

  findActiveTotpFactor(userId: string, tx?: TransactionContext): Promise<AuthMfaFactorRecord | null>
  replaceActiveTotpFactor(
    tx: TransactionContext,
    userId: string,
    mfaSecretEncrypted: string,
    now: Date,
  ): Promise<AuthMfaFactorRecord>

  findRecentPasswordHashes(userId: string, limit: number): Promise<readonly string[]>
  insertPasswordHistory(tx: TransactionContext, userId: string, passwordHash: string): Promise<void>

  createRecoveryToken(
    tx: TransactionContext,
    input: CreateRecoveryTokenInput,
  ): Promise<AuthRecoveryTokenRecord>
  findRecoveryTokenByHash(
    resetTokenHash: string,
    purpose: RecoveryPurposeValue,
  ): Promise<AuthRecoveryTokenRecord | null>
  findRecoveryTokenByHashForUpdate(
    tx: TransactionContext,
    resetTokenHash: string,
    purpose: RecoveryPurposeValue,
  ): Promise<AuthRecoveryTokenRecord | null>
  incrementRecoveryTokenFailures(tx: TransactionContext, recoveryTokenId: string): Promise<number>
  markRecoveryTokenUsed(
    tx: TransactionContext,
    recoveryTokenId: string,
    usedAt: Date,
  ): Promise<boolean>

  findUnusedBackupCode(userId: string, backupCodeHash: string): Promise<AuthBackupCodeRecord | null>
  findUnusedBackupCodeForUpdate(
    tx: TransactionContext,
    userId: string,
    backupCodeHash: string,
  ): Promise<AuthBackupCodeRecord | null>
  markBackupCodeUsed(tx: TransactionContext, backupCodeId: string, usedAt: Date): Promise<boolean>
}
