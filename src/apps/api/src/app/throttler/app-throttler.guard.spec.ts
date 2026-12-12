import 'reflect-metadata'
import { createMock } from '@golevelup/ts-vitest'
import { Reflector } from '@nestjs/core'
import { describe, expect, it } from 'vitest'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { AppThrottlerGuard } from '@/app/throttler/app-throttler.guard.js'
import { RedisThrottlerStorage } from '@/app/throttler/redis-throttler.storage.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { ThrottleProfile } from '@/shared-kernel/infrastructure/decorators/throttle-profile.decorator.js'

import type { Env } from '@/app/config/env.schema.js'
import type { ExecutionContext } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import type { ThrottlerLimitDetail } from '@nestjs/throttler'

class TestAuthController {
  @ThrottleProfile('auth')
  login(): void {}

  me(): void {}
}

function makeConfig(overrides: Partial<Record<keyof Env, unknown>> = {}): ConfigService<Env, true> {
  const config = createMock<ConfigService<Env, true>>()
  config.get.mockImplementation((key: keyof Env) => {
    if (key in overrides) {
      return overrides[key] as never
    }
    if (key === 'NODE_ENV') {
      return 'production' as never
    }
    return undefined as never
  })
  return config
}

function makeContext(handlerName: 'login' | 'me'): ExecutionContext {
  const instance = new TestAuthController()
  return {
    getClass: () => TestAuthController,
    getHandler: () => instance[handlerName],
  } as unknown as ExecutionContext
}

describe('app throttler guard', () => {
  it('partitions Redis keys between @ThrottleProfile(auth) handlers and shared API bucket', () => {
    const guard = new AppThrottlerGuard(
      [{ name: 'default', ttl: 60_000, limit: 100 }],
      new RedisThrottlerStorage(null),
      new Reflector(),
      makeConfig(),
    )

    const generateKey = Reflect.get(guard, 'generateKey') as (
      ctx: ExecutionContext,
      suffix: string,
      name: string,
    ) => string

    const loginKey = generateKey.call(guard, makeContext('login'), '127.0.0.1', 'default')
    const meKey1 = generateKey.call(guard, makeContext('me'), '127.0.0.1', 'default')

    expect(loginKey).toMatch(/^sigma:throttle:auth:TestAuthController:login:default:[0-9a-f]{32}$/u)
    expect(meKey1).toMatch(/^sigma:throttle:api:default:[0-9a-f]{32}$/u)
    expect(loginKey).not.toBe(meKey1)
  })

  it('namespaces test keys with globalThis.e2ePrefix and honors RATE_LIMIT_KEY_PREFIX', () => {
    const previousPrefix = (globalThis as { e2ePrefix?: string }).e2ePrefix
    ;(globalThis as { e2ePrefix?: string }).e2ePrefix = 'e2e_test_123'

    try {
      const testGuard = new AppThrottlerGuard(
        [{ name: 'default', ttl: 60_000, limit: 100 }],
        new RedisThrottlerStorage(null),
        new Reflector(),
        makeConfig({ NODE_ENV: 'test' }),
      )
      const generateKey = Reflect.get(testGuard, 'generateKey') as (
        ctx: ExecutionContext,
        suffix: string,
        name: string,
      ) => string

      expect(generateKey.call(testGuard, makeContext('me'), '10.0.0.1', 'default')).toMatch(
        /^sigma:throttle:e2e_test_123:api:default:/u,
      )

      const customGuard = new AppThrottlerGuard(
        [{ name: 'default', ttl: 60_000, limit: 100 }],
        new RedisThrottlerStorage(null),
        new Reflector(),
        makeConfig({ NODE_ENV: 'test', RATE_LIMIT_KEY_PREFIX: 'custom:prefix' }),
      )
      expect(generateKey.call(customGuard, makeContext('me'), '10.0.0.1', 'default')).toMatch(
        /^custom:prefix:api:default:/u,
      )
    } finally {
      if (previousPrefix === undefined) {
        delete (globalThis as { e2ePrefix?: string }).e2ePrefix
      } else {
        ;(globalThis as { e2ePrefix?: string }).e2ePrefix = previousPrefix
      }
    }
  })

  it('throws ProblemException(ERR_RATE_LIMITED) with Retry-After seconds when throttled', async () => {
    const guard = new AppThrottlerGuard(
      [{ name: 'default', ttl: 60_000, limit: 5 }],
      new RedisThrottlerStorage(null),
      new Reflector(),
      makeConfig(),
    )

    const throwThrottling = Reflect.get(guard, 'throwThrottlingException') as (
      ctx: ExecutionContext,
      detail: ThrottlerLimitDetail,
    ) => Promise<void>

    let caught: unknown
    try {
      await throwThrottling.call(guard, makeContext('login'), {
        limit: 5,
        ttl: 60_000,
        key: 'k',
        tracker: '127.0.0.1',
        totalHits: 6,
        timeToExpire: 48,
        isBlocked: true,
        timeToBlockExpire: 48,
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ProblemException)
    const problem = caught as ProblemException
    expect(problem.errorCode).toBe(ErrorCode.ERR_RATE_LIMITED)
    expect(problem.getStatus()).toBe(429)
    expect(problem.retryAfterSeconds).toBe(48)

    // Falls back to timeToExpire or minimum 1s when timeToBlockExpire is 0
    await expect(
      throwThrottling.call(guard, makeContext('login'), {
        limit: 5,
        ttl: 60_000,
        key: 'k',
        tracker: '127.0.0.1',
        totalHits: 6,
        timeToExpire: 0,
        isBlocked: true,
        timeToBlockExpire: 0,
      }),
    ).rejects.toMatchObject({
      errorCode: ErrorCode.ERR_RATE_LIMITED,
      retryAfterSeconds: 1,
    })
  })

  it('tracks req.ip with IPv6 normalization while ignoring spoofed req.ips entries (H2)', async () => {
    const guard = new AppThrottlerGuard(
      [{ name: 'default', ttl: 60_000, limit: 5 }],
      new RedisThrottlerStorage(null),
      new Reflector(),
      makeConfig(),
    )

    const getTracker = Reflect.get(guard, 'getTracker') as (
      req: Record<string, unknown>,
    ) => Promise<string>

    await expect(
      getTracker.call(guard, {
        ip: '198.51.100.42',
        ips: ['203.0.113.9', '10.0.0.1'],
      }),
    ).resolves.toBe('198.51.100.42')

    await expect(
      getTracker.call(guard, {
        ip: '::ffff:198.51.100.42',
      }),
    ).resolves.toBe('198.51.100.42')

    await expect(
      getTracker.call(guard, {
        ip: '2001:db8:1:2::abcd',
      }),
    ).resolves.toBe('2001:db8:1:2::/64')

    await expect(
      getTracker.call(guard, {
        socket: { remoteAddress: '192.0.2.10' },
      }),
    ).resolves.toBe('192.0.2.10')

    await expect(getTracker.call(guard, {})).resolves.toBe('unknown')
  })
})
