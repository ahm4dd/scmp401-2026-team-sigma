import { randomUUID } from 'node:crypto'

import { Controller, Get, Headers, HttpCode, Inject, Module, Post, Res } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { idempotencyKeys, ledgerTransactions } from '@workspace/database/ledger'
import { eq } from 'drizzle-orm'
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { envSchema } from '@/app/config/env.schema.js'
import { DB_TOKEN } from '@/app/database/database.tokens.js'
import {
  assertStrongEtagMatches,
  formatStrongEtag,
  parseRequiredIfMatchVersion,
} from '@/app/http/etag-precondition.helper.js'
import { RedisIdempotencyCacheAdapter } from '@/app/idempotency/redis-idempotency-cache.adapter.js'
import { createLoggerParams } from '@/app/logger/logger.config.js'
import { REDIS_TOKEN } from '@/app/redis/redis.tokens.js'
import { configureApp } from '@/create-app.js'
import { IdempotencyCleanupService } from '@/modules/accounts/application/services/idempotency-cleanup.service.js'
import { FIELD_CRYPTO_TOKEN } from '@/modules/auth/application/ports/field-crypto.port.js'
import { PASSWORD_HASHER_TOKEN } from '@/modules/auth/application/ports/password-hasher.port.js'
import { TOTP_PORT_TOKEN } from '@/modules/auth/application/ports/totp.port.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { PII_CIPHER_PORT_TOKEN } from '@/shared-kernel/application/ports/pii-cipher.port.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Public } from '@/shared-kernel/infrastructure/decorators/public.decorator.js'

import { connectTestDatabase } from './support/database.js'

import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type { PasswordHasherPort } from '@/modules/auth/application/ports/password-hasher.port.js'
import type { TotpPort } from '@/modules/auth/application/ports/totp.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { PiiCipherPort } from '@/shared-kernel/application/ports/pii-cipher.port.js'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { Response } from 'express'
import type { Redis } from 'ioredis'
import type { Client } from 'pg'
import type { DestinationStream } from 'pino'

class E2eLogCapture implements DestinationStream {
  readonly lines: string[] = []

  write(chunk: string): void {
    for (const raw of chunk.split('\n')) {
      if (raw.trim().length > 0) {
        this.lines.push(raw)
      }
    }
  }
}

@Public()
@Controller('s3-21-probe')
class SecurityMiddlewareProbeController {
  constructor(
    @Inject(PII_CIPHER_PORT_TOKEN)
    private readonly piiCipher: PiiCipherPort,
  ) {}

  @Get('pii-tamper-crash')
  piiTamperCrash(): never {
    const encrypted = this.piiCipher.encrypt('TOP_SECRET_CUSTOMER_SSN_999', {
      aad: 'user:probe-1',
    })
    this.piiCipher.decrypt(encrypted, { aad: 'user:wrong-actor' })
    throw new Error('Expected tamper rejection')
  }

  @Post('etag-update')
  @HttpCode(200)
  etagUpdate(
    @Headers('if-match') ifMatch: string | string[] | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const expected = parseRequiredIfMatchVersion(ifMatch)
    assertStrongEtagMatches(expected, 2)
    const nextEtag = formatStrongEtag(3)
    res.setHeader('ETag', nextEtag)
    return { version: 3, etag: nextEtag }
  }
}

@Module({
  imports: [AppModule],
  controllers: [SecurityMiddlewareProbeController],
})
class SecurityMiddlewareProbeModule {}

function parseAuthCookies(rawSetCookie: string[] | string | undefined) {
  const entries = Array.isArray(rawSetCookie) ? rawSetCookie : rawSetCookie ? [rawSetCookie] : []
  const sessionPair = entries.find((c) => c.startsWith('sigma_session='))?.split(';', 1)[0]
  const csrfPair = entries.find((c) => c.startsWith('sigma_csrf='))?.split(';', 1)[0]
  if (!sessionPair || !csrfPair) {
    throw new Error('Expected sigma_session and sigma_csrf Set-Cookie headers from login.')
  }
  return {
    cookieHeader: `${sessionPair}; ${csrfPair}`,
    csrfToken: csrfPair.slice('sigma_csrf='.length),
  }
}

