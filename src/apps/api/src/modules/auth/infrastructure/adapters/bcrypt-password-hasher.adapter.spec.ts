import { describe, expect, it } from 'vitest'

import { BcryptPasswordHasherAdapter } from '@/modules/auth/infrastructure/adapters/bcrypt-password-hasher.adapter.js'

describe('bcrypt password hasher adapter (SR-1.1, F13)', () => {
  const hasher = new BcryptPasswordHasherAdapter()

  it('hashes with BCrypt cost 12 and verifies matching and non-matching passwords', async () => {
    const hash = await hasher.hash('SigmaDev!Alice2026')
    expect(hash).toMatch(/^\$2b\$12\$[./A-Za-z0-9]{53}$/u)

    expect(await hasher.compare('SigmaDev!Alice2026', hash)).toBe(true)
    expect(await hasher.compare('WrongPassword', hash)).toBe(false)
  })

  it('rejects passwords exceeding 72 UTF-8 bytes and runs dummyCompare without throwing', async () => {
    const oversized = 'é'.repeat(37) // 74 UTF-8 bytes
    await expect(hasher.hash(oversized)).rejects.toThrowError(RangeError)
    expect(await hasher.compare(oversized, '$2b$12$unused')).toBe(false)
    await expect(hasher.dummyCompare('unknown-user-pw')).resolves.toBeUndefined()
  })
})
