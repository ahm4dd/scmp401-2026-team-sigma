import { describe, expect, it } from 'vitest'

import { DefaultRecoveryCooldownAdapter } from '@/modules/transfers/infrastructure/adapters/default-recovery-cooldown.adapter.js'

describe('default recovery cooldown adapter', () => {
  it('always returns false until S3-14 binds the database cooldown check', async () => {
    const adapter = new DefaultRecoveryCooldownAdapter()
    await expect(adapter.isInRecoveryCooldown('user-1', new Date())).resolves.toBe(false)
  })
})