describe('security middleware E2E (S3-21 / #37: rate-limit, idempotency, AES-256 PII, ETag)', () => {
  const savedEnv: Record<string, string | undefined> = {}
  const logCapture = new E2eLogCapture()

  let app: NestExpressApplication
  let seedClient: Client
  let db: NodePgDatabase<Record<string, unknown>>
  let redis: Redis
  let idempotencyCache: RedisIdempotencyCacheAdapter
  let cleanupService: IdempotencyCleanupService
  let piiCipher: PiiCipherPort

  let userId: string
  let accountId: string
  let cookieHeader: string
  let csrfToken: string

  beforeAll(async () => {
    const defaults: Record<string, string> = {
      JWT_SECRET: 'e2e-jwt-secret-at-least-32-characters-long',
      COOKIE_SECRET: 'e2e-cookie-secret-at-least-32-characters-long',
      MFA_ENCRYPTION_KEY: 'cmVwbGFjZS13aXRoLTMyLWJ5dGUtZGV2LW1mYS1rZXk=',
      BACKUP_CODE_PEPPER: 'replace-with-at-least-32-random-characters',
    }
    for (const [key, fallback] of Object.entries(defaults)) {
      savedEnv[key] = process.env[key]
      process.env[key] = process.env[key] || fallback
    }
    for (const unsetKey of [
      'RATE_LIMIT_TTL_MS',
      'RATE_LIMIT_DEFAULT_MAX',
      'RATE_LIMIT_AUTH_MAX',
      'RATE_LIMIT_KEY_PREFIX',
    ]) {
      savedEnv[unsetKey] = process.env[unsetKey]
      delete process.env[unsetKey]
    }

    seedClient = await connectTestDatabase(
      process.env['MIGRATOR_DATABASE_URL'] ? 'MIGRATOR_DATABASE_URL' : 'DATABASE_URL',
    )

    const moduleRef = await Test.createTestingModule({
      imports: [SecurityMiddlewareProbeModule],
    })
      .overrideProvider(PARAMS_PROVIDER_TOKEN)
      .useValue(createLoggerParams('info', 'development', logCapture))
      .compile()

    app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true })
    configureApp(app)
    await app.init()

    db = app.get<NodePgDatabase<Record<string, unknown>>>(DB_TOKEN)
    redis = app.get<Redis>(REDIS_TOKEN)
    idempotencyCache = app.get(RedisIdempotencyCacheAdapter)
    cleanupService = app.get(IdempotencyCleanupService)
    piiCipher = app.get<PiiCipherPort>(PII_CIPHER_PORT_TOKEN)

    const fieldCrypto = app.get<FieldCryptoPort>(FIELD_CRYPTO_TOKEN)
    const passwordHasher = app.get<PasswordHasherPort>(PASSWORD_HASHER_TOKEN)
    const totpPort = app.get<TotpPort>(TOTP_PORT_TOKEN)
    const riskPort = app.get<RiskEvaluationPort>(RISK_EVALUATION_PORT_TOKEN)

    userId = randomUUID()
    const email = `${globalThis.e2ePrefix}_s321_${userId.slice(0, 8)}@sigma.test`.toLowerCase()
    const password = 'SigmaS321!Password'
    const passwordHash = await passwordHasher.hash(password)
    const totpSecret = totpPort.generateSecret()

    await seedClient.query(
      `INSERT INTO auth_schema.users
         (user_id, email, full_name, phone_number, password_hash, role, auth_status, mfa_enabled, kyc_verified, kyc_id_encrypted)
       VALUES ($1, $2, $3, $4, $5, 'CUSTOMER', 'ACTIVE', false, true, $6)`,
      [
        userId,
        email,
        'S3-21 Customer',
        fieldCrypto.encrypt('+15550199999'),
        passwordHash,
        fieldCrypto.encrypt(`KYC-${userId.slice(0, 8)}`),
      ],
    )
    await seedClient.query(
      `INSERT INTO auth_schema.mfa_factors
         (mfa_factor_id, user_id, factor_type, mfa_secret_encrypted, is_active, verified_at)
       VALUES ($1, $2, 'TOTP', $3, false, null)`,
      [randomUUID(), userId, fieldCrypto.encrypt(totpSecret)],
    )

    await riskPort.onboardCustomerProfile({
      userId,
      requestId: `${globalThis.e2ePrefix}_onb_s321`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 38, creditScore: 30, tenureScore: 20 },
    })

    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password })
      .expect(200)
    const cookies = parseAuthCookies(loginRes.headers['set-cookie'])
    cookieHeader = cookies.cookieHeader
    csrfToken = cookies.csrfToken

    const createAcctRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken)
      .send({ accountType: 'CURRENT' })
      .expect(201)
    accountId = createAcctRes.body.accountId as string
  })

  afterAll(async () => {
    if (app) {
      await app.close()
    }
    if (seedClient) {
      await seedClient.end()
    }
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = val
      }
    }
  })

  it('enforces 5 req/min sliding-window rate limits on recovery routes and skips /health endpoints', async () => {
    const parsedDefault = envSchema.parse({ NODE_ENV: 'test' })
    expect(parsedDefault.RATE_LIMIT_DEFAULT_MAX).toBe(100)
    expect(parsedDefault.RATE_LIMIT_AUTH_MAX).toBe(5)

    for (let i = 0; i < 8; i += 1) {
      const healthRes = await request(app.getHttpServer()).get('/health').expect(200)
      expect(healthRes.headers['x-ratelimit-limit']).toBeUndefined()
      await request(app.getHttpServer()).get('/health/ready').expect(200)
    }

    for (let i = 0; i < 5; i += 1) {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/password/request')
        .send({ email: `nobody-${i}@sigma.test` })
        .expect(202)
      expect(res.headers['x-ratelimit-limit']).toBe('5')
      expect(res.headers['x-ratelimit-remaining']).toBe(String(4 - i))
      expect(Number(res.headers['x-ratelimit-reset'])).toBeGreaterThanOrEqual(1)
    }

    const blocked = await request(app.getHttpServer())
      .post('/api/v1/auth/recover/password/request')
      .send({ email: 'nobody-blocked@sigma.test' })
      .expect(429)

    expect(blocked.headers['content-type']).toContain('application/problem+json')
    expect(blocked.headers['cache-control']).toBe('no-store')
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThanOrEqual(1)
    expect(blocked.body).toMatchObject({
      type: 'https://bank.sigma.local/problems/ERR_RATE_LIMITED',
      title: 'Too Many Requests',
      status: 429,
      errorCode: ErrorCode.ERR_RATE_LIMITED,
      instance: '/api/v1/auth/recover/password/request',
      requestId: blocked.headers['x-request-id'],
    })
  })

  it('enforces IdempotencyInterceptor, 24h Redis fast replay, Postgres fallback, mismatch 409, and expired cleanup', async () => {
    const depositPath = `/api/v1/accounts/${accountId}/deposits`

    // Missing and malformed X-Idempotency-Key -> 400 ERR_IDEMPOTENCY_KEY_INVALID before validation
    const missingKeyRes = await request(app.getHttpServer())
      .post(depositPath)
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken)
      .send({ amount: '-10.00' })
      .expect(400)
    expect(missingKeyRes.body.errorCode).toBe(ErrorCode.ERR_IDEMPOTENCY_KEY_INVALID)

    const badKeyRes = await request(app.getHttpServer())
      .post(depositPath)
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken)
      .set('X-Idempotency-Key', 'not-a-uuid')
      .send({ amount: '25.00' })
      .expect(400)
    expect(badKeyRes.body.errorCode).toBe(ErrorCode.ERR_IDEMPOTENCY_KEY_INVALID)

    // Validation failure is never cached: same key can subsequently succeed
    const idemKey = randomUUID()
    const invalidAmtRes = await request(app.getHttpServer())
      .post(depositPath)
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken)
      .set('X-Idempotency-Key', idemKey)
      .send({ amount: '-10' })
      .expect(422)
    expect(invalidAmtRes.body.errorCode).toBe(ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT)

    // Fresh deposit commits 201 and warms 24h Redis cache
    const firstRes = await request(app.getHttpServer())
      .post(depositPath)
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken)
      .set('X-Idempotency-Key', idemKey)
      .send({ amount: '50.00', referenceNote: '  s3-21  ' })
      .expect(201)
    expect(firstRes.headers['idempotent-replayed']).toBeUndefined()
    const txId = firstRes.body.transactionId as string

    const scope = {
      userId,
      method: 'POST',
      path: depositPath,
      idempotencyKey: idemKey,
    }
    const cacheKey = idempotencyCache.buildCacheKey(scope)
    if (redis.status === 'wait') {
      await redis.connect()
    }
    const cachedRaw = await redis.get(cacheKey)
    expect(cachedRaw).not.toBeNull()

    // Retry with reordered JSON keys -> replayed from Redis cache with Idempotent-Replayed: true
    const redisReplayRes = await request(app.getHttpServer())
      .post(depositPath)
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken)
      .set('X-Idempotency-Key', idemKey)
      .send({ referenceNote: '  s3-21  ', amount: '50.00' })
      .expect(201)
    expect(redisReplayRes.headers['idempotent-replayed']).toBe('true')
    expect(redisReplayRes.body.transactionId).toBe(txId)

    // Flush Redis cache key -> fallback to Postgres idempotency_keys and re-warm Redis
    await redis.del(cacheKey)
    expect(await redis.get(cacheKey)).toBeNull()

    const dbFallbackReplayRes = await request(app.getHttpServer())
      .post(depositPath)
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken)
      .set('X-Idempotency-Key', idemKey)
      .send({ amount: '50.00', referenceNote: '  s3-21  ' })
      .expect(201)
    expect(dbFallbackReplayRes.headers['idempotent-replayed']).toBe('true')
    expect(dbFallbackReplayRes.body.transactionId).toBe(txId)
    expect(await redis.get(cacheKey)).not.toBeNull()

    // Single ledger transaction persisted despite 3 HTTP attempts
    const txRows = await db
      .select()
      .from(ledgerTransactions)
      .where(eq(ledgerTransactions.transactionId, txId))
    expect(txRows).toHaveLength(1)

    // Same key with different payload -> 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH
    const mismatchRes = await request(app.getHttpServer())
      .post(depositPath)
      .set('Cookie', cookieHeader)
      .set('X-CSRF-Token', csrfToken)
      .set('X-Idempotency-Key', idemKey)
      .send({ amount: '75.00', referenceNote: '  s3-21  ' })
      .expect(409)
    expect(mismatchRes.body.errorCode).toBe(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)

    // Scheduled cleanup purges expired keys while preserving active keys
    const expiredKeyId = randomUUID()
    await seedClient.query(
      `INSERT INTO ledger_schema.idempotency_keys
         (idempotency_record_id, user_id, method, path, idempotency_key, request_hash, response_status, response_body, created_at, expires_at)
       VALUES ($1, $2, 'POST', '/api/v1/transfers', $3, $4, 201, '{}'::jsonb, now() - interval '25 hours', now() - interval '1 hour')`,
      [expiredKeyId, userId, randomUUID(), 'a'.repeat(64)],
    )

    const deletedCount = await cleanupService.purgeExpiredKeys()
    expect(deletedCount).toBeGreaterThanOrEqual(1)

    const expiredRows = await db
      .select()
      .from(idempotencyKeys)
      .where(eq(idempotencyKeys.idempotencyRecordId, expiredKeyId))
    expect(expiredRows).toHaveLength(0)

    const activeRows = await db
      .select()
      .from(idempotencyKeys)
      .where(eq(idempotencyKeys.idempotencyKey, idemKey))
    expect(activeRows).toHaveLength(1)
  })

  it('encrypts PII with AES-256-GCM + AAD and sanitizes tamper failures in HTTP and Pino logs', async () => {
    const c1 = piiCipher.encrypt('+1-555-0100', { aad: `user:${userId}` })
    const c2 = piiCipher.encrypt('+1-555-0100', { aad: `user:${userId}` })
    expect(c1).not.toBe(c2)
    expect(piiCipher.decrypt(c1, { aad: `user:${userId}` })).toBe('+1-555-0100')
    expect(() => piiCipher.decrypt(c1, { aad: 'user:other' })).toThrowError(RangeError)

    const beforeLineCount = logCapture.lines.length
    const crashRes = await request(app.getHttpServer())
      .get('/api/v1/s3-21-probe/pii-tamper-crash')
      .expect(500)

    expect(crashRes.headers['content-type']).toContain('application/problem+json')
    expect(crashRes.body.errorCode).toBe(ErrorCode.ERR_INTERNAL)
    const serializedBody = JSON.stringify(crashRes.body)
    expect(serializedBody).not.toContain('TOP_SECRET_CUSTOMER_SSN_999')

    const capturedLogSlice = logCapture.lines.slice(beforeLineCount).join('\n')
    expect(capturedLogSlice).not.toContain('TOP_SECRET_CUSTOMER_SSN_999')
    expect(capturedLogSlice).not.toContain('cmVwbGFjZS13aXRoLTMyLWJ5dGUtZGV2LW1mYS1rZXk=')
  })

  it('enforces strong ETag If-Match preconditions (428 missing, 412 weak/wildcard/stale, 200 match)', async () => {
    const missing = await request(app.getHttpServer())
      .post('/api/v1/s3-21-probe/etag-update')
      .expect(428)
    expect(missing.body.errorCode).toBe(ErrorCode.ERR_PRECONDITION_REQUIRED)

    for (const invalidIfMatch of ['W/"v2"', '*', '"v1"', 'v2']) {
      const rejected = await request(app.getHttpServer())
        .post('/api/v1/s3-21-probe/etag-update')
        .set('If-Match', invalidIfMatch)
        .expect(412)
      expect(rejected.body.errorCode).toBe(ErrorCode.ERR_PRECONDITION_FAILED)
    }

    const ok = await request(app.getHttpServer())
      .post('/api/v1/s3-21-probe/etag-update')
      .set('If-Match', '"v2"')
      .expect(200)
    expect(ok.headers['etag']).toBe('"v3"')
    expect(ok.body).toEqual({ version: 3, etag: '"v3"' })
  })

  it('enforces 5 req/min auth rate limit on POST /api/v1/auth/recover/unlock (H1)', async () => {
    for (let i = 0; i < 5; i += 1) {
      const res = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/unlock')
        .send({})
        .expect(401)
      expect(res.headers['x-ratelimit-limit']).toBe('5')
      expect(res.headers['x-ratelimit-remaining']).toBe(String(4 - i))
    }

    const throttled = await request(app.getHttpServer())
      .post('/api/v1/auth/recover/unlock')
      .send({})
      .expect(429)
    expect(throttled.body.errorCode).toBe(ErrorCode.ERR_RATE_LIMITED)
    expect(Number(throttled.headers['retry-after'])).toBeGreaterThanOrEqual(1)
  })
})

