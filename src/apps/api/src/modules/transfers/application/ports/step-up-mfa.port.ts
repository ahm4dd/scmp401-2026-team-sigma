export const STEP_UP_MFA_PORT_TOKEN = Symbol('STEP_UP_MFA_PORT_TOKEN')

export interface VerifyStepUpTokenInput {
  readonly userId: string
  readonly token: string
  readonly action: 'TRANSFER'
  readonly fromAccountId: string
  readonly toAccountId: string
  readonly amount: string
}

/**
 * Cross-context boundary port for verifying single-use step-up MFA proofs (`X-Step-Up-Token`)
 * on transfers > $2,500.00 (SR-3.4, ADR 0003). Replaced by Redis-backed AuthModule in S3-14.
 */
export interface StepUpMfaPort {
  verifyStepUpToken(input: VerifyStepUpTokenInput): Promise<boolean>
}
