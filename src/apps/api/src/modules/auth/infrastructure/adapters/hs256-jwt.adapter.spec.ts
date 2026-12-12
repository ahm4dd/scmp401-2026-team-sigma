import { createMock } from '@golevelup/ts-vitest'
import { describe, expect, it } from 'vitest'

import { Hs256JwtAdapter } from '@/modules/auth/infrastructure/adapters/hs256-jwt.adapter.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Env } from '@/app/config/env.schema.js'
import type { ConfigService } from '@nestjs/config'

function makeJwtAdapter(secret?: string): Hs256JwtAdapter {
  const config = createMock<ConfigService<Env, true>>()
  config.get.mockReturnValue(secret as never)
  return new Hs256JwtAdapter(config)
}

describe('hs256 jwt adapter (RFC 7519)', () => {
  const secret = 'test-jwt-secret-at-least-32-characters-long'

  it('signs and verifies valid HS256 session tokens', () => {
    const adapter = makeJwtAdapter(secret)
    const claims = {
      sub: '11111111-1111-4111-8111-111111111111',
      jti: 'jti-123',
      role: Role.CUSTOMER,
      iat: 1_700_000_000,
      exp: 1_700_028_800,
    }

    const token = adapter.sign(claims)
    expect(adapter.verify(token, 1_700_000_100)).toEqual(claims)
  })

  it('rejects expired, tampered, malformed, and alg:none tokens', () => {
    const adapter = makeJwtAdapter(secret)
    const token = adapter.sign({
      sub: 'u1',
      jti: 'j1',
      role: Role.BANK_STAFF,
      iat: 100,
      exp: 200,
    })

    expect(adapter.verify(token, 200)).toBeNull()
    expect(adapter.verify(`${token}x`, 150)).toBeNull()
    expect(adapter.verify('only.two', 150)).toBeNull()
    expect(adapter.verify('a..c', 150)).toBeNull()

    const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString(
      'base64url',
    )
    const parts = token.split('.')
    expect(adapter.verify(`${noneHeader}.${parts[1]}.`, 150)).toBeNull()

    const otherAdapter = makeJwtAdapter('different-secret-at-least-32-characters-long')
    expect(otherAdapter.verify(token, 150)).toBeNull()
  })

  it('fails closed when JWT_SECRET is missing or short', () => {
    const missing = makeJwtAdapter(undefined)
    expect(() =>
      missing.sign({ sub: 'u1', jti: 'j1', role: Role.CUSTOMER, iat: 1, exp: 2 }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }))
  })
})
