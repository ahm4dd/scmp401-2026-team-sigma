import { createMock } from '@golevelup/ts-vitest'
import { HttpCode } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { firstValueFrom, of, throwError } from 'rxjs'
import { describe, expect, it, vi } from 'vitest'

import { ProblemException } from '@/app/errors/problem-exception.js'
import {
  extractIdempotencyContext,
  IDEMPOTENCY_CLS_KEY,
} from '@/app/http/idempotency-header.helper.js'
import { RedisIdempotencyCacheAdapter } from '@/app/idempotency/redis-idempotency-cache.adapter.js'
import { IdempotencyInterceptor } from '@/app/interceptors/idempotency.interceptor.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Idempotent } from '@/shared-kernel/infrastructure/decorators/idempotent.decorator.js'

import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdempotencyLookupPort } from '@/shared-kernel/application/ports/idempotency-lookup.port.js'
import type { CallHandler, ExecutionContext } from '@nestjs/common'
import type { ClsService } from 'nestjs-cls'

const USER_ID = '11111111-1111-4111-8111-111111111111'
const IDEM_KEY = '22222222-2222-4222-8222-222222222222'
const NOW = new Date('2026-12-12T05:00:00.000Z')
const EXPIRES_AT = new Date('2026-12-13T05:00:00.000Z')

class ProbeController {
  @Idempotent()
  @HttpCode(201)
  deposit(): void {}

  readOnly(): void {}
}

function makeResponse() {
  const headers = new Map<string, string>()
  const state = { statusCode: 200 }
  const res = {
    get statusCode() {
      return state.statusCode
    },
    set statusCode(code: number) {
      state.statusCode = code
    },
    setHeader: vi.fn((name: string, value: string) => {
      headers.set(name, value)
    }),
    getHeader: vi.fn((name: string) => headers.get(name)),
    status: vi.fn((code: number) => {
      state.statusCode = code
      return res
    }),
  }
  return { res, headers, state }
}

function makeExecutionContext(
  handlerName: 'deposit' | 'readOnly',
  overrides: {
    headers?: Record<string, string>
    body?: unknown
    user?: { userId: string; role: string } | undefined
  } = {},
) {
  const instance = new ProbeController()
  const { res, headers, state } = makeResponse()
  const req = {
    headers: overrides.headers ?? { 'x-idempotency-key': IDEM_KEY },
    method: 'POST',
    path: '/api/v1/accounts/acc-1/deposits',
    body: overrides.body ?? { amount: '100.00' },
    user: 'user' in overrides ? overrides.user : { userId: USER_ID, role: Role.CUSTOMER },
  }
  const ctx = {
    getClass: () => ProbeController,
    getHandler: () => instance[handlerName],
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => res,
    }),
  } as unknown as ExecutionContext
  return { ctx, req, res, headers, state }
}

function makeInterceptor() {
  const clsStore = new Map<string, unknown>()
  const cls = {
    set: vi.fn((k: string, v: unknown) => {
      clsStore.set(k, v)
    }),
    get: vi.fn((k: string) => clsStore.get(k)),
  } as unknown as ClsService

  const lookup = createMock<IdempotencyLookupPort>()
  lookup.findActiveRecordOutsideTx.mockResolvedValue({ found: false })

  const cache = createMock<RedisIdempotencyCacheAdapter>()
  cache.get.mockResolvedValue({ found: false })
  cache.set.mockResolvedValue(undefined)

  const clock: ClockPort = { now: () => NOW }

  const interceptor = new IdempotencyInterceptor(new Reflector(), cls, lookup, cache, clock)
  return { interceptor, cls, clsStore, lookup, cache }
}

