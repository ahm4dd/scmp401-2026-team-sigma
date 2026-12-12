import { z } from 'zod'

import { roleSchema, userAuthStatusSchema } from '@/common/enums.schema.js'
import {
  accountNumberSchema,
  currencySchema,
  moneyAmountInputSchema,
  moneyAmountOutputSchema,
  uuidV4Schema,
} from '@/common/money.schema.js'

export const TOTP_CODE_REGEX = /^\d{6}$/u
export const BACKUP_CODE_REGEX = /^[A-Z0-9]{10}$/u
export const MAX_PASSWORD_UTF8_BYTES = 72

const utf8Encoder = new TextEncoder()
const withinBcryptByteLimit = (value: string): boolean =>
  utf8Encoder.encode(value).length <= MAX_PASSWORD_UTF8_BYTES

export const totpCodeSchema = z
  .string()
  .regex(TOTP_CODE_REGEX, 'TOTP verification code must be a 6-digit string.')
  .meta({
    description: 'Time-based 6-digit MFA OTP code (30-second step, SR-1.1).',
    examples: ['482910'],
  })

export const backupCodeSchema = z
  .string()
  .regex(
    BACKUP_CODE_REGEX,
    'Backup recovery code must be a 10-character uppercase alphanumeric string.',
  )
  .meta({
    description: 'Single-use 10-character MFA backup recovery code (SR-1.4).',
    examples: ['A7K9M2P4Q8'],
  })

export const authUserProfileSchema = z
  .object({
    userId: uuidV4Schema.meta({
      description: 'Unique identifier of the authenticated user.',
      examples: ['11111111-1111-4111-8111-111111111111'],
    }),
    email: z
      .email()
      .max(255)
      .meta({
        description: 'Normalized lowercase email address.',
        examples: ['alice@sigma.local'],
      }),
    fullName: z
      .string()
      .min(1)
      .max(120)
      .meta({
        description: 'Customer or staff display name.',
        examples: ['Alice Carter'],
      }),
    phoneNumber: z
      .string()
      .min(1)
      .max(32)
      .meta({
        description: 'Verified secondary contact phone number (masked/PII-controlled).',
        examples: ['+1-555-0199'],
      }),
    role: roleSchema,
    authStatus: userAuthStatusSchema,
    mfaEnabled: z.boolean().meta({
      description: 'Whether TOTP multi-factor authentication is active (SR-1.1).',
      examples: [true],
    }),
    kycVerified: z.boolean().meta({
      description: 'Whether identity KYC documentation has been verified (DR-3).',
      examples: [true],
    }),
    lockedUntil: z.iso
      .datetime()
      .nullable()
      .meta({
        description: 'UTC expiry timestamp when authStatus is LOCKED (15-min window, SR-1.2).',
        examples: [null],
      }),
    recoveryCooldownUntil: z.iso
      .datetime()
      .nullable()
      .meta({
        description:
          'UTC expiry of the 24-hour $200.00/day outbound cap following MFA reset (SR-1.4).',
        examples: [null],
      }),
    createdAt: z.iso.datetime().meta({
      description: 'UTC ISO 8601 user creation timestamp.',
      examples: ['2026-12-01T10:00:00.000Z'],
    }),
    updatedAt: z.iso.datetime().meta({
      description: 'UTC ISO 8601 timestamp of the last profile update.',
      examples: ['2026-12-10T18:00:00.000Z'],
    }),
  })
  .meta({
    description: 'Public user identity and security state (never includes credential secrets).',
  })

export const loginRequestSchema = z
  .strictObject({
    email: z
      .email()
      .max(255)
      .meta({
        description: 'Registered user email / login identifier.',
        examples: ['alice@sigma.local'],
      }),
    password: z
      .string()
      .min(1)
      .max(MAX_PASSWORD_UTF8_BYTES)
      .refine(withinBcryptByteLimit, {
        message: 'Password must not exceed 72 UTF-8 bytes.',
      })
      .meta({
        description:
          'User account password verified against BCrypt cost-12 hash (max 72 UTF-8 bytes to prevent silent BCrypt truncation, SR-1.1).',
        examples: ['CorrectHorseBatteryStaple!9'],
      }),
    totpCode: totpCodeSchema.optional().meta({
      description:
        'Optional inline 6-digit TOTP code for single-step authentication; omit to receive an MFA challenge.',
      examples: ['482910'],
    }),
  })
  .meta({
    description: 'Credential login request payload (UR-1, SR-1.1, UC-01).',
  })

