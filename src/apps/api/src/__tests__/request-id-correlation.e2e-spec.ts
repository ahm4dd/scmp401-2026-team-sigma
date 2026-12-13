import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Logger,
  Module,
  Post,
  UseGuards,
} from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { AppModule } from '@/app/app.module.js'
import { createLoggerParams } from '@/app/logger/logger.config.js'
import { configureApp } from '@/create-app.js'
import { Public } from '@/shared-kernel/infrastructure/decorators/public.decorator.js'

import type { CanActivate } from '@nestjs/common'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { DestinationStream } from 'pino'

/**
 * Issue #75 / Rule 02: the X-Request-Id response header, the RFC 9457 `requestId`
 * and every log line of a request carry one value, resolved once into CLS.
 *
 * pino writes synchronously to this in-memory destination; tests wait for a
 * matching line through a promise (no sleeps, no timers).
 */
type LogLine = Record<string, unknown> & {
  readonly msg?: string
  readonly requestId?: string
  readonly req?: { readonly id?: unknown; readonly url?: string }
  readonly responseTime?: number
}

class LogCapture implements DestinationStream {
  #lines: LogLine[] = []
  #waiters: { predicate: (line: LogLine) => boolean; resolve: (line: LogLine) => void }[] = []

  write(chunk: string): void {
    for (const raw of chunk.split('\n')) {
      if (raw.trim().length === 0) {
        continue
      }
      const line = JSON.parse(raw) as LogLine
      this.#lines.push(line)
      this.#waiters = this.#waiters.filter((waiter) => {
        if (waiter.predicate(line)) {
          waiter.resolve(line)
          return false
        }
        return true
      })
    }
  }

  reset(): void {
    this.#lines = []
  }

  lines(): readonly LogLine[] {
    return this.#lines
  }

  waitFor(predicate: (line: LogLine) => boolean): Promise<LogLine> {
    const existing = this.#lines.find(predicate)
    if (existing) {
      return Promise.resolve(existing)
    }
    return new Promise((resolve) => {
      this.#waiters.push({ predicate, resolve })
    })
  }

  /** The ProblemDetailsFilter line for a path. */
  filterLine(path: string): Promise<LogLine> {
    return this.waitFor(
      (line) => line['context'] === 'ProblemDetailsFilter' && line.req?.url === path,
    )
  }

  /** The pino-http "request completed" / "request errored" line for a path. */
  accessLine(path: string): Promise<LogLine> {
    return this.waitFor((line) => line.req?.url === path && typeof line.responseTime === 'number')
  }
}

const probeBodySchema = z.strictObject({ name: z.string().min(1) })

class DenyGuard implements CanActivate {
  canActivate(): boolean {
    throw new ForbiddenException()
  }
}

@Public()
@Controller('correlation-probe')
class CorrelationProbeController {
  readonly #logger = new Logger(CorrelationProbeController.name)

  @Get('ok')
  ok(): { ok: true } {
    this.#logger.log('probe handler reached')
    return { ok: true }
  }

  @Post('validate')
  validate(@Body({ schema: probeBodySchema }) body: z.infer<typeof probeBodySchema>) {
    return { name: body.name }
  }

  @Get('guarded')
  @UseGuards(DenyGuard)
  guarded(): { ok: true } {
    return { ok: true }
  }

  @Get('boom')
  boom(): never {
    throw new Error('unexpected failure with internal detail')
  }
}

@Module({
  imports: [AppModule],
  controllers: [CorrelationProbeController],
})
class CorrelationTestModule {}

const VALID_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/u