describe('idempotency interceptor (ADR 0004)', () => {
  it('passes through routes without @Idempotent() metadata untouched', async () => {
    const { interceptor, lookup, cache } = makeInterceptor()
    const { ctx } = makeExecutionContext('readOnly', { headers: {} })
    const next: CallHandler = { handle: () => of({ ok: true }) }

    const obs = await interceptor.intercept(ctx, next)
    await expect(firstValueFrom(obs)).resolves.toEqual({ ok: true })
    expect(cache.get).not.toHaveBeenCalled()
    expect(lookup.findActiveRecordOutsideTx).not.toHaveBeenCalled()
  })

  it('rejects missing or non-UUIDv4 X-Idempotency-Key with 400 ERR_IDEMPOTENCY_KEY_INVALID', async () => {
    const { interceptor } = makeInterceptor()
    const { ctx } = makeExecutionContext('deposit', { headers: { 'x-idempotency-key': 'bad-key' } })
    const next: CallHandler = { handle: vi.fn(() => of({})) }

    await expect(interceptor.intercept(ctx, next)).rejects.toMatchObject({
      errorCode: ErrorCode.ERR_IDEMPOTENCY_KEY_INVALID,
    })
    expect(next.handle).not.toHaveBeenCalled()
  })

  it('replays from Redis cache on same hash and rejects 409 on payload mismatch', async () => {
    const { interceptor, cache, lookup } = makeInterceptor()
    const { ctx, req, headers, state } = makeExecutionContext('deposit', {
      body: { amount: '100.00', referenceNote: 'a' },
    })
    const expectedHash = extractIdempotencyContext(req as never, USER_ID, req.body).requestHash

    cache.get.mockResolvedValueOnce({
      found: true,
      requestHash: expectedHash,
      responseStatus: 201,
      responseBody: { transactionId: 'cached-tx-1' },
      expiresAt: EXPIRES_AT,
    })
    const next: CallHandler = { handle: vi.fn(() => of({})) }

    const obs = await interceptor.intercept(ctx, next)
    await expect(firstValueFrom(obs)).resolves.toEqual({ transactionId: 'cached-tx-1' })
    expect(next.handle).not.toHaveBeenCalled()
    expect(lookup.findActiveRecordOutsideTx).not.toHaveBeenCalled()
    expect(headers.get('Idempotent-Replayed')).toBe('true')
    expect(headers.get('Cache-Control')).toBe('no-store')
    expect(state.statusCode).toBe(201)

    // Payload mismatch against cached record -> 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH
    const mismatchCtx = makeExecutionContext('deposit', { body: { amount: '200.00' } }).ctx
    cache.get.mockResolvedValueOnce({
      found: true,
      requestHash: expectedHash,
      responseStatus: 201,
      responseBody: { transactionId: 'cached-tx-1' },
      expiresAt: EXPIRES_AT,
    })

    let caught: unknown
    try {
      await interceptor.intercept(mismatchCtx, next)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ProblemException)
    expect((caught as ProblemException).errorCode).toBe(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
  })

  it('falls back to Postgres lookup on cache miss and warms Redis cache', async () => {
    const { interceptor, cache, lookup } = makeInterceptor()
    const { ctx, req, headers } = makeExecutionContext('deposit', {
      body: { amount: '50.00' },
    })
    const expectedHash = extractIdempotencyContext(req as never, USER_ID, req.body).requestHash

    lookup.findActiveRecordOutsideTx.mockResolvedValueOnce({
      found: true,
      requestHash: expectedHash,
      responseStatus: 201,
      responseBody: { transactionId: 'db-tx-1' },
      expiresAt: EXPIRES_AT,
    })

    const next: CallHandler = { handle: vi.fn(() => of({})) }
    const obs = await interceptor.intercept(ctx, next)
    await expect(firstValueFrom(obs)).resolves.toEqual({ transactionId: 'db-tx-1' })
    expect(next.handle).not.toHaveBeenCalled()
    expect(headers.get('Idempotent-Replayed')).toBe('true')
    expect(cache.set).toHaveBeenCalledWith(
      {
        userId: USER_ID,
        method: 'POST',
        path: '/api/v1/accounts/acc-1/deposits',
        idempotencyKey: IDEM_KEY,
      },
      expect.objectContaining({
        requestHash: expectedHash,
        responseStatus: 201,
        responseBody: { transactionId: 'db-tx-1' },
      }),
      NOW,
    )
  })

  it('stores CLS context and caches fresh 201 committed response in Redis post-handler', async () => {
    const { interceptor, cache, clsStore } = makeInterceptor()
    const { ctx } = makeExecutionContext('deposit', {
      body: { amount: '50.00', referenceNote: '  note  ' },
    })
    const next: CallHandler = { handle: () => of({ transactionId: 'fresh-1' }) }

    const obs = await interceptor.intercept(ctx, next)
    await expect(firstValueFrom(obs)).resolves.toEqual({ transactionId: 'fresh-1' })

    expect(clsStore.get(IDEMPOTENCY_CLS_KEY)).toBeDefined()
    expect(cache.set).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: IDEM_KEY }),
      {
        requestHash: expect.stringMatching(/^[0-9a-f]{64}$/u),
        responseStatus: 201,
        responseBody: { transactionId: 'fresh-1' },
        expiresAt: EXPIRES_AT,
      },
      NOW,
    )
  })

  it('does not cache failed executions and recovers concurrent ERR_TX_ROLLBACK via DB lookup', async () => {
    const { interceptor, cache, lookup } = makeInterceptor()
    const { ctx, req, headers, state } = makeExecutionContext('deposit', {
      body: { amount: '99.00' },
    })
    const expectedHash = extractIdempotencyContext(req as never, USER_ID, req.body).requestHash

    // Business error (not ERR_TX_ROLLBACK) is propagated without caching
    const businessFailNext: CallHandler = {
      handle: () => throwError(() => new DomainError(ErrorCode.ERR_INSUFFICIENT_FUNDS)),
    }
    const failObs = await interceptor.intercept(ctx, businessFailNext)
    await expect(firstValueFrom(failObs)).rejects.toMatchObject({
      code: ErrorCode.ERR_INSUFFICIENT_FUNDS,
    })
    expect(cache.set).not.toHaveBeenCalled()

    // Concurrent race producing ERR_TX_ROLLBACK recovers committed row and warms Redis
    lookup.findActiveRecordOutsideTx.mockResolvedValueOnce({ found: false }).mockResolvedValueOnce({
      found: true,
      requestHash: expectedHash,
      responseStatus: 201,
      responseBody: { transactionId: 'race-winner' },
      expiresAt: EXPIRES_AT,
    })

    const raceNext: CallHandler = {
      handle: () => throwError(() => new DomainError(ErrorCode.ERR_TX_ROLLBACK)),
    }
    const raceObs = await interceptor.intercept(ctx, raceNext)
    await expect(firstValueFrom(raceObs)).resolves.toEqual({ transactionId: 'race-winner' })
    expect(headers.get('Idempotent-Replayed')).toBe('true')
    expect(state.statusCode).toBe(201)
    expect(cache.set).toHaveBeenCalledTimes(1)
  })
})