export const loginChallengeResponseSchema = z
  .object({
    mfaRequired: z.literal(true).meta({
      description:
        'Indicates a second-step TOTP submission is required at POST /api/v1/auth/mfa/verify.',
      examples: [true],
    }),
    challengeToken: z
      .string()
      .min(1)
      .meta({
        description: 'Short-lived opaque MFA challenge token bound to the pending login.',
        examples: ['mfa_chg_01JFD0K4X7Z9Q2M8N5P3R6T1V0'],
      }),
    challengeExpiresAt: z.iso.datetime().meta({
      description: 'UTC ISO 8601 expiration timestamp of the MFA challenge.',
      examples: ['2026-12-10T18:35:00.000Z'],
    }),
  })
  .meta({
    description: 'Intermediate login response requiring TOTP verification.',
  })

export const authSessionResponseSchema = z
  .object({
    mfaRequired: z.literal(false).meta({
      description: 'Indicates authentication completed and session cookies were issued.',
      examples: [false],
    }),
    user: authUserProfileSchema,
    sessionIdleExpiresAt: z.iso.datetime().meta({
      description: 'UTC timestamp of the 15-minute sliding server-enforced idle timeout (SR-1.1).',
      examples: ['2026-12-10T18:45:00.000Z'],
    }),
    sessionAbsoluteExpiresAt: z.iso.datetime().meta({
      description: 'UTC timestamp of the 8-hour absolute maximum session lifetime.',
      examples: ['2026-12-11T02:30:00.000Z'],
    }),
  })
  .meta({
    description:
      'Authenticated session summary (JWT is set exclusively in HttpOnly sigma_session cookie).',
  })

export const loginResponseSchema = z
  .discriminatedUnion('mfaRequired', [loginChallengeResponseSchema, authSessionResponseSchema])
  .meta({
    description: 'Either an MFA challenge or a completed authenticated session.',
  })

export const verifyMfaRequestSchema = z
  .strictObject({
    challengeToken: z
      .string()
      .min(1)
      .max(512)
      .meta({
        description: 'Opaque MFA challenge token issued by POST /api/v1/auth/login.',
        examples: ['mfa_chg_01JFD0K4X7Z9Q2M8N5P3R6T1V0'],
      }),
    totpCode: totpCodeSchema,
  })
  .meta({
    description: 'Second-step MFA verification request payload (SR-1.1, UC-01).',
  })

export const stepUpActionSchema = z
  .enum(['TRANSFER', 'ACCOUNT_FREEZE', 'ACCOUNT_UNLOCK', 'MFA_RECOVERY_REFERENCE'])
  .meta({
    description:
      'High-value or privileged operation category protected by step-up MFA (SR-1.5, SR-3.4, SR-4.4, ADR 0013).',
    examples: ['TRANSFER'],
  })

export const transferStepUpMfaRequestSchema = z
  .strictObject({
    action: z.literal('TRANSFER').meta({
      description: 'Step-up MFA action for high-value transfers (> $2,500.00, SR-3.4).',
      examples: ['TRANSFER'],
    }),
    totpCode: totpCodeSchema,
    fromAccountId: uuidV4Schema.meta({
      description: 'Source account UUID bound into the single-use step-up proof.',
      examples: ['550e8400-e29b-41d4-a716-446655440000'],
    }),
    toAccountId: uuidV4Schema.optional().meta({
      description:
        'Destination account UUID bound into the single-use step-up proof (mutually exclusive with toAccountNumber).',
      examples: ['660e8400-e29b-41d4-a716-446655440001'],
    }),
    toAccountNumber: accountNumberSchema.optional().meta({
      description:
        'Destination account number bound into the single-use step-up proof (mutually exclusive with toAccountId).',
      examples: ['SIGMA-000002'],
    }),
    amount: moneyAmountInputSchema.meta({
      description: 'Transfer amount (> $2,500.00) bound into the step-up payload hash.',
      examples: ['3000.00'],
    }),
  })
  .superRefine((data, ctx) => {
    const hasAccountId = data.toAccountId !== undefined
    const hasAccountNumber = data.toAccountNumber !== undefined
    if (hasAccountId === hasAccountNumber) {
      ctx.addIssue({
        code: 'custom',
        path: ['toAccountId'],
        message: 'Provide exactly one of toAccountId or toAccountNumber.',
      })
    }
  })
  .meta({
    description:
      'Step-up MFA request payload bound to a high-value transfer > $2,500.00; supply exactly one of toAccountId or toAccountNumber (SR-3.4, UC-06).',
  })

