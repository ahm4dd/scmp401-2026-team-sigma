import { createMock } from '@golevelup/ts-vitest'
import { describe, expect, it } from 'vitest'

import {
  Aes256GcmPiiCipher,
  decryptAes256Gcm,
  encryptAes256Gcm,
} from '@/app/crypto/aes256-gcm-pii.cipher.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Env } from '@/app/config/env.schema.js'
import type { ConfigService } from '@nestjs/config'

const DEV_MFA_KEY = 'cmVwbGFjZS13aXRoLTMyLWJ5dGUtZGV2LW1mYS1rZXk='

function makeCipher(mfaKey: string | null = DEV_MFA_KEY): Aes256GcmPiiCipher {
  const config = createMock<ConfigService<Env, true>>()
  config.get.mockImplementation((key: keyof Env) => {
    if (key === 'MFA_ENCRYPTION_KEY') {
      return (mfaKey ?? undefined) as never
    }
    return undefined as never
  })
  return new Aes256GcmPiiCipher(config)
}

describe('aes-256-gcm pii cipher', () => {
  it('decrypts seeded v1 ciphertexts and round-trips plaintext with unique IVs', () => {
    const cipher = makeCipher()

    expect(cipher.decrypt('v1:tKjKliwIfx6tUR3n:cZ5J9dkLDUuUEu79ZzLkzQ==:nQfLaMYJUi7ufHk=')).toBe(
      '+1-555-0101',
    )
    expect(
      cipher.decrypt(
        'v1:Q29yQUDFfrVr8Ue+:woBdMa6JzvBeArtakNSBkw==:QmBUaJLQ0bQ0Hk0jCnRuJGti/7WceQfbm5EasBgq+ic=',
      ),
    ).toBe('SIGMADEVALICETOTPSECRET234567234')

    const c1 = cipher.encrypt('KYC-998877-Éclair')
    const c2 = cipher.encrypt('KYC-998877-Éclair')
    expect(c1).not.toBe(c2)
    expect(cipher.decrypt(c1)).toBe('KYC-998877-Éclair')
    expect(cipher.decrypt(c2)).toBe('KYC-998877-Éclair')

    const emptyEnvelope = cipher.encrypt('')
    expect(cipher.decrypt(emptyEnvelope)).toBe('')
  })

  it('binds optional AAD and rejects AAD mismatches without leaking secrets', () => {
    const cipher = makeCipher()
    const envelope = cipher.encrypt('+1-555-0199', { aad: 'user:123:phone' })

    expect(cipher.decrypt(envelope, { aad: 'user:123:phone' })).toBe('+1-555-0199')
    expect(() => cipher.decrypt(envelope, { aad: 'user:456:phone' })).toThrowError(RangeError)
    expect(() => cipher.decrypt(envelope)).toThrowError(RangeError)
  })

  it('rejects malformed, tampered, or unsupported envelopes with sanitized RangeError', () => {
    const cipher = makeCipher()
    const valid = cipher.encrypt('sensitive-kyc-id')
    const parts = valid.split(':')
    const tagBuf = Buffer.from(parts[2] ?? '', 'base64')
    tagBuf[0] = (tagBuf[0] ?? 0) ^ 255
    const tamperedTag = `${parts[0]}:${parts[1]}:${tagBuf.toString('base64')}:${parts[3]}`

    expect(() => cipher.decrypt('bad-format')).toThrowError(RangeError)
    expect(() => cipher.decrypt('v2:a:b:c')).toThrowError(RangeError)
    expect(() => cipher.decrypt('v1:::')).toThrowError(RangeError)
    expect(() => cipher.decrypt('v1:short:short:ct')).toThrowError(RangeError)
    expect(() => cipher.decrypt(tamperedTag)).toThrowError(RangeError)

    let caught: unknown
    try {
      cipher.decrypt(tamperedTag)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(RangeError)
    const message = (caught as Error).message
    expect(message).not.toContain('sensitive-kyc-id')
    expect(message).not.toContain(DEV_MFA_KEY)
  })

  it('fails closed with ERR_INTERNAL when key is missing or wrong length', () => {
    const missing = makeCipher(null)
    const short = makeCipher(Buffer.from('too-short').toString('base64'))

    expect(() => missing.encrypt('hello')).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
    expect(() => missing.decrypt('v1:a:b:c')).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
    expect(() => short.encrypt('hello')).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
    expect(() => encryptAes256Gcm('hello', Buffer.alloc(16))).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
    expect(() => decryptAes256Gcm('v1:a:b:c', Buffer.alloc(16))).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })
})
