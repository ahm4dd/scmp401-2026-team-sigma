import { describe, expect, it } from 'vitest'

import { FailClosedAccountKycStatusAdapter } from '@/modules/accounts/infrastructure/adapters/fail-closed-account-kyc-status.adapter.js'

describe('fail-closed account kyc status adapter', () => {
  it('always returns kycVerified: false', async () => {
    const adapter = new FailClosedAccountKycStatusAdapter()
    await expect(adapter.getOwnerKycStatus('user-1')).resolves.toEqual({ kycVerified: false })
  })
})