describe('/auth/login 5 req/min bucket and AppThrottlerGuard ordering (S3-21)', () => {
  it('enforces 5 req/min on POST /api/v1/auth/login and ignores spoofed leftmost X-Forwarded-For under TRUST_PROXY_HOPS=1 (H2)', async () => {
    const prevPrefix = process.env['RATE_LIMIT_KEY_PREFIX']
    const prevAuthMax = process.env['RATE_LIMIT_AUTH_MAX']
    const prevTrustProxy = process.env['TRUST_PROXY_HOPS']
    process.env['RATE_LIMIT_KEY_PREFIX'] = `${globalThis.e2ePrefix}:login_bucket`
    process.env['TRUST_PROXY_HOPS'] = '1'
    delete process.env['RATE_LIMIT_AUTH_MAX']

    let probeApp: NestExpressApplication | undefined
    try {
      const modRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
      probeApp = modRef.createNestApplication<NestExpressApplication>()
      configureApp(probeApp)
      await probeApp.init()

      for (let i = 0; i < 5; i += 1) {
        const res = await request(probeApp.getHttpServer())
          .post('/api/v1/auth/login')
          .set('X-Forwarded-For', `203.0.113.${i + 1}, 198.51.100.77`)
          .send({ email: `no-user-${i}@sigma.test`, password: 'WrongPassword123!' })
          .expect(401)
        expect(res.headers['x-ratelimit-limit']).toBe('5')
        expect(res.headers['x-ratelimit-remaining']).toBe(String(4 - i))
      }

      const throttled = await request(probeApp.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', '203.0.113.99, 198.51.100.77')
        .send({ email: 'no-user-blocked@sigma.test', password: 'WrongPassword123!' })
        .expect(429)
      expect(throttled.body.errorCode).toBe(ErrorCode.ERR_RATE_LIMITED)
      expect(Number(throttled.headers['retry-after'])).toBeGreaterThanOrEqual(1)
    } finally {
      await probeApp?.close()
      if (prevPrefix === undefined) {
        delete process.env['RATE_LIMIT_KEY_PREFIX']
      } else {
        process.env['RATE_LIMIT_KEY_PREFIX'] = prevPrefix
      }
      if (prevAuthMax === undefined) {
        delete process.env['RATE_LIMIT_AUTH_MAX']
      } else {
        process.env['RATE_LIMIT_AUTH_MAX'] = prevAuthMax
      }
      if (prevTrustProxy === undefined) {
        delete process.env['TRUST_PROXY_HOPS']
      } else {
        process.env['TRUST_PROXY_HOPS'] = prevTrustProxy
      }
    }
  })

  it('runs AppThrottlerGuard before JwtAuthGuard on default API routes (429 precedes 401)', async () => {
    const prevDefaultMax = process.env['RATE_LIMIT_DEFAULT_MAX']
    const prevPrefix = process.env['RATE_LIMIT_KEY_PREFIX']
    process.env['RATE_LIMIT_DEFAULT_MAX'] = '3'
    process.env['RATE_LIMIT_KEY_PREFIX'] = `${globalThis.e2ePrefix}:default_probe`

    let probeApp: NestExpressApplication | undefined
    try {
      const modRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
      probeApp = modRef.createNestApplication<NestExpressApplication>()
      configureApp(probeApp)
      await probeApp.init()

      for (let i = 0; i < 3; i += 1) {
        const res = await request(probeApp.getHttpServer()).get('/api/v1/accounts/me').expect(401)
        expect(res.headers['x-ratelimit-limit']).toBe('3')
        expect(res.headers['x-ratelimit-remaining']).toBe(String(2 - i))
      }

      const throttled = await request(probeApp.getHttpServer())
        .get('/api/v1/accounts/me')
        .expect(429)
      expect(throttled.body.errorCode).toBe(ErrorCode.ERR_RATE_LIMITED)
      expect(Number(throttled.headers['retry-after'])).toBeGreaterThanOrEqual(1)
    } finally {
      await probeApp?.close()
      if (prevDefaultMax === undefined) {
        delete process.env['RATE_LIMIT_DEFAULT_MAX']
      } else {
        process.env['RATE_LIMIT_DEFAULT_MAX'] = prevDefaultMax
      }
      if (prevPrefix === undefined) {
        delete process.env['RATE_LIMIT_KEY_PREFIX']
      } else {
        process.env['RATE_LIMIT_KEY_PREFIX'] = prevPrefix
      }
    }
  })
})
