import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  MethodNotAllowedException,
  Module,
  PayloadTooLargeException,
  Post,
  Res,
  UnauthorizedException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { AppModule } from '@/app/app.module.js'
import { ProblemException } from '@/app/errors/problem-exception.js'
import { createLoggerParams } from '@/app/logger/logger.config.js'
import { configureApp } from '@/create-app.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Public } from '@/shared-kernel/infrastructure/decorators/public.decorator.js'

import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Response } from 'express'
import type { DestinationStream } from 'pino'

type CapturedLog = Record<string, unknown> & {
  readonly level?: number
  readonly context?: string
  readonly msg?: string
  readonly requestId?: string
  readonly err?: unknown
}

class FilterLogCapture implements DestinationStream {
  #lines: CapturedLog[] = []

  write(chunk: string): void {
    for (const raw of chunk.split('\n')) {
      if (raw.trim().length === 0) {
        continue
      }
      this.#lines.push(JSON.parse(raw) as CapturedLog)
    }
  }

  reset(): void {
    this.#lines = []
  }

  filterLines(): readonly CapturedLog[] {
    return this.#lines.filter((line) => line.context === 'ProblemDetailsFilter')
  }
}

const echoSchema = z.strictObject({
  label: z.string().min(1),
})

@Public()
@Controller('problem-probe')
class ProblemProbeController {
  @Post('json')
  json(@Body({ schema: echoSchema }) body: z.infer<typeof echoSchema>) {
    return { label: body.label }
  }

  @Get('401')
  unauthorized(): never {
    throw new UnauthorizedException('raw_jwt_leak')
  }

  @Get('403-bare')
  forbiddenBare(): never {
    throw new ForbiddenException('raw_guard_leak')
  }

  @Get('403-resource')
  forbiddenResource(): never {
    throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
  }

  @Get('405')
  methodNotAllowed(@Res({ passthrough: true }) res: Response): never {
    res.setHeader('Allow', 'POST, HEAD')
    throw new MethodNotAllowedException('raw_method_leak')
  }

  @Get('409-bare')
  conflictBare(): never {
    throw new ConflictException('raw_conflict_leak')
  }

  @Get('409-concurrent')
  conflictConcurrent(): never {
    throw new DomainError(ErrorCode.ERR_CONCURRENT_TX_CONFLICT)
  }

