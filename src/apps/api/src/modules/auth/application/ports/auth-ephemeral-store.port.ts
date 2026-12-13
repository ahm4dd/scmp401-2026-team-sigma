import type { StepUpActionValue } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

export const AUTH_EPHEMERAL_STORE_TOKEN = Symbol('AUTH_EPHEMERAL_STORE_TOKEN')

export interface ActiveSessionCacheRecord {
  readonly userId: string
  readonly role: RoleValue
  readonly jti: string
  readonly issuedAt: string
  readonly absoluteExpiresAt: string
}

export interface MfaChallengeRecord {
  readonly userId: string
  readonly expiresAt: string
}

export interface StepUpProofRecord {
  readonly userId: string
  readonly action: StepUpActionValue
  readonly payloadHash: string
  readonly expiresAt: string
}

export interface AuthEphemeralStorePort {
  setSession(record: ActiveSessionCacheRecord, ttlSeconds: number): Promise<void>
  getSession(jti: string): Promise<ActiveSessionCacheRecord | null>
  refreshSessionTtl(jti: string, ttlSeconds: number): Promise<boolean>
  revokeSession(userId: string, jti: string): Promise<void>
  revokeAllUserSessions(userId: string, extraJtis?: readonly string[]): Promise<number>

  setMfaChallenge(
    challengeHash: string,
    record: MfaChallengeRecord,
    ttlSeconds: number,
  ): Promise<void>
  getMfaChallenge(challengeHash: string): Promise<MfaChallengeRecord | null>
  consumeMfaChallenge(challengeHash: string): Promise<MfaChallengeRecord | null>
  deleteMfaChallenge(challengeHash: string): Promise<void>

  setStepUpProof(tokenHash: string, record: StepUpProofRecord, ttlSeconds: number): Promise<void>
  verifyAndConsumeStepUpProof(
    tokenHash: string,
    expected: {
      readonly userId: string
      readonly action: StepUpActionValue
      readonly payloadHash: string
    },
  ): Promise<boolean>

  claimTotpStep(userId: string, step: number, ttlSeconds: number): Promise<boolean>
}
