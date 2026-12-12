import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

/**
 * Cross-context port for verifying and consuming single-use 5-minute step-up MFA proofs
 * bound to `(userId, action, RFC-8785 payloadHash)` (SR-1.5, SR-3.4, SR-4.4, ADR 0013).
 */
export const STEP_UP_MFA_PORT_TOKEN = Symbol('STEP_UP_MFA_PORT_TOKEN')

export const StepUpAction = {
  TRANSFER: 'TRANSFER',
  ACCOUNT_FREEZE: 'ACCOUNT_FREEZE',
  ACCOUNT_UNLOCK: 'ACCOUNT_UNLOCK',
  MFA_RECOVERY_REFERENCE: 'MFA_RECOVERY_REFERENCE',
} as const

export type StepUpActionValue = (typeof StepUpAction)[keyof typeof StepUpAction]

export type StepUpPayload =
  | {
      readonly action: 'TRANSFER'
      readonly fromAccountId: string
      readonly toAccountId: string
      readonly toAccountNumber?: undefined
      readonly amount: string
    }
  | {
      readonly action: 'TRANSFER'
      readonly fromAccountId: string
      readonly toAccountId?: undefined
      readonly toAccountNumber: string
      readonly amount: string
    }
  | {
      readonly action: 'ACCOUNT_FREEZE'
      readonly accountId: string
      readonly reasonCode: string
    }
  | {
      readonly action: 'ACCOUNT_UNLOCK'
      readonly userId: string
      readonly reasonCode: string
    }
  | {
      readonly action: 'MFA_RECOVERY_REFERENCE'
      readonly userId: string
      readonly reasonCode: string
    }

export interface VerifyStepUpInput {
  readonly userId: string
  readonly role?: RoleValue | null
  readonly payload: StepUpPayload
  readonly token: string | undefined
  readonly requestId: string
}

export interface StepUpMfaPort {
  /**
   * Atomically verifies and consumes a single-use step-up proof for the exact `(userId, action,
   * payloadHash)`. Throws `DomainError(ERR_STEP_UP_MFA_REQUIRED)` if missing, expired, invalid,
   * bound to another user/payload, or already consumed.
   */
  verifyAndConsume(input: VerifyStepUpInput): Promise<void>
}
