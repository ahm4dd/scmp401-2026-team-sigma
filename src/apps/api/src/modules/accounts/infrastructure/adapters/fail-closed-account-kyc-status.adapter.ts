import { Injectable } from '@nestjs/common'

import type {
  AccountKycStatusPort,
  AccountOwnerKycStatus,
} from '@/modules/accounts/application/ports/account-kyc-status.port.js'

/**
 * Fail-closed default KYC status adapter used before S3-14 (`AuthModule`) is merged
 * (ADR 0003). Always reports `kycVerified: false` so Current Account overdraft issuance
 * cannot bypass verified KYC when no real auth provider is wired.
 */
@Injectable()
export class FailClosedAccountKycStatusAdapter implements AccountKycStatusPort {
  getOwnerKycStatus(_userId: string): Promise<AccountOwnerKycStatus | null> {
    return Promise.resolve({ kycVerified: false })
  }
}