export const accountFreezeStepUpMfaRequestSchema = z
  .strictObject({
    action: z.literal('ACCOUNT_FREEZE').meta({
      description: 'Step-up MFA action for administrative account freeze (SR-4.4, ADR 0013).',
      examples: ['ACCOUNT_FREEZE'],
    }),
    totpCode: totpCodeSchema,
    accountId: uuidV4Schema.meta({
      description: 'Target bank account UUID bound into the single-use step-up proof.',
      examples: ['550e8400-e29b-41d4-a716-446655440000'],
    }),
    reasonCode: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .meta({
        description: 'Mandatory standardized compliance/fraud reason code bound into the proof.',
        examples: ['FRAUD_SUSPECTED'],
      }),
  })
  .meta({
    description:
      'Step-up MFA request payload bound to an administrative account freeze (SR-4.4, UC-10, ADR 0013).',
  })

export const accountUnlockStepUpMfaRequestSchema = z
  .strictObject({
    action: z.literal('ACCOUNT_UNLOCK').meta({
      description: 'Step-up MFA action for administrative user unlock (SR-1.5, ADR 0013).',
      examples: ['ACCOUNT_UNLOCK'],
    }),
    totpCode: totpCodeSchema,
    userId: uuidV4Schema.meta({
      description: 'Target user UUID bound into the single-use step-up proof.',
      examples: ['22222222-2222-4222-8222-222222222222'],
    }),
    reasonCode: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .meta({
        description: 'Mandatory standardized unlock reason code bound into the proof.',
        examples: ['CUSTOMER_KYC_VERIFIED_UNLOCK'],
      }),
  })
  .meta({
    description:
      'Step-up MFA request payload bound to a staff-verified user account unlock (SR-1.5, UC-08, ADR 0013).',
  })

const staffReasonCodeSchema = z.string().trim().min(3).max(64)

export const mfaRecoveryReferenceStepUpMfaRequestSchema = z
  .strictObject({
    action: z.literal('MFA_RECOVERY_REFERENCE').meta({
      description:
        'Step-up MFA action for issuing a staff KYC MFA recovery reference (SR-1.4, ADR 0013).',
      examples: ['MFA_RECOVERY_REFERENCE'],
    }),
    totpCode: totpCodeSchema,
    userId: uuidV4Schema.meta({
      description: 'Customer UUID the recovery reference will be issued for.',
      examples: ['22222222-2222-4222-8222-222222222222'],
    }),
    reasonCode: staffReasonCodeSchema.meta({
      description: 'Mandatory KYC re-verification reason code bound into the proof.',
      examples: ['KYC_REVERIFIED_IN_BRANCH'],
    }),
  })
  .meta({
    description:
      'Step-up MFA request payload bound to issuing a staff KYC MFA recovery reference (SR-1.4, UC-08, ADR 0013).',
  })

export const stepUpMfaRequestSchema = z
  .discriminatedUnion('action', [
    transferStepUpMfaRequestSchema,
    accountFreezeStepUpMfaRequestSchema,
    accountUnlockStepUpMfaRequestSchema,
    mfaRecoveryReferenceStepUpMfaRequestSchema,
  ])
  .meta({
    description:
      'Request payload to obtain a single-use 5-minute step-up MFA token for high-value transfers or privileged freeze, unlock, or MFA recovery reference actions (SR-1.4, SR-1.5, SR-3.4, SR-4.4, ADR 0013).',
  })

export const stepUpMfaResponseSchema = z
  .object({
    stepUpToken: z
      .string()
      .min(1)
      .meta({
        description: 'Single-use step-up proof to send in the X-Step-Up-Token header.',
        examples: ['stp_01JFD0K4X7Z9Q2M8N5P3R6T1V0'],
      }),
    action: stepUpActionSchema,
    expiresAt: z.iso.datetime().meta({
      description: 'UTC ISO 8601 expiry timestamp (5 minutes from issuance).',
      examples: ['2026-12-10T18:35:00.000Z'],
    }),
  })
  .meta({
    description: 'Issued single-use step-up MFA proof bound to user, action, and payload hash.',
  })

