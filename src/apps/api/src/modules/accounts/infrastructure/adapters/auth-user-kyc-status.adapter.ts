import { Inject, Injectable } from '@nestjs/common'

import { USER_KYC_STATUS_PORT_TOKEN } from '@/modules/auth/application/ports/user-kyc-status.port.js'

import type {
  AccountKycStatusPort,
  AccountOwnerKycStatus,
} from '@/modules/accounts/application/ports/account-kyc-status.port.js'
import type { UserKycStatusPort } from '@/modules/auth/application/ports/user-kyc-status.port.js'

/**
 * Bridges `AccountsModule` to `AuthModule`'s exported global `UserKycStatusPort`
 * without coupling `accounts` to `auth_schema` (ADR 0003).
 */
@Injectable()
export class AuthUserKycStatusAdapter implements AccountKycStatusPort {
  constructor(
    @Inject(USER_KYC_STATUS_PORT_TOKEN)
    private readonly authKycPort: UserKycStatusPort,
  ) {}

  async getOwnerKycStatus(userId: string): Promise<AccountOwnerKycStatus | null> {
    const context = await this.authKycPort.getUserSecurityContext(userId)
    return context === null ? null : { kycVerified: context.kycVerified }
  }
}