describe('request id correlation (Rule 02, issue #75)', () => {
  const capture = new LogCapture()
  let app: NestExpressApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CorrelationTestModule],
    })
      .overrideProvider(PARAMS_PROVIDER_TOKEN)
      .useValue(createLoggerParams('info', 'development', capture))
      .compile()

    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true })
    configureApp(app)
    await app.init()
  })

  beforeEach(() => {
    capture.reset()
  })

  afterAll(async () => {
    await app.close()
  })

  function expectEveryRequestLineToCarry(path: string, requestId: string): void {
    const requestLines = capture.lines().filter((line) => line.req?.url === path)
    expect(requestLines.length).toBeGreaterThan(0)
    for (const line of requestLines) {
      expect(line.requestId).toBe(requestId)
      expect(line.req?.id).toBe(requestId)
    }
  }

  it('uses one generated id for the header, the access log and in-handler logs on success', async () => {
    const path = '/api/v1/correlation-probe/ok'

    const res = await request(app.getHttpServer()).get(path).expect(200)

    const requestId = res.headers['x-request-id'] as string
    expect(requestId).toMatch(/^req_/u)
    expect(requestId).toMatch(VALID_ID_PATTERN)
    const access = await capture.accessLine(path)
    expect(access.requestId).toBe(requestId)
    const handlerLine = await capture.waitFor((line) => line.msg === 'probe handler reached')
    expect(handlerLine.requestId).toBe(requestId)
    expectEveryRequestLineToCarry(path, requestId)
  })

  it('uses one id for /health, which lives outside the /api/v1 prefix', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200)

    const requestId = res.headers['x-request-id'] as string
    const access = await capture.accessLine('/health')
    expect(access.requestId).toBe(requestId)
    expect(access.req?.id).toBe(requestId)
    expectEveryRequestLineToCarry('/health', requestId)
  })

  it('sets a valid X-Request-Id on paths outside Nest routing (/openapi.json, unprefixed 404)', async () => {
    const docs = await request(app.getHttpServer())
      .get('/openapi.json')
      .set('X-Request-Id', 'd'.repeat(65))
      .expect(200)
    expect(docs.headers['x-request-id']).toMatch(/^req_/u)

    const missing = await request(app.getHttpServer()).get('/not-under-prefix').expect(404)
    expect(missing.headers['x-request-id']).toMatch(/^req_/u)
    // Express answers unprefixed unknown paths itself (HTML 404); the header is still set.
    expect(missing.headers['x-request-id']).toMatch(VALID_ID_PATTERN)
  })

  const send = {
    get: (path: string) => request(app.getHttpServer()).get(path),
    post: (path: string) => request(app.getHttpServer()).post(path).send({ unexpected: true }),
  } as const

  it.each([
    ['422 validation (pipe)', 'post', '/api/v1/correlation-probe/validate', 422],
    ['403 guard rejection', 'get', '/api/v1/correlation-probe/guarded', 403],
    ['404 unknown route', 'get', '/api/v1/correlation-probe/missing', 404],
    ['500 unhandled error', 'get', '/api/v1/correlation-probe/boom', 500],
  ] as const)(
    'header == problem requestId == every log line on %s',
    async (_label, method, path, status) => {
      const res = await send[method](path).expect(status)

      const requestId = res.headers['x-request-id'] as string
      expect(requestId).toMatch(/^req_/u)
      expect(res.headers['content-type']).toContain('application/problem+json')
      expect(res.body.requestId).toBe(requestId)
      const access = await capture.accessLine(path)
      expect(access.requestId).toBe(requestId)
      const filterLine = await capture.filterLine(path)
      expect(filterLine.requestId).toBe(requestId)
      expectEveryRequestLineToCarry(path, requestId)
    },
  )

  it('keeps header == problem requestId == filter log line when body parsing fails before routing', async () => {
    const path = '/api/v1/correlation-probe/validate'

    const res = await request(app.getHttpServer())
      .post(path)
      .set('Content-Type', 'application/json')
      .send('{"name":')

    const requestId = res.headers['x-request-id'] as string
    expect(requestId).toMatch(/^req_/u)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body.requestId).toBe(requestId)
    const filterLine = await capture.waitFor((line) => line['context'] === 'ProblemDetailsFilter')
    expect(filterLine.requestId).toBe(requestId)
  })

  it('replaces an oversized client X-Request-Id even when body parsing fails before routing', async () => {
    const path = '/api/v1/correlation-probe/validate'
    const oversized = 'o'.repeat(100)

    const res = await request(app.getHttpServer())
      .post(path)
      .set('X-Request-Id', oversized)
      .set('Content-Type', 'application/json')
      .send('{"name":')

    const requestId = res.headers['x-request-id'] as string
    expect(requestId).not.toBe(oversized)
    expect(requestId).toMatch(/^req_/u)
    expect(requestId.length).toBeLessThanOrEqual(64)
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.body.requestId).toBe(requestId)
    expect(JSON.stringify(res.body)).not.toContain(oversized)
    const filterLine = await capture.waitFor((line) => line['context'] === 'ProblemDetailsFilter')
    expect(filterLine.requestId).toBe(requestId)
  })

  it('propagates a valid client X-Request-Id to header, access log and handler logs on success', async () => {
    const clientId = 'client-ok.01:ab_CD'
    const path = '/api/v1/correlation-probe/ok'

    const res = await request(app.getHttpServer())
      .get(path)
      .set('X-Request-Id', clientId)
      .expect(200)

    expect(res.headers['x-request-id']).toBe(clientId)
    const access = await capture.accessLine(path)
    expect(access.requestId).toBe(clientId)
    expect(access.req?.id).toBe(clientId)
    expect(access).not.toHaveProperty('rejectedClientRequestId')
    const handlerLine = await capture.waitFor((line) => line.msg === 'probe handler reached')
    expect(handlerLine.requestId).toBe(clientId)
    expectEveryRequestLineToCarry(path, clientId)
  })

  it('propagates a valid client X-Request-Id to header, body and logs on error', async () => {
    const clientId = 'client-trace.01:ab_CD'
    const path = '/api/v1/correlation-probe/missing'

    const res = await request(app.getHttpServer())
      .get(path)
      .set('X-Request-Id', clientId)
      .expect(404)

    expect(res.headers['x-request-id']).toBe(clientId)
    expect(res.body.requestId).toBe(clientId)
    const access = await capture.accessLine(path)
    expect(access.requestId).toBe(clientId)
    expect(access).not.toHaveProperty('rejectedClientRequestId')
    expectEveryRequestLineToCarry(path, clientId)
  })

  it('accepts a client id of exactly 64 characters across header and logs', async () => {
    const clientId = 'a'.repeat(64)

    const res = await request(app.getHttpServer())
      .get('/health')
      .set('X-Request-Id', clientId)
      .expect(200)

    expect(res.headers['x-request-id']).toBe(clientId)
    const access = await capture.accessLine('/health')
    expect(access.requestId).toBe(clientId)
    expect(access.req?.id).toBe(clientId)
    expect(access).not.toHaveProperty('rejectedClientRequestId')
  })

  it('replaces an oversized client X-Request-Id everywhere on success', async () => {
    const path = '/api/v1/correlation-probe/ok'
    const oversized = 's'.repeat(128)

    const res = await request(app.getHttpServer())
      .get(path)
      .set('X-Request-Id', oversized)
      .expect(200)

    const requestId = res.headers['x-request-id'] as string
    expect(requestId).not.toBe(oversized)
    expect(requestId).toMatch(/^req_/u)
    expect(requestId.length).toBeLessThanOrEqual(64)
    const access = await capture.accessLine(path)
    expect(access.requestId).toBe(requestId)
    expect(access.req?.id).toBe(requestId)
    expect(access['rejectedClientRequestId']).toBe(oversized.slice(0, 64))
    const handlerLine = await capture.waitFor((line) => line.msg === 'probe handler reached')
    expect(handlerLine.requestId).toBe(requestId)
    expectEveryRequestLineToCarry(path, requestId)
  })

  it.each([
    ['65 characters', 'b'.repeat(65)],
    ['300 characters', 'c'.repeat(300)],
    ['forbidden characters', 'req<script>'],
    ['embedded spaces', 'req id with spaces'],
  ])(
    'replaces a client X-Request-Id with %s by a generated id everywhere',
    async (_label, clientId) => {
      const path = '/api/v1/correlation-probe/boom'

      const res = await request(app.getHttpServer())
        .get(path)
        .set('X-Request-Id', clientId)
        .expect(500)

      const requestId = res.headers['x-request-id'] as string
      expect(requestId).not.toBe(clientId)
      expect(requestId).toMatch(/^req_/u)
      expect(requestId.length).toBeLessThanOrEqual(64)
      expect(res.body.requestId).toBe(requestId)
      expect(JSON.stringify(res.body)).not.toContain(clientId)
      const access = await capture.accessLine(path)
      expect(access.requestId).toBe(requestId)
      expect(access['rejectedClientRequestId']).toBe(clientId.slice(0, 64))
      expectEveryRequestLineToCarry(path, requestId)
    },
  )

  it.each([
    ['an empty value', ''],
    ['whitespace only', '   '],
  ])(
    'replaces a client X-Request-Id with %s by a generated id everywhere',
    async (_l, clientId) => {
      const path = '/api/v1/correlation-probe/boom'

      const res = await request(app.getHttpServer())
        .get(path)
        .set('X-Request-Id', clientId)
        .expect(500)

      const requestId = res.headers['x-request-id'] as string
      expect(requestId).toMatch(/^req_/u)
      expect(requestId.length).toBeLessThanOrEqual(64)
      expect(res.body.requestId).toBe(requestId)
      const access = await capture.accessLine(path)
      expect(access.requestId).toBe(requestId)
      expect(access['rejectedClientRequestId']).toBe('')
      expectEveryRequestLineToCarry(path, requestId)
    },
  )

  it('does not log request bodies', async () => {
    const path = '/api/v1/correlation-probe/validate'

    await request(app.getHttpServer())
      .post(path)
      .send({ name: 'sensitive-body-marker' })
      .expect(201)

    await capture.accessLine(path)
    expect(JSON.stringify(capture.lines())).not.toContain('sensitive-body-marker')
  })
})
