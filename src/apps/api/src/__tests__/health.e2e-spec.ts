import { Body, Controller, Module, Post } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { moneyAmountInputSchema } from '@workspace/contracts/common'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { AppModule } from '@/app/app.module.js'
import { DB_POOL_TOKEN } from '@/app/database/database.tokens.js'
import { REDIS_TOKEN } from '@/app/redis/redis.tokens.js'
import { configureApp } from '@/create-app.js'
import { Public } from '@/shared-kernel/infrastructure/decorators/public.decorator.js'

import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Redis } from 'ioredis'
import type { Pool } from 'pg'

const probeBodySchema = z.strictObject({
  amount: moneyAmountInputSchema,
})

@Public()
@Controller('scaffold-probe')
class ValidationProbeController {
  @Post()
  probe(@Body({ schema: probeBodySchema }) body: z.infer<typeof probeBodySchema>) {
    return { acceptedAmount: body.amount }
  }
}

@Module({
  imports: [AppModule],
  controllers: [ValidationProbeController],
})
class TestScaffoldModule {}

const expectedDbStatus = process.env['DATABASE_URL'] ? 'up' : 'unconfigured'
const expectedRedisStatus = process.env['REDIS_URL'] ? 'up' : 'unconfigured'
const hasFullInfra = Boolean(process.env['DATABASE_URL'] && process.env['REDIS_URL'])

describe('api scaffold smoke, readiness probes & adr 0009 verification', () => {
  let app: NestExpressApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TestScaffoldModule],
    }).compile()

    app = moduleRef.createNestApplication<NestExpressApplication>()
    configureApp(app)
    await app.init()
  })

  afterAll(async () => {
    if (app) {
      await app.close()
    }
  })

  it('serves GET /health liveness outside /api/v1 with X-Request-Id and dependency checks', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200)

    expect(res.headers['x-request-id']).toMatch(/^req_/u)
    expect(res.body.status).toBe('ok')
    expect(res.body.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/u)
    expect(res.body.checks.database).toBe(expectedDbStatus)
    expect(res.body.checks.redis).toBe(expectedRedisStatus)
  })

  it.runIf(hasFullInfra)(
    'serves 200 on GET /health/ready outside /api/v1 via @nestjs/terminus when infra is up',
    async () => {
      const res = await request(app.getHttpServer()).get('/health/ready').expect(200)

      expect(res.headers['x-request-id']).toMatch(/^req_/u)
      expect(res.body).toMatchObject({
        status: 'ok',
        info: {
          database: { status: 'up' },
          redis: { status: 'up' },
        },
        details: {
          database: { status: 'up' },
          redis: { status: 'up' },
        },
      })
    },
  )

  it.runIf(!hasFullInfra)(
    'serves 503 on GET /health/ready outside /api/v1 when infra is unconfigured',
    async () => {
      const res = await request(app.getHttpServer()).get('/health/ready').expect(503)

      expect(res.headers['x-request-id']).toMatch(/^req_/u)
      expect(res.body.status).toBe('error')
    },
  )

  it('formats unknown routes as RFC 9457 404 ERR_NOT_FOUND', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/nonexistent').expect(404)

    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toMatchObject({
      type: 'https://bank.sigma.local/problems/ERR_NOT_FOUND',
      title: 'Not Found',
      status: 404,
      instance: '/api/v1/nonexistent',
      errorCode: 'ERR_NOT_FOUND',
    })
    expect(res.body.requestId).toBe(res.headers['x-request-id'])
  })

  it('maps StandardSchemaValidationPipe failures to 422 ERR_VALIDATION_FAILED with RFC 6901 pointers', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/scaffold-probe')
      .send({ amount: '-50.999', extraForbiddenKey: true })
      .expect(422)

    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED')
    expect(Array.isArray(res.body.errors)).toBe(true)
    expect(res.body.errors.some((e: { pointer: string }) => e.pointer === '/amount')).toBe(true)
    expect(JSON.stringify(res.body.errors)).not.toContain('-50.999')
  })

  it('publishes /openapi.json in non-production with Zod .meta() descriptions and examples', async () => {
    const res = await request(app.getHttpServer()).get('/openapi.json').expect(200)

    expect(res.body.openapi).toBeDefined()
    expect(res.body.paths['/health']).toBeDefined()
    expect(res.body.paths['/health/ready']).toBeDefined()

    const healthSchema =
      res.body.paths['/health'].get.responses['200'].content['application/json'].schema
    const serialized = JSON.stringify(healthSchema)
    expect(serialized).toContain('Operational health check response payload.')
    expect(serialized).toContain('2026-12-10T18:30:00.000Z')

    const ready200Schema =
      res.body.paths['/health/ready'].get.responses['200'].content['application/json'].schema
    const ready503Schema =
      res.body.paths['/health/ready'].get.responses['503'].content['application/json'].schema
    expect(JSON.stringify(ready200Schema)).toContain(
      'Operational readiness probe response payload.',
    )
    expect(JSON.stringify(ready503Schema)).toContain(
      'Operational readiness probe response payload.',
    )
  })
})