  @Get('409-idempotency')
  conflictIdempotency(): never {
    throw new ProblemException(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
  }

  @Get('413')
  payloadTooLarge(): never {
    throw new PayloadTooLargeException('raw_limit_leak')
  }

  @Get('415')
  unsupportedMediaType(): never {
    throw new UnsupportedMediaTypeException('raw_media_leak')
  }

  @Get('422-bare')
  unprocessableBare(): never {
    throw new UnprocessableEntityException('raw_unprocessable_leak')
  }

  @Get('429')
  rateLimited(): never {
    throw new HttpException('ThrottlerException: Too Many Requests', 429)
  }

  @Get('500')
  internalError(): never {
    throw new Error(
      'SELECT password_hash FROM auth_schema.users WHERE url=postgres://sigma_app_login:db_secret@pg:5432/sigma_bank secret="top_secret" email=alice@bank.local',
    )
  }
}

@Module({
  imports: [AppModule],
  controllers: [ProblemProbeController],
})
class ProblemProbeModule {}

const PINO_WARN_LEVEL = 40
const PINO_ERROR_LEVEL = 50

describe('problem details filter HTTP E2E mapping & log levels (ADR 0002, F11, H3, M6)', () => {
  const capture = new FilterLogCapture()
  let app: NestExpressApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ProblemProbeModule],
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
    if (app) {
      await app.close()
    }
  })

  it('maps malformed JSON POST to 400 ERR_BAD_REQUEST at warn level without echoing input', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/problem-probe/json')
      .set('Content-Type', 'application/json')
      .send('{"label": "secret_malformed_token"')
      .expect(400)

    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toMatchObject({
      type: 'https://bank.sigma.local/problems/ERR_BAD_REQUEST',
      title: 'Bad Request',
      status: 400,
      instance: '/api/v1/problem-probe/json',
      errorCode: 'ERR_BAD_REQUEST',
      requestId: res.headers['x-request-id'],
    })
    expect(JSON.stringify(res.body)).not.toContain('secret_malformed_token')

    const logs = capture.filterLines()
    expect(logs).toHaveLength(1)
    expect(logs[0]?.level).toBe(PINO_WARN_LEVEL)
    expect(logs[0]?.err).toBeUndefined()
  })

  it('maps oversized JSON body (Express 413) to 413 ERR_PAYLOAD_TOO_LARGE at warn level', async () => {
    const oversizedPayload = JSON.stringify({ label: 'a'.repeat(150 * 1024) })

    const res = await request(app.getHttpServer())
      .post('/api/v1/problem-probe/json')
      .set('Content-Type', 'application/json')
      .send(oversizedPayload)
      .expect(413)

    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toMatchObject({
      type: 'https://bank.sigma.local/problems/ERR_PAYLOAD_TOO_LARGE',
      title: 'Payload Too Large',
      status: 413,
      errorCode: ErrorCode.ERR_PAYLOAD_TOO_LARGE,
    })

    const logs = capture.filterLines()
    expect(logs).toHaveLength(1)
    expect(logs[0]?.level).toBe(PINO_WARN_LEVEL)
  })

  it('maps unsupported Content-Encoding (Express 415) to 415 ERR_UNSUPPORTED_MEDIA_TYPE at warn level', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/problem-probe/json')
      .set('Content-Type', 'application/json')
      .set('Content-Encoding', 'unknown-codec')
      .send('{"label":"ok"}')
      .expect(415)

    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toMatchObject({
      type: 'https://bank.sigma.local/problems/ERR_UNSUPPORTED_MEDIA_TYPE',
      title: 'Unsupported Media Type',
      status: 415,
      errorCode: ErrorCode.ERR_UNSUPPORTED_MEDIA_TYPE,
    })

    const logs = capture.filterLines()
    expect(logs).toHaveLength(1)
    expect(logs[0]?.level).toBe(PINO_WARN_LEVEL)
  })

  it('preserves Allow response header on 405 ERR_METHOD_NOT_ALLOWED', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/problem-probe/405').expect(405)

    expect(res.headers['allow']).toBe('POST, HEAD')
    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.body).toMatchObject({
      type: 'https://bank.sigma.local/problems/ERR_METHOD_NOT_ALLOWED',
      title: 'Method Not Allowed',
      status: 405,
      errorCode: ErrorCode.ERR_METHOD_NOT_ALLOWED,
    })
  })

  it.each([
    ['404 unknown route', '/api/v1/problem-probe/does-not-exist', 404, ErrorCode.ERR_NOT_FOUND],
    [
      '401 UnauthorizedException',
      '/api/v1/problem-probe/401',
      401,
      ErrorCode.ERR_UNAUTHORIZED_ACCESS,
    ],
    [
      '403 bare ForbiddenException',
      '/api/v1/problem-probe/403-bare',
      403,
      ErrorCode.ERR_FORBIDDEN_ROLE,
    ],
    [
      '403 explicit ERR_FORBIDDEN_RESOURCE',
      '/api/v1/problem-probe/403-resource',
      403,
      ErrorCode.ERR_FORBIDDEN_RESOURCE,
    ],
    [
      '405 MethodNotAllowedException',
      '/api/v1/problem-probe/405',
      405,
      ErrorCode.ERR_METHOD_NOT_ALLOWED,
    ],
    [
      '409 bare ConflictException (not ERR_CONCURRENT_TX_CONFLICT)',
      '/api/v1/problem-probe/409-bare',
      409,
      ErrorCode.ERR_CONFLICT,
    ],
    [
      '409 explicit DomainError(ERR_CONCURRENT_TX_CONFLICT)',
      '/api/v1/problem-probe/409-concurrent',
      409,
      ErrorCode.ERR_CONCURRENT_TX_CONFLICT,
    ],
    [
      '409 explicit ProblemException(ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)',
      '/api/v1/problem-probe/409-idempotency',
      409,
      ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH,
    ],
    [
      '413 PayloadTooLargeException',
      '/api/v1/problem-probe/413',
      413,
      ErrorCode.ERR_PAYLOAD_TOO_LARGE,
    ],
    [
      '415 UnsupportedMediaTypeException',
      '/api/v1/problem-probe/415',
      415,
      ErrorCode.ERR_UNSUPPORTED_MEDIA_TYPE,
    ],
    [
      '422 UnprocessableEntityException',
      '/api/v1/problem-probe/422-bare',
      422,
      ErrorCode.ERR_VALIDATION_FAILED,
    ],
    ['429 rate limited', '/api/v1/problem-probe/429', 429, ErrorCode.ERR_RATE_LIMITED],
  ])('handles %s cleanly as 4xx RFC 9457 logged at warn', async (_label, path, status, code) => {
    const res = await request(app.getHttpServer()).get(path).expect(status)

    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toMatchObject({
      type: `https://bank.sigma.local/problems/${code}`,
      status,
      instance: path,
      errorCode: code,
      requestId: res.headers['x-request-id'],
    })
    expect(JSON.stringify(res.body)).not.toMatch(/raw_.*_leak/u)

    const logs = capture.filterLines()
    expect(logs).toHaveLength(1)
    expect(logs[0]?.level).toBe(PINO_WARN_LEVEL)
  })

  it('redacts unhandled 500 errors in both HTTP response and structured Pino logs (M6)', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/problem-probe/500').expect(500)

    expect(res.headers['content-type']).toContain('application/problem+json')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toMatchObject({
      type: 'https://bank.sigma.local/problems/ERR_INTERNAL',
      title: 'Internal Server Error',
      status: 500,
      instance: '/api/v1/problem-probe/500',
      errorCode: ErrorCode.ERR_INTERNAL,
      requestId: res.headers['x-request-id'],
    })
    const serializedBody = JSON.stringify(res.body)
    expect(serializedBody).not.toContain('SELECT')
    expect(serializedBody).not.toContain('auth_schema')
    expect(serializedBody).not.toContain('top_secret')
    expect(serializedBody).not.toContain('password_hash')

    const logs = capture.filterLines()
    expect(logs).toHaveLength(1)
    expect(logs[0]?.level).toBe(PINO_ERROR_LEVEL)
    const serializedLog = JSON.stringify(logs[0])
    expect(serializedLog).not.toContain('db_secret')
    expect(serializedLog).not.toContain('top_secret')
    expect(serializedLog).not.toContain('alice@bank.local')
    expect(serializedLog).toContain('postgres://[REDACTED]@pg:5432/sigma_bank')
  })
})