export const currentUserResponseSchema = z
  .object({
    user: authUserProfileSchema,
    sessionIdleExpiresAt: z.iso.datetime().meta({
      description: 'UTC timestamp of the refreshed 15-minute sliding idle session timeout.',
      examples: ['2026-12-10T18:45:00.000Z'],
    }),
    sessionAbsoluteExpiresAt: z.iso.datetime().meta({
      description: 'UTC timestamp of the 8-hour absolute maximum session lifetime.',
      examples: ['2026-12-11T02:30:00.000Z'],
    }),
  })
  .meta({
    description: 'Authenticated principal profile and session lifetime metadata.',
  })

export const passwordRecoveryRequestSchema = z
  .strictObject({
    email: z
      .email()
      .max(255)
      .meta({
        description: 'Registered account email to receive a single-use 15-minute reset token.',
        examples: ['alice@sigma.local'],
      }),
  })
  .meta({
    description: 'Password recovery initiation request (SR-1.3, UC-08).',
  })

export const passwordRecoveryRequestedResponseSchema = z
  .object({
    accepted: z.literal(true).meta({
      description: 'Uniform acceptance flag preventing account enumeration.',
      examples: [true],
    }),
    message: z.string().meta({
      description: 'Non-enumerating status message.',
      examples: ['If an eligible account exists, a single-use recovery token has been dispatched.'],
    }),
    tokenTtlMinutes: z
      .number()
      .int()
      .min(1)
      .meta({
        description: 'Validity window in minutes for the issued reset token (SR-1.3).',
        examples: [15],
      }),
  })
  .meta({
    description: 'Uniform 202 response for password recovery initiation.',
  })

export const passwordRecoveryConfirmRequestSchema = z
  .strictObject({
    resetToken: z
      .string()
      .min(32)
      .max(256)
      .meta({
        description:
          'Single-use 256-bit cryptographic reset token (stored SHA-256 hashed, SR-1.3).',
        examples: ['9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'],
      }),
    newPassword: z
      .string()
      .min(12)
      .max(MAX_PASSWORD_UTF8_BYTES)
      .refine(withinBcryptByteLimit, {
        message: 'Password must not exceed 72 UTF-8 bytes.',
      })
      .meta({
        description:
          'New password (max 72 UTF-8 bytes to prevent silent BCrypt truncation; must not match any of the last 5 passwords, SR-1.3).',
        examples: ['NewSecureBankingPass!2026'],
      }),
    totpCode: totpCodeSchema.optional(),
    backupCode: backupCodeSchema.optional(),
  })
  .refine((value) => Boolean(value.totpCode) !== Boolean(value.backupCode), {
    message: 'Provide exactly one of totpCode or backupCode.',
    path: ['totpCode'],
  })
  .meta({
    description:
      'Password recovery confirmation payload with secondary verification (SR-1.3, UC-08).',
  })

export const passwordRecoveryConfirmResponseSchema = z
  .object({
    status: z.literal('PASSWORD_RESET_COMPLETED').meta({
      description: 'Confirmation status of the password reset.',
      examples: ['PASSWORD_RESET_COMPLETED'],
    }),
    sessionsRevoked: z.literal(true).meta({
      description: 'Confirms all active session JTIs were immediately revoked (SR-1.3).',
      examples: [true],
    }),
    completedAt: z.iso.datetime().meta({
      description: 'UTC ISO 8601 timestamp when the password reset completed.',
      examples: ['2026-12-10T18:32:00.000Z'],
    }),
  })
  .meta({
    description: 'Password recovery confirmation response.',
  })

export const mfaRecoveryMethodSchema = z.enum(['BACKUP_CODE', 'STAFF_KYC_VERIFICATION']).meta({
  description: 'Authorized MFA device recovery path (SR-1.4).',
  examples: ['BACKUP_CODE'],
})

const STAFF_KYC_REFERENCE_PATTERN = /^KYC-CLR-[0-9A-F]{32}$/u

export const staffKycReferenceRequestSchema = z
  .strictObject({
    userId: uuidV4Schema.meta({
      description: 'Customer UUID whose identity staff re-verified and who will recover MFA.',
      examples: ['22222222-2222-4222-8222-222222222222'],
    }),
    reasonCode: staffReasonCodeSchema.meta({
      description:
        'Mandatory KYC re-verification reason code recorded in the immutable audit log (SR-1.4, DR-4).',
      examples: ['KYC_REVERIFIED_IN_BRANCH'],
    }),
    complianceNote: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .optional()
      .meta({
        description: 'Optional staff note on how identity was re-verified.',
        examples: ['Passport checked at desk 4.'],
      }),
  })
  .meta({
    description:
      'Staff request to issue a single-use KYC MFA recovery reference after re-verifying a customer (SR-1.4, UC-08).',
  })

