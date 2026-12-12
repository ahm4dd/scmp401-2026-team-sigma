import { describe, expect, it, vi } from 'vitest'

import { RedisAuthStoreAdapter } from '@/modules/auth/infrastructure/adapters/redis-auth-store.adapter.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Redis } from 'ioredis'

function createFakeRedis(status = 'ready') {
  const multiChain = {
    set: vi.fn().mockReturnThis(),
    sadd: vi.fn().mockReturnThis(),
    expire: vi.fn().mockReturnThis(),
    del: vi.fn().mockReturnThis(),
    srem: vi.fn().mockReturnThis(),
    exec: vi.fn(async () => []),
  }

  const redis = {
    status,
    connect: vi.fn(async () => {
      redis.status = 'ready'
    }),
    multi: vi.fn(() => multiChain),
    get: vi.fn(async () => null),
    set: vi.fn(async () => 'OK'),
    expire: vi.fn(async () => 1),
    del: vi.fn(async () => 1),
    getdel: vi.fn(async () => null),
    smembers: vi.fn(async () => []),
    eval: vi.fn(async () => 1),
  }

  return { redis: redis as unknown as Redis, raw: redis, multiChain }
}

describe('redis auth store adapter', () => {
  it('fails closed with ERR_INTERNAL when Redis is null', async () => {
    const store = new RedisAuthStoreAdapter(null)

    await expect(store.getSession('jti-1')).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })

  it('connects lazy Redis clients and manages sessions, challenges, step-up proofs, and TOTP steps', async () => {
    const { redis, raw, multiChain } = createFakeRedis('wait')
    const store = new RedisAuthStoreAdapter(redis)

    const session = {
      userId: 'u1',
      role: Role.CUSTOMER,
      jti: 'jti-1',
      issuedAt: '2026-12-12T00:00:00.000Z',
      absoluteExpiresAt: '2026-12-12T08:00:00.000Z',
    }
    await store.setSession(session, 900)
    expect(raw.connect).toHaveBeenCalledTimes(1)
    expect(multiChain.set).toHaveBeenCalledWith(
      'auth:session:jti-1',
      JSON.stringify(session),
      'EX',
      900,
    )

    raw.get.mockResolvedValueOnce(JSON.stringify(session) as never)
    expect(await store.getSession('jti-1')).toEqual(session)

    raw.get.mockResolvedValueOnce('corrupt-json' as never)
    expect(await store.getSession('jti-bad')).toBeNull()

    expect(await store.refreshSessionTtl('jti-1', 900)).toBe(true)
    raw.expire.mockResolvedValueOnce(0)
    expect(await store.refreshSessionTtl('jti-1', 900)).toBe(false)

    await store.revokeSession('u1', 'jti-1')
    expect(multiChain.del).toHaveBeenCalledWith('auth:session:jti-1')

    raw.smembers.mockResolvedValueOnce(['jti-1', 'jti-2'] as never)
    expect(await store.revokeAllUserSessions('u1', ['jti-2', 'jti-3'])).toBe(3)
    expect(raw.del).toHaveBeenCalledWith(
      'auth:session:jti-1',
      'auth:session:jti-2',
      'auth:session:jti-3',
      'auth:user_sessions:u1',
    )

    const challenge = { userId: 'u1', expiresAt: '2026-12-12T00:05:00.000Z' }
    await store.setMfaChallenge('chg-hash', challenge, 300)
    raw.get.mockResolvedValueOnce(JSON.stringify(challenge) as never)
    expect(await store.getMfaChallenge('chg-hash')).toEqual(challenge)
    raw.getdel.mockResolvedValueOnce(JSON.stringify(challenge) as never)
    expect(await store.consumeMfaChallenge('chg-hash')).toEqual(challenge)
    await store.deleteMfaChallenge('chg-hash')

    await store.setStepUpProof(
      'stp-hash',
      {
        userId: 'u1',
        action: 'TRANSFER',
        payloadHash: 'ph',
        expiresAt: '2026-12-12T00:05:00.000Z',
      },
      300,
    )
    expect(raw.set).toHaveBeenCalledWith('auth:step_up:stp-hash', 'u1|TRANSFER|ph', 'EX', 300)

    expect(
      await store.verifyAndConsumeStepUpProof('stp-hash', {
        userId: 'u1',
        action: 'TRANSFER',
        payloadHash: 'ph',
      }),
    ).toBe(true)
    raw.eval.mockResolvedValueOnce(0)
    expect(
      await store.verifyAndConsumeStepUpProof('stp-hash', {
        userId: 'u1',
        action: 'TRANSFER',
        payloadHash: 'wrong',
      }),
    ).toBe(false)

    expect(await store.claimTotpStep('u1', 100, 90)).toBe(true)
    raw.set.mockResolvedValueOnce(null as never)
    expect(await store.claimTotpStep('u1', 100, 90)).toBe(false)
  })

  it('maps Redis runtime errors to ERR_INTERNAL', async () => {
    const { redis, raw } = createFakeRedis('ready')
    const store = new RedisAuthStoreAdapter(redis)

    raw.expire.mockRejectedValueOnce(new Error('ECONNRESET'))
    await expect(store.refreshSessionTtl('j1', 10)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )

    raw.eval.mockRejectedValueOnce(new Error('ECONNRESET'))
    await expect(
      store.verifyAndConsumeStepUpProof('h', { userId: 'u', action: 'TRANSFER', payloadHash: 'p' }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }))
  })
})
