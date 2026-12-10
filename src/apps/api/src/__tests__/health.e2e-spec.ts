import { Body, Controller, Module, Post } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { moneyAmountInputSchema } from '@workspace/contracts/common'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { AppModule } from '@/app/app.module.js'
import { configureApp } from '@/create-app.js'

import type { NestExpressApplication } from '@nestjs/platform-express'

const probeBodySchema = z.strictObject({
  amount: moneyAmountInputSchema,
})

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

describe('api scaffold smoke & adr 0009 verification', () => {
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

  it('serves GET /health outside /api/v1 with X-Request-Id and dependency checks', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200)

    expect(res.headers['x-request-id']).toMatch(/^req_/u)
    expect(res.body.status).toBe('ok')
    expect(res.body.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/u)
    expect(res.body.checks.database).toBe(expectedDbStatus)
    expect(res.body.checks.redis).toBe(expectedRedisStatus)
  })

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

    const healthSchema =
      res.body.paths['/health'].get.responses['200'].content['application/json'].schema
    const serialized = JSON.stringify(healthSchema)
    expect(serialized).toContain('Operational health check response payload.')
    expect(serialized).toContain('2026-12-10T18:30:00.000Z')
  })
})
