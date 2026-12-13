import { createMock } from '@golevelup/ts-vitest'
import { describe, expect, it } from 'vitest'

import { AuthUserKycStatusAdapter } from '@/modules/accounts/infrastructure/adapters/auth-user-kyc-status.adapter.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

import type { UserKycStatusPort } from '@/modules/auth/application/ports/user-kyc-status.port.js'

const USER_ID = '11111111-1111-4111-8111-111111111111'

describe('authUserKycStatusAdapter', () => {
  it('maps verified, unverified, and missing user security contexts', async () => {
    const authKycPort = createMock<UserKycStatusPort>()
    const adapter = new AuthUserKycStatusAdapter(authKycPort)

    authKycPort.getUserSecurityContext.mockResolvedValueOnce({
      userId: USER_ID,
      role: Role.CUSTOMER,
      authStatus: 'ACTIVE',
      kycVerified: true,
    })
    await expect(adapter.getOwnerKycStatus(USER_ID)).resolves.toEqual({ kycVerified: true })

    authKycPort.getUserSecurityContext.mockResolvedValueOnce({
      userId: USER_ID,
      role: Role.CUSTOMER,
      authStatus: 'ACTIVE',
      kycVerified: false,
    })
    await expect(adapter.getOwnerKycStatus(USER_ID)).resolves.toEqual({ kycVerified: false })

    authKycPort.getUserSecurityContext.mockResolvedValueOnce(null)
    await expect(adapter.getOwnerKycStatus(USER_ID)).resolves.toBeNull()
  })
})