export const staffKycReferenceResponseSchema = z
  .object({
    userId: uuidV4Schema,
    staffVerificationReference: z
      .string()
      .regex(STAFF_KYC_REFERENCE_PATTERN)
      .meta({
        description:
          'Single-use 15-minute reference the customer enters at POST /api/v1/auth/recover/mfa. Hand it to the verified customer only; never store, log, or cache it.',
        examples: ['KYC-CLR-0123456789ABCDEF0123456789ABCDEF'],
      }),
    issuedBy: uuidV4Schema.meta({
      description: 'UUID of the BANK_STAFF or ADMIN_AUDITOR actor who issued the reference.',
      examples: ['33333333-3333-4333-8333-333333333333'],
    }),
    reasonCode: z.string().meta({
      description: 'Audit reason code recorded for the issuance.',
      examples: ['KYC_REVERIFIED_IN_BRANCH'],
    }),
    expiresAt: z.iso.datetime().meta({
      description: 'UTC ISO 8601 expiry of the reference (15 minutes after issuance).',
      examples: ['2026-12-10T18:47:00.000Z'],
    }),
  })
  .meta({
    description: 'Issued single-use staff KYC MFA recovery reference (SR-1.4, UC-08).',
  })

export const mfaRecoveryRequestSchema = z
  .strictObject({
    email: z
      .email()
      .max(255)
      .meta({
        description: 'Email of the account undergoing MFA device recovery.',
        examples: ['alice@sigma.local'],
      }),
    recoveryMethod: mfaRecoveryMethodSchema,
    backupCode: backupCodeSchema.optional(),
    staffVerificationReference: z
      .string()
      .trim()
      .min(8)
      .max(128)
      .optional()
      .meta({
        description:
          'Staff-issued KYC re-verification reference when recoveryMethod is STAFF_KYC_VERIFICATION.',
        examples: ['KYC-CLR-2026-00419'],
      }),
  })
  .refine(
    (value) =>
      (value.recoveryMethod === 'BACKUP_CODE' &&
        Boolean(value.backupCode) &&
        !value.staffVerificationReference) ||
      (value.recoveryMethod === 'STAFF_KYC_VERIFICATION' &&
        Boolean(value.staffVerificationReference) &&
        !value.backupCode),
    {
      message: 'Verification credentials must match the selected recoveryMethod.',
      path: ['recoveryMethod'],
    },
  )
  .meta({
    description:
      'MFA device recovery payload triggering a 24-hour $200/day outbound cooldown (SR-1.4, UC-08).',
  })

export const mfaRecoveryResponseSchema = z
  .object({
    status: z.literal('MFA_RECOVERY_COMPLETED').meta({
      description: 'Confirmation status of MFA device rebinding.',
      examples: ['MFA_RECOVERY_COMPLETED'],
    }),
    sessionsRevoked: z.literal(true).meta({
      description: 'Confirms all active sessions were revoked upon MFA recovery.',
      examples: [true],
    }),
    recoveryCooldownUntil: z.iso.datetime().meta({
      description:
        'UTC expiry timestamp of the 24-hour $200.00/day outbound transfer/payment cap (SR-1.4).',
      examples: ['2026-12-11T18:32:00.000Z'],
    }),
    dailyOutboundCap: moneyAmountOutputSchema.meta({
      description: 'Combined daily outbound transfer and payment cap during cooldown ("200.0000").',
      examples: ['200.0000'],
    }),
    currency: currencySchema,
    completedAt: z.iso.datetime().meta({
      description: 'UTC ISO 8601 timestamp when MFA recovery completed.',
      examples: ['2026-12-10T18:32:00.000Z'],
    }),
    totpProvisioningUri: z
      .string()
      .regex(/^otpauth:\/\/totp\/\S+$/u)
      .meta({
        description:
          'One-time otpauth:// URI for the new TOTP factor (Key Uri Format), returned only in this response (ADR 0014). Show it as a QR code for the user to scan; never store, log, or cache it.',
        examples: [
          'otpauth://totp/Team%20SIGMA:alice%40sigma.local?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Team%20SIGMA&algorithm=SHA1&digits=6&period=30',
        ],
      }),
  })
  .meta({
    description:
      'MFA recovery completion response with enforced 24-hour cooldown terms and the one-time provisioning URI for the new factor.',
  })

