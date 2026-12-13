import { describe, expect, it } from 'vitest'

import {
  authSessionResponseSchema,
  loginRequestSchema,
  loginResponseSchema,
  mfaRecoveryRequestSchema,
  mfaRecoveryResponseSchema,
  passwordRecoveryConfirmRequestSchema,
  passwordRecoveryRequestSchema,
  staffKycReferenceRequestSchema,
  staffKycReferenceResponseSchema,
  stepUpMfaRequestSchema,
  unlockAccountRequestSchema,
  verifyMfaRequestSchema,
} from './index.js'

const VALID_USER_ID = '11111111-1111-4111-8111-111111111111'
const VALID_ACCOUNT_A = '550e8400-e29b-41d4-a716-446655440000'
const VALID_ACCOUNT_B = '660e8400-e29b-41d4-a716-446655440001'
const VALID_RESET_TOKEN = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'

describe('auth contract schemas', () => {
  describe('loginRequestSchema', () => {
    it('accepts valid login with and without inline totpCode', () => {
      expect(
        loginRequestSchema.safeParse({
          email: 'alice@sigma.local',
          password: 'CorrectHorseBatteryStaple!9',
        }).success,
      ).toBe(true)

      expect(
        loginRequestSchema.safeParse({
          email: 'alice@sigma.local',
          password: 'CorrectHorseBatteryStaple!9',
          totpCode: '482910',
        }).success,
      ).toBe(true)
    })

    it('rejects unknown keys and malformed TOTP codes', () => {
      expect(
        loginRequestSchema.safeParse({
          email: 'alice@sigma.local',
          password: 'secret',
          extraField: true,
        }).success,
      ).toBe(false)

      expect(
        loginRequestSchema.safeParse({
          email: 'alice@sigma.local',
          password: 'secret',
          totpCode: '12345',
        }).success,
      ).toBe(false)
    })

    it('enforces the 72-byte UTF-8 BCrypt password cap including multi-byte characters', () => {
      // 72 ASCII bytes passes; 73 ASCII bytes fails
      expect(
        loginRequestSchema.safeParse({
          email: 'alice@sigma.local',
          password: 'a'.repeat(72),
        }).success,
      ).toBe(true)

      expect(
        loginRequestSchema.safeParse({
          email: 'alice@sigma.local',
          password: 'a'.repeat(73),
        }).success,
      ).toBe(false)

      // 36 x 2-byte UTF-8 chars ('é') = 72 bytes passes; 37 chars = 74 bytes fails
      expect(
        loginRequestSchema.safeParse({
          email: 'alice@sigma.local',
          password: 'é'.repeat(36),
        }).success,
      ).toBe(true)

      expect(
        loginRequestSchema.safeParse({
          email: 'alice@sigma.local',
          password: 'é'.repeat(37),
        }).success,
      ).toBe(false)

      // 18 x 4-byte emoji = 72 bytes (36 UTF-16 code units) passes; +1 ASCII byte = 73 bytes fails
      expect(
        loginRequestSchema.safeParse({
          email: 'alice@sigma.local',
          password: '🔐'.repeat(18),
        }).success,
      ).toBe(true)

      expect(
        loginRequestSchema.safeParse({
          email: 'alice@sigma.local',
          password: `${'🔐'.repeat(18)}a`,
        }).success,
      ).toBe(false)
    })
  })

  describe('loginResponseSchema and secret stripping', () => {
    it('validates MFA challenge branch and authenticated session branch', () => {
      expect(
        loginResponseSchema.safeParse({
          mfaRequired: true,
          challengeToken: 'mfa_chg_01JFD0K4X7Z9Q2M8N5P3R6T1V0',
          challengeExpiresAt: '2026-12-10T18:35:00.000Z',
        }).success,
      ).toBe(true)

      const parsed = authSessionResponseSchema.parse({
        mfaRequired: false,
        user: {
          userId: VALID_USER_ID,
          email: 'alice@sigma.local',
          fullName: 'Alice Carter',
          phoneNumber: '+1-555-0199',
          role: 'CUSTOMER',
          authStatus: 'ACTIVE',
          mfaEnabled: true,
          kycVerified: true,
          lockedUntil: null,
          recoveryCooldownUntil: null,
          createdAt: '2026-12-01T10:00:00.000Z',
          updatedAt: '2026-12-10T18:00:00.000Z',
          passwordHash: '$2b$12$must-be-stripped',
        },
        sessionIdleExpiresAt: '2026-12-10T18:45:00.000Z',
        sessionAbsoluteExpiresAt: '2026-12-11T02:30:00.000Z',
      })

      expect('passwordHash' in parsed.user).toBe(false)
    })
  })

  describe('verifyMfaRequestSchema and stepUpMfaRequestSchema', () => {
    it('validates MFA verify and all three step-up MFA action variants (TRANSFER, ACCOUNT_FREEZE, ACCOUNT_UNLOCK)', () => {
      expect(
        verifyMfaRequestSchema.safeParse({
          challengeToken: 'mfa_chg_01JFD0K4X7Z9Q2M8N5P3R6T1V0',
          totpCode: '482910',
        }).success,
      ).toBe(true)

      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'TRANSFER',
          fromAccountId: VALID_ACCOUNT_A,
          toAccountId: VALID_ACCOUNT_B,
          amount: '2500.01',
        }).success,
      ).toBe(true)

      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'TRANSFER',
          fromAccountId: VALID_ACCOUNT_A,
          toAccountNumber: 'SIGMA-000002',
          amount: '2500.01',
        }).success,
      ).toBe(true)

      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'TRANSFER',
          fromAccountId: VALID_ACCOUNT_A,
          amount: '2500.01',
        }).success,
      ).toBe(false)

      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'TRANSFER',
          fromAccountId: VALID_ACCOUNT_A,
          toAccountId: VALID_ACCOUNT_B,
          toAccountNumber: 'SIGMA-000002',
          amount: '2500.01',
        }).success,
      ).toBe(false)

      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'ACCOUNT_FREEZE',
          accountId: VALID_ACCOUNT_A,
          reasonCode: 'FRAUD_SUSPECTED',
        }).success,
      ).toBe(true)

      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'ACCOUNT_UNLOCK',
          userId: VALID_USER_ID,
          reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
        }).success,
      ).toBe(true)
    })

    it('rejects numeric amount, invalid actions, missing branch fields, and unknown keys on step-up requests', () => {
      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'TRANSFER',
          fromAccountId: VALID_ACCOUNT_A,
          toAccountId: VALID_ACCOUNT_B,
          amount: 3000,
        }).success,
      ).toBe(false)

      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'ACCOUNT_UNFREEZE',
          accountId: VALID_ACCOUNT_A,
          reasonCode: 'COMPLIANCE_CLEARED',
        }).success,
      ).toBe(false)

      // Missing branch-specific fields
      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'ACCOUNT_FREEZE',
          accountId: VALID_ACCOUNT_A,
        }).success,
      ).toBe(false)

      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'ACCOUNT_UNLOCK',
          reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
        }).success,
      ).toBe(false)

      // Extra/unknown keys rejected on strict branch objects
      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'TRANSFER',
          fromAccountId: VALID_ACCOUNT_A,
          toAccountId: VALID_ACCOUNT_B,
          amount: '3000.00',
          reasonCode: 'EXTRA_NOT_ALLOWED',
        }).success,
      ).toBe(false)

      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'ACCOUNT_FREEZE',
          accountId: VALID_ACCOUNT_A,
          reasonCode: 'FRAUD_SUSPECTED',
          extra: true,
        }).success,
      ).toBe(false)

      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'ACCOUNT_UNLOCK',
          userId: VALID_USER_ID,
          reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
          accountId: VALID_ACCOUNT_A,
        }).success,
      ).toBe(false)

      // #125: proof for issuing a staff KYC MFA recovery reference
      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'MFA_RECOVERY_REFERENCE',
          userId: VALID_USER_ID,
          reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
        }).success,
      ).toBe(true)
      expect(
        stepUpMfaRequestSchema.safeParse({
          totpCode: '482910',
          action: 'MFA_RECOVERY_REFERENCE',
          userId: VALID_USER_ID,
        }).success,
      ).toBe(false)

      expect(
        verifyMfaRequestSchema.safeParse({
          challengeToken: 'mfa_chg_01',
          totpCode: '482910',
          unexpected: 'nope',
        }).success,
      ).toBe(false)
    })
  })

  describe('recovery and unlock schemas', () => {
    it('enforces XOR between totpCode and backupCode on password recovery confirm', () => {
      expect(passwordRecoveryRequestSchema.safeParse({ email: 'alice@sigma.local' }).success).toBe(
        true,
      )

      expect(
        passwordRecoveryConfirmRequestSchema.safeParse({
          resetToken: VALID_RESET_TOKEN,
          newPassword: 'NewSecureBankingPass!2026',
          totpCode: '482910',
        }).success,
      ).toBe(true)

      expect(
        passwordRecoveryConfirmRequestSchema.safeParse({
          resetToken: VALID_RESET_TOKEN,
          newPassword: 'NewSecureBankingPass!2026',
        }).success,
      ).toBe(false)

      expect(
        passwordRecoveryConfirmRequestSchema.safeParse({
          resetToken: VALID_RESET_TOKEN,
          newPassword: 'NewSecureBankingPass!2026',
          totpCode: '482910',
          backupCode: 'A7K9M2P4Q8',
        }).success,
      ).toBe(false)
    })

    it('enforces the 72-byte UTF-8 BCrypt cap on password recovery newPassword', () => {
      expect(
        passwordRecoveryConfirmRequestSchema.safeParse({
          resetToken: VALID_RESET_TOKEN,
          newPassword: 'P'.repeat(72),
          totpCode: '482910',
        }).success,
      ).toBe(true)

      expect(
        passwordRecoveryConfirmRequestSchema.safeParse({
          resetToken: VALID_RESET_TOKEN,
          newPassword: 'P'.repeat(73),
          totpCode: '482910',
        }).success,
      ).toBe(false)

      // 18 x 4-byte UTF-8 emoji = 72 bytes passes; 19 emoji = 76 bytes (38 UTF-16 code units) fails
      expect(
        passwordRecoveryConfirmRequestSchema.safeParse({
          resetToken: VALID_RESET_TOKEN,
          newPassword: '🔐'.repeat(18),
          totpCode: '482910',
        }).success,
      ).toBe(true)

      expect(
        passwordRecoveryConfirmRequestSchema.safeParse({
          resetToken: VALID_RESET_TOKEN,
          newPassword: '🔐'.repeat(19),
          totpCode: '482910',
        }).success,
      ).toBe(false)
    })

    it('validates MFA recovery methods and cooldown response', () => {
      expect(
        mfaRecoveryRequestSchema.safeParse({
          email: 'alice@sigma.local',
          recoveryMethod: 'BACKUP_CODE',
          backupCode: 'A7K9M2P4Q8',
        }).success,
      ).toBe(true)

      expect(
        mfaRecoveryRequestSchema.safeParse({
          email: 'alice@sigma.local',
          recoveryMethod: 'STAFF_KYC_VERIFICATION',
          staffVerificationReference: 'KYC-CLR-2026-00419',
        }).success,
      ).toBe(true)

      expect(
        mfaRecoveryRequestSchema.safeParse({
          email: 'alice@sigma.local',
          recoveryMethod: 'BACKUP_CODE',
          staffVerificationReference: 'KYC-CLR-2026-00419',
        }).success,
      ).toBe(false)

      expect(
        mfaRecoveryResponseSchema.safeParse({
          status: 'MFA_RECOVERY_COMPLETED',
          sessionsRevoked: true,
          recoveryCooldownUntil: '2026-12-11T18:32:00.000Z',
          dailyOutboundCap: '200.0000',
          currency: 'USD',
          completedAt: '2026-12-10T18:32:00.000Z',
          totpProvisioningUri:
            'otpauth://totp/Team%20SIGMA:alice%40sigma.local?secret=JBSWY3DPEHPK3PXP&issuer=Team%20SIGMA',
        }).success,
      ).toBe(true)

      // ADR 0014: the provisioning URI is required and must be an otpauth TOTP URI.
      const base = {
        status: 'MFA_RECOVERY_COMPLETED',
        sessionsRevoked: true,
        recoveryCooldownUntil: '2026-12-11T18:32:00.000Z',
        dailyOutboundCap: '200.0000',
        currency: 'USD',
        completedAt: '2026-12-10T18:32:00.000Z',
      }
      expect(mfaRecoveryResponseSchema.safeParse(base).success).toBe(false)
      expect(
        mfaRecoveryResponseSchema.safeParse({ ...base, totpProvisioningUri: 'https://x.test' })
          .success,
      ).toBe(false)
    })

    it('validates staff unlock request and rejects unknown keys', () => {
      expect(
        unlockAccountRequestSchema.safeParse({
          userId: VALID_USER_ID,
          reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
        }).success,
      ).toBe(true)

      expect(
        unlockAccountRequestSchema.safeParse({
          userId: VALID_USER_ID,
          reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
          extra: 1,
        }).success,
      ).toBe(false)
    })

    it('validates the staff KYC reference request and response (#125)', () => {
      expect(
        staffKycReferenceRequestSchema.safeParse({
          userId: VALID_USER_ID,
          reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
          complianceNote: 'Passport checked at desk 4',
        }).success,
      ).toBe(true)
      expect(staffKycReferenceRequestSchema.safeParse({ userId: VALID_USER_ID }).success).toBe(
        false,
      )
      expect(
        staffKycReferenceRequestSchema.safeParse({
          userId: VALID_USER_ID,
          reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
          staffVerificationReference: 'KYC-CLR-CHOSEN-BY-CLIENT',
        }).success,
      ).toBe(false)

      const issued = {
        userId: VALID_USER_ID,
        staffVerificationReference: 'KYC-CLR-0123456789ABCDEF0123456789ABCDEF',
        issuedBy: '33333333-3333-4333-8333-333333333333',
        reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
        expiresAt: '2026-12-10T18:47:00.000Z',
      }
      expect(staffKycReferenceResponseSchema.safeParse(issued).success).toBe(true)
      // The issued reference must satisfy the recover/mfa input it is meant for.
      expect(
        mfaRecoveryRequestSchema.safeParse({
          email: 'alice@sigma.local',
          recoveryMethod: 'STAFF_KYC_VERIFICATION',
          staffVerificationReference: issued.staffVerificationReference,
        }).success,
      ).toBe(true)
      expect(
        staffKycReferenceResponseSchema.safeParse({
          ...issued,
          staffVerificationReference: 'not-a-reference',
        }).success,
      ).toBe(false)
    })
  })
})
