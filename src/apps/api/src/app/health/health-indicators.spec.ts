import { createMock } from '@golevelup/ts-vitest'
import { Logger, ServiceUnavailableException } from '@nestjs/common'
import { HealthIndicatorService } from '@nestjs/terminus'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { PostgresHealthIndicator } from './postgres.health.js'
import { RedisHealthIndicator } from './redis.health.js'
import { TerminusHealthExceptionFilter } from './terminus-health-exception.filter.js'

import type { ArgumentsHost } from '@nestjs/common'
import type { Redis } from 'ioredis'
import type { ClsService } from 'nestjs-cls'
import type { Pool } from 'pg'

describe('postgres health indicator (@nestjs/terminus, F12)', () => {
  it('reports up when SELECT 1 succeeds', async () => {
    const pool = {
      query: vi.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }),
    } as unknown as Pool
    const indicator = new PostgresHealthIndicator(new HealthIndicatorService(), pool)

    const result = await indicator.isHealthy('database')

    expect(result).toEqual({ database: { status: 'up' } })
    expect(pool.query).toHaveBeenCalledWith('SELECT 1')
  })

  it('reports down with reason unconfigured when pool is null', async () => {
    const indicator = new PostgresHealthIndicator(new HealthIndicatorService(), null)

    const result = await indicator.isHealthy('database')

    expect(result).toEqual({ database: { status: 'down', reason: 'unconfigured' } })
  })

  it('reports down without leaking connection details when SELECT 1 fails', async () => {
    const pool = {
      query: vi
        .fn()
        .mockRejectedValue(new Error('password authentication failed for sigma_app_login')),
    } as unknown as Pool
    const indicator = new PostgresHealthIndicator(new HealthIndicatorService(), pool)

    const result = await indicator.isHealthy('database')

    expect(result).toEqual({ database: { status: 'down', reason: 'unreachable' } })
    expect(JSON.stringify(result)).not.toContain('sigma_app_login')
    expect(JSON.stringify(result)).not.toContain('password')
  })
})

describe('redis health indicator (@nestjs/terminus, F12)', () => {
  it('connects lazily when status is wait and reports up on PONG', async () => {
    const connect = vi.fn().mockResolvedValue(undefined)
    const ping = vi.fn().mockResolvedValue('PONG')
    const redis = { status: 'wait', connect, ping } as unknown as Redis
    const indicator = new RedisHealthIndicator(new HealthIndicatorService(), redis)

    const result = await indicator.isHealthy('redis')

    expect(connect).toHaveBeenCalledOnce()
    expect(ping).toHaveBeenCalledOnce()
    expect(result).toEqual({ redis: { status: 'up' } })
  })

  it('skips connect when already ready and reports up on PONG', async () => {
    const connect = vi.fn()
    const ping = vi.fn().mockResolvedValue('PONG')
    const redis = { status: 'ready', connect, ping } as unknown as Redis
    const indicator = new RedisHealthIndicator(new HealthIndicatorService(), redis)

    const result = await indicator.isHealthy('redis')

    expect(connect).not.toHaveBeenCalled()
    expect(result).toEqual({ redis: { status: 'up' } })
  })

  it('reports down with reason unconfigured when client is null', async () => {
    const indicator = new RedisHealthIndicator(new HealthIndicatorService(), null)

    const result = await indicator.isHealthy('redis')

    expect(result).toEqual({ redis: { status: 'down', reason: 'unconfigured' } })
  })

  it('reports down when PING returns an unexpected payload', async () => {
    const redis = { status: 'ready', ping: vi.fn().mockResolvedValue('NOPE') } as unknown as Redis
    const indicator = new RedisHealthIndicator(new HealthIndicatorService(), redis)

    const result = await indicator.isHealthy('redis')

    expect(result).toEqual({ redis: { status: 'down', reason: 'unexpected_response' } })
  })

  it('reports down without leaking socket details when PING rejects', async () => {
    const redis = {
      status: 'ready',
      ping: vi.fn().mockRejectedValue(new Error('ECONNREFUSED 10.0.0.5:6379 auth=secret')),
    } as unknown as Redis
    const indicator = new RedisHealthIndicator(new HealthIndicatorService(), redis)

    const result = await indicator.isHealthy('redis')

    expect(result).toEqual({ redis: { status: 'down', reason: 'unreachable' } })
    expect(JSON.stringify(result)).not.toContain('10.0.0.5')
    expect(JSON.stringify(result)).not.toContain('secret')
  })
})

describe('terminus health exception filter (F12)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('preserves 503 payload with X-Request-Id and Cache-Control: no-store', () => {
    const cls = createMock<ClsService>({ getId: () => 'req_ready_503' })
    const filter = new TerminusHealthExceptionFilter(cls)
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    const headers: Record<string, string> = {}
    let statusCode = 0
    let body: unknown
    const response = {
      setHeader: vi.fn((k: string, v: string) => {
        headers[k] = v
      }),
      status: vi.fn((code: number) => {
        statusCode = code
        return response
      }),
      json: vi.fn((payload: unknown) => {
        body = payload
        return response
      }),
    }
    const host = createMock<ArgumentsHost>({
      switchToHttp: () => ({
        getRequest: () => ({ method: 'GET', originalUrl: '/health/ready?probe=1', headers: {} }),
        getResponse: () => response,
        getNext: () => vi.fn(),
      }),
    })

    const terminusPayload = {
      status: 'error',
      info: {},
      error: { database: { status: 'down', reason: 'unconfigured' } },
      details: { database: { status: 'down', reason: 'unconfigured' } },
    }
    filter.catch(new ServiceUnavailableException(terminusPayload), host)

    expect(statusCode).toBe(503)
    expect(headers['X-Request-Id']).toBe('req_ready_503')
    expect(headers['Cache-Control']).toBe('no-store')
    expect(body).toEqual(terminusPayload)
    expect(warnSpy).toHaveBeenCalledOnce()
  })
})
