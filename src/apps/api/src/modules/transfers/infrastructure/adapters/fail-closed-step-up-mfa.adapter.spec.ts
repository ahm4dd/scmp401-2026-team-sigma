import { describe, expect, it } from 'vitest'

import { FailClosedStepUpMfaAdapter } from '@/modules/transfers/infrastructure/adapters/fail-closed-step-up-mfa.adapter.js'

describe('fail-closed step-up mfa adapter', () => {
  it('always returns false until S3-14 binds the Redis verifier', async () => {
    const adapter = new FailClosedStepUpMfaAdapter()
    await expect(
      adapter.verifyStepUpToken({
        userId: 'user-1',
        token: 'step-up-123',
        action: 'TRANSFER',
        fromAccountId: 'acc-1',
        toAccountId: 'acc-2',
        amount: '3000.0000',
      }),
    ).resolves.toBe(false)
  })
})