export const unlockAccountRequestSchema = z
  .strictObject({
    userId: uuidV4Schema.meta({
      description: 'Target user UUID whose LOCKED auth status will be restored to ACTIVE.',
      examples: ['22222222-2222-4222-8222-222222222222'],
    }),
    reasonCode: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .meta({
        description:
          'Mandatory standardized reason code recorded in the immutable audit log (SR-1.5).',
        examples: ['CUSTOMER_KYC_VERIFIED_UNLOCK'],
      }),
    complianceNote: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .optional()
      .meta({
        description: 'Optional staff compliance verification note.',
        examples: ['Verified government ID via video desk ticket #8841.'],
      }),
  })
  .meta({
    description: 'Staff-initiated early unlock request for a LOCKED user account (SR-1.5, UC-08).',
  })

export const unlockAccountResponseSchema = z
  .object({
    userId: uuidV4Schema,
    authStatus: userAuthStatusSchema,
    unlockedBy: uuidV4Schema.meta({
      description: 'UUID of the BANK_STAFF or ADMIN_AUDITOR actor who performed the unlock.',
      examples: ['33333333-3333-4333-8333-333333333333'],
    }),
    reasonCode: z.string().meta({
      description: 'Audit reason code recorded for the unlock.',
      examples: ['CUSTOMER_KYC_VERIFIED_UNLOCK'],
    }),
    unlockedAt: z.iso.datetime().meta({
      description: 'UTC ISO 8601 timestamp when the user was unlocked.',
      examples: ['2026-12-10T18:35:00.000Z'],
    }),
  })
  .meta({
    description: 'Response confirming staff-verified account unlock.',
  })

export type TotpCode = z.infer<typeof totpCodeSchema>
export type BackupCode = z.infer<typeof backupCodeSchema>
export type AuthUserProfile = z.infer<typeof authUserProfileSchema>
export type LoginRequest = z.infer<typeof loginRequestSchema>
export type LoginChallengeResponse = z.infer<typeof loginChallengeResponseSchema>
export type AuthSessionResponse = z.infer<typeof authSessionResponseSchema>
export type LoginResponse = z.infer<typeof loginResponseSchema>
export type VerifyMfaRequest = z.infer<typeof verifyMfaRequestSchema>
export type StepUpAction = z.infer<typeof stepUpActionSchema>
export type TransferStepUpMfaRequest = z.infer<typeof transferStepUpMfaRequestSchema>
export type AccountFreezeStepUpMfaRequest = z.infer<typeof accountFreezeStepUpMfaRequestSchema>
export type AccountUnlockStepUpMfaRequest = z.infer<typeof accountUnlockStepUpMfaRequestSchema>
export type MfaRecoveryReferenceStepUpMfaRequest = z.infer<
  typeof mfaRecoveryReferenceStepUpMfaRequestSchema
>
export type StepUpMfaRequest = z.infer<typeof stepUpMfaRequestSchema>
export type StepUpMfaResponse = z.infer<typeof stepUpMfaResponseSchema>
export type CurrentUserResponse = z.infer<typeof currentUserResponseSchema>
export type PasswordRecoveryRequest = z.infer<typeof passwordRecoveryRequestSchema>
export type PasswordRecoveryRequestedResponse = z.infer<
  typeof passwordRecoveryRequestedResponseSchema
>
export type PasswordRecoveryConfirmRequest = z.infer<typeof passwordRecoveryConfirmRequestSchema>
export type PasswordRecoveryConfirmResponse = z.infer<typeof passwordRecoveryConfirmResponseSchema>
export type MfaRecoveryMethod = z.infer<typeof mfaRecoveryMethodSchema>
export type StaffKycReferenceRequest = z.infer<typeof staffKycReferenceRequestSchema>
export type StaffKycReferenceResponse = z.infer<typeof staffKycReferenceResponseSchema>
export type MfaRecoveryRequest = z.infer<typeof mfaRecoveryRequestSchema>
export type MfaRecoveryResponse = z.infer<typeof mfaRecoveryResponseSchema>
export type UnlockAccountRequest = z.infer<typeof unlockAccountRequestSchema>
export type UnlockAccountResponse = z.infer<typeof unlockAccountResponseSchema>
