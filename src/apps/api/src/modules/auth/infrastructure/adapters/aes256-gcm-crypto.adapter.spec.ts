import { createMock } from '@golevelup/ts-vitest'
import { describe, expect, it } from 'vitest'

import { Aes256GcmPiiCipher } from '@/app/crypto/aes256-gcm-pii.cipher.js'
import { Aes256GcmCryptoAdapter } from '@/modules/auth/infrastructure/adapters/aes256-gcm-crypto.adapter.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Env } from '@/app/config/env.schema.js'
import type { ConfigService } from '@nestjs/config'

const DEV_MFA_KEY = 'cmVwbGFjZS13aXRoLTMyLWJ5dGUtZGV2LW1mYS1rZXk='
const DEV_PEPPER = 'replace-with-at-least-32-random-characters'

function makeCryptoAdapter(
  mfaKey: string | null = DEV_MFA_KEY,
  pepper: string | null = DEV_PEPPER,
): Aes256GcmCryptoAdapter {
  const config = createMock<ConfigService<Env, true>>()
  config.get.mockImplementation((key: keyof Env) => {
    if (key === 'MFA_ENCRYPTION_KEY') return (mfaKey ?? undefined) as never
    if (key === 'BACKUP_CODE_PEPPER') return (pepper ?? undefined) as never
    return undefined as never
  })
  return new Aes256GcmCryptoAdapter(config, new Aes256GcmPiiCipher(config))
}

describe('aes-256-gcm crypto adapter (F13, F18, ADR 0004)', () => {
  it('decrypts seeded v1 AES-256-GCM ciphertexts and encrypts with unique IVs', () => {
    const crypto = makeCryptoAdapter()

    // Seeded Alice phone number and TOTP secret from docs/database/seed.sql
    expect(crypto.decrypt('v1:tKjKliwIfx6tUR3n:cZ5J9dkLDUuUEu79ZzLkzQ==:nQfLaMYJUi7ufHk=')).toBe(
      '+1-555-0101',
    )
    expect(
      crypto.decrypt(
        'v1:Q29yQUDFfrVr8Ue+:woBdMa6JzvBeArtakNSBkw==:QmBUaJLQ0bQ0Hk0jCnRuJGti/7WceQfbm5EasBgq+ic=',
      ),
    ).toBe('SIGMADEVALICETOTPSECRET234567234')

    const c1 = crypto.encrypt('SIGMADEVSECRET')
    const c2 = crypto.encrypt('SIGMADEVSECRET')
    expect(c1).not.toBe(c2)
    expect(crypto.decrypt(c1)).toBe('SIGMADEVSECRET')
    expect(crypto.decrypt(c2)).toBe('SIGMADEVSECRET')
  })

  it('rejects malformed or tampered AES-256-GCM envelopes', () => {
    const crypto = makeCryptoAdapter()

    expect(() => crypto.decrypt('bad-format')).toThrowError(RangeError)
    expect(() => crypto.decrypt('v2:a:b:c')).toThrowError(RangeError)
    expect(() => crypto.decrypt('v1:short:short:ct')).toThrowError(RangeError)
  })

  it('computes HMAC-SHA256 backup code digests and RFC 8785 canonical step-up hashes', () => {
    const crypto = makeCryptoAdapter()

    expect(crypto.hmacBackupCode(' alice2026a ')).toMatch(/^[0-9a-f]{64}$/u)
    expect(crypto.hmacBackupCode('alice2026a')).toBe(crypto.hmacBackupCode('ALICE2026A'))

    const hashA = crypto.canonicalStepUpPayloadHash({
      action: 'TRANSFER',
      fromAccountId: 'a1',
      toAccountId: 'a2',
      amount: '3000.00',
    })
    const hashB = crypto.canonicalStepUpPayloadHash({
      action: 'TRANSFER',
      fromAccountId: 'a1',
      toAccountId: 'a2',
      amount: '3000.0000',
    })
    expect(hashA).toBe(hashB)
    expect(hashA).toMatch(/^[0-9a-f]{64}$/u)

    const hashByNumber = crypto.canonicalStepUpPayloadHash({
      action: 'TRANSFER',
      fromAccountId: 'a1',
      toAccountNumber: 'SIGMA-000002',
      amount: '3000.00',
    })
    const hashByNumberNormalized = crypto.canonicalStepUpPayloadHash({
      action: 'TRANSFER',
      fromAccountId: 'a1',
      toAccountNumber: 'SIGMA-000002',
      amount: '3000.0000',
    })
    expect(hashByNumber).toBe(hashByNumberNormalized)
    expect(hashByNumber).not.toBe(hashA)
    expect(hashByNumber).toMatch(/^[0-9a-f]{64}$/u)

    expect(
      crypto.canonicalStepUpPayloadHash({
        action: 'ACCOUNT_FREEZE',
        accountId: 'a1',
        reasonCode: ' FRAUD ',
      }),
    ).toBe(
      crypto.canonicalStepUpPayloadHash({
        action: 'ACCOUNT_FREEZE',
        accountId: 'a1',
        reasonCode: 'FRAUD',
      }),
    )
    expect(
      crypto.canonicalStepUpPayloadHash({
        action: 'ACCOUNT_UNLOCK',
        userId: 'u1',
        reasonCode: 'KYC_OK',
      }),
    ).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('fails closed with ERR_INTERNAL when key or pepper is unconfigured', () => {
    const missing = makeCryptoAdapter(null, null)
    expect(() => missing.encrypt('hello')).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
    expect(() => missing.hmacBackupCode('ALICE2026A')).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })
})
