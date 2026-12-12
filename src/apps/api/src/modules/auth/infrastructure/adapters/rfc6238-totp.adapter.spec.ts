import { describe, expect, it } from 'vitest'

import {
  decodeBase32,
  encodeBase32,
  generateTotpCode,
  Rfc6238TotpAdapter,
} from '@/modules/auth/infrastructure/adapters/rfc6238-totp.adapter.js'

describe('rfc 6238 totp adapter (SR-1.1)', () => {
  const totp = new Rfc6238TotpAdapter()

  it('matches RFC 6238 SHA1 test vector (59s -> 94287082 -> 287082)', () => {
    const rfcVectorSecret = encodeBase32(Buffer.from('12345678901234567890', 'ascii'))
    const code = generateTotpCode(rfcVectorSecret, 59_000)

    expect(code).toBe('287082')
    expect(totp.verifyCode(rfcVectorSecret, '287082', new Date(59_000))).toEqual({
      valid: true,
      matchedStep: 1,
    })
  })

  it('generates 32-character Base32 secrets and verifies +/- 1 step skew', () => {
    const secret = totp.generateSecret()
    expect(secret).toMatch(/^[A-Z2-7]{32}$/u)
    expect(decodeBase32(secret)).toHaveLength(20)

    const t0 = 1_700_000_010_000
    const codeAtT0 = generateTotpCode(secret, t0)

    // Exact step
    expect(totp.verifyCode(secret, codeAtT0, new Date(t0)).valid).toBe(true)
    // +1 step skew (30s later)
    expect(totp.verifyCode(secret, codeAtT0, new Date(t0 + 30_000)).valid).toBe(true)
    // +2 steps out of window
    expect(totp.verifyCode(secret, codeAtT0, new Date(t0 + 60_000))).toEqual({
      valid: false,
      matchedStep: null,
    })
    // Malformed / invalid secret
    expect(totp.verifyCode(secret, 'abcdef', new Date(t0))).toEqual({
      valid: false,
      matchedStep: null,
    })
    expect(totp.verifyCode('INVALID!0189', '123456', new Date(t0))).toEqual({
      valid: false,
      matchedStep: null,
    })
  })

  it('builds an otpauth provisioning URI for the secret, issuer and account (#124)', () => {
    const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
    const uri = totp.buildProvisioningUri(secret, 'alice+test@sigma.local')

    expect(uri).toBe(
      'otpauth://totp/Team%20SIGMA:alice%2Btest%40sigma.local?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Team%20SIGMA&algorithm=SHA1&digits=6&period=30',
    )
    const parsed = new URL(uri)
    expect(parsed.protocol).toBe('otpauth:')
    expect(parsed.searchParams.get('secret')).toBe(secret)
  })
})
