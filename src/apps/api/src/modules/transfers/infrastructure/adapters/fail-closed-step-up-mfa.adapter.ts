import { Injectable } from '@nestjs/common'

import type {
  StepUpMfaPort,
  VerifyStepUpTokenInput,
} from '@/modules/transfers/application/ports/step-up-mfa.port.js'

/**
 * Fail-closed default Step-Up MFA verifier used before S3-14 (`AuthModule`) lands.
 * Always rejects `> $2,500.00` transfers when no real Redis-backed verifier is bound.
 */
@Injectable()
export class FailClosedStepUpMfaAdapter implements StepUpMfaPort {
  verifyStepUpToken(_input: VerifyStepUpTokenInput): Promise<boolean> {
    return Promise.resolve(false)
  }
}