describe('readiness probe fail-closed 503 behavior (@nestjs/terminus, F12)', () => {
  it('returns 503 on GET /health/ready when PostgreSQL is unconfigured or down', async () => {
    const unconfiguredRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DB_POOL_TOKEN)
      .useValue(null)
      .compile()

    const unconfiguredApp = unconfiguredRef.createNestApplication<NestExpressApplication>()
    configureApp(unconfiguredApp)
    await unconfiguredApp.init()

    try {
      const res = await request(unconfiguredApp.getHttpServer()).get('/health/ready').expect(503)

      expect(res.headers['x-request-id']).toMatch(/^req_/u)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.body).toMatchObject({
        status: 'error',
        error: {
          database: { status: 'down', reason: 'unconfigured' },
        },
      })
      // Liveness stays 200 even when readiness is 503
      await request(unconfiguredApp.getHttpServer()).get('/health').expect(200)
    } finally {
      await unconfiguredApp.close()
    }

    const failingPool = {
      query: vi.fn().mockRejectedValue(new Error('pg failure: internal_secret')),
      end: vi.fn().mockResolvedValue(undefined),
    } as unknown as Pool

    const downRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DB_POOL_TOKEN)
      .useValue(failingPool)
      .compile()

    const downApp = downRef.createNestApplication<NestExpressApplication>()
    configureApp(downApp)
    await downApp.init()

    try {
      const res = await request(downApp.getHttpServer()).get('/health/ready').expect(503)

      expect(res.body).toMatchObject({
        status: 'error',
        error: {
          database: { status: 'down', reason: 'unreachable' },
        },
      })
      expect(JSON.stringify(res.body)).not.toContain('internal_secret')
    } finally {
      await downApp.close()
    }
  })

  it('returns 503 on GET /health/ready when Redis is unconfigured or down', async () => {
    const unconfiguredRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(REDIS_TOKEN)
      .useValue(null)
      .compile()

    const unconfiguredApp = unconfiguredRef.createNestApplication<NestExpressApplication>()
    configureApp(unconfiguredApp)
    await unconfiguredApp.init()

    try {
      const res = await request(unconfiguredApp.getHttpServer()).get('/health/ready').expect(503)

      expect(res.headers['x-request-id']).toMatch(/^req_/u)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.body).toMatchObject({
        status: 'error',
        error: {
          redis: { status: 'down', reason: 'unconfigured' },
        },
      })
    } finally {
      await unconfiguredApp.close()
    }

    const failingRedis = {
      status: 'ready',
      ping: vi.fn().mockRejectedValue(new Error('redis down: internal_password')),
      disconnect: vi.fn(),
    } as unknown as Redis

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(REDIS_TOKEN)
      .useValue(failingRedis)
      .compile()

    const degradedApp = moduleRef.createNestApplication<NestExpressApplication>()
    configureApp(degradedApp)
    await degradedApp.init()

    try {
      const res = await request(degradedApp.getHttpServer()).get('/health/ready').expect(503)

      expect(res.headers['x-request-id']).toMatch(/^req_/u)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.body).toMatchObject({
        status: 'error',
        error: {
          redis: { status: 'down', reason: 'unreachable' },
        },
      })
      expect(JSON.stringify(res.body)).not.toContain('internal_password')
    } finally {
      await degradedApp.close()
    }
  })

  it('re-verifies database role on GET /health/ready after transient startup outage and rejects privileged recovery (H1)', async () => {
    let reachable = false
    let roleFacts = {
      sessionUser: 'sigma_app_login',
      currentUser: 'sigma_app_login',
      superuser: false,
      createRole: false,
      createDb: false,
      replication: false,
      bypassRls: false,
      memberOf: ['sigma_app'],
      ownedObjects: [],
    }

    const recoverablePool = {
      query: vi.fn(async (sql: string) => {
        if (!reachable) {
          throw new Error('connect ECONNREFUSED 127.0.0.1:5432')
        }
        if (sql.includes('FROM pg_roles')) {
          return { rows: [roleFacts] }
        }
        return { rows: [{ '?column?': 1 }] }
      }),
      end: vi.fn().mockResolvedValue(undefined),
    } as unknown as Pool

    const recoveringRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DB_POOL_TOKEN)
      .useValue(recoverablePool)
      .compile()

    const recoveringApp = recoveringRef.createNestApplication<NestExpressApplication>()
    configureApp(recoveringApp)
    await recoveringApp.init()

    try {
      // Unreachable at startup -> /health/ready stays 503
      const downRes = await request(recoveringApp.getHttpServer()).get('/health/ready').expect(503)
      expect(downRes.body).toMatchObject({
        status: 'error',
        error: { database: { status: 'down', reason: 'unreachable' } },
      })

      // DB comes up as valid least-privilege sigma_app_login -> /health/ready verifies role and turns 200
      reachable = true
      const upRes = await request(recoveringApp.getHttpServer()).get('/health/ready').expect(200)
      expect(upRes.body).toMatchObject({
        status: 'ok',
        info: { database: { status: 'up' } },
      })
    } finally {
      await recoveringApp.close()
    }

    // Second scenario: DB is unreachable at startup and recovers as a privileged superuser
    reachable = false
    roleFacts = {
      ...roleFacts,
      sessionUser: 'sigma',
      currentUser: 'sigma',
      superuser: true,
    }
    const privilegedPool = {
      query: vi.fn(async (sql: string) => {
        if (!reachable) {
          throw new Error('connect ECONNREFUSED 127.0.0.1:5432')
        }
        if (sql.includes('FROM pg_roles')) {
          return { rows: [roleFacts] }
        }
        return { rows: [{ '?column?': 1 }] }
      }),
      end: vi.fn().mockResolvedValue(undefined),
    } as unknown as Pool

    const privilegedRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DB_POOL_TOKEN)
      .useValue(privilegedPool)
      .compile()

    const privilegedApp = privilegedRef.createNestApplication<NestExpressApplication>()
    configureApp(privilegedApp)
    await privilegedApp.init()

    try {
      reachable = true
      const res = await request(privilegedApp.getHttpServer()).get('/health/ready').expect(503)
      expect(res.body).toMatchObject({
        status: 'error',
        error: { database: { status: 'down', reason: 'unreachable' } },
      })
      expect(JSON.stringify(res.body)).not.toContain('superuser')

      const poolFromDi = privilegedRef.get<Pool>(DB_POOL_TOKEN)
      await expect(poolFromDi.query('SELECT 1')).rejects.toThrowError(/superuser/u)
    } finally {
      await privilegedApp.close()
    }
  })
})
