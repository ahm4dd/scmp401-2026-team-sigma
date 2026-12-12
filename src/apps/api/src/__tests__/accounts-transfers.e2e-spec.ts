import { randomUUID } from 'node:crypto'

import { Test } from '@nestjs/testing'
import { accounts } from '@workspace/database/accounts'
import { outboxEvents } from '@workspace/database/audit'
import { journalEntries, ledgerTransactions } from '@workspace/database/ledger'
import { riskEvaluations } from '@workspace/database/risk'
import { eq, inArray } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { configureApp } from '@/create-app.js'
import { ACCOUNT_LEDGER_PORT_TOKEN } from '@/modules/accounts/application/ports/account-ledger.port.js'
import { ACCOUNT_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/account.repository.port.js'
import { FIELD_CRYPTO_TOKEN } from '@/modules/auth/application/ports/field-crypto.port.js'
import { PASSWORD_HASHER_TOKEN } from '@/modules/auth/application/ports/password-hasher.port.js'
import { TOTP_PORT_TOKEN } from '@/modules/auth/application/ports/totp.port.js'
import {
  decodeBase32,
  generateHotpForStep,
} from '@/modules/auth/infrastructure/adapters/rfc6238-totp.adapter.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { connectTestDatabase } from './support/database.js'

import type { AccountLedgerPort } from '@/modules/accounts/application/ports/account-ledger.port.js'
import type { AccountRepositoryPort } from '@/modules/accounts/application/ports/account.repository.port.js'
import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type { PasswordHasherPort } from '@/modules/auth/application/ports/password-hasher.port.js'
import type { TotpPort } from '@/modules/auth/application/ports/totp.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { Client } from 'pg'

const TEST_PASSWORD = 'SigmaBankPassword123!'

interface SeededAuthUser {
  readonly userId: string
  readonly email: string
  readonly role: RoleValue
  readonly totpSecret: string | null
}

interface AuthSession {
  readonly cookieHeader: string
  readonly csrfToken: string
}

function generateTotpAt(base32Secret: string, timestampMs: number): string {
  return generateHotpForStep(decodeBase32(base32Secret), Math.floor(timestampMs / 30_000))
}

function requireTotpSecret(user: SeededAuthUser): string {
  if (user.totpSecret === null) {
    throw new Error(`Expected seeded user ${user.email} to have a TOTP secret.`)
  }
  return user.totpSecret
}

async function requireRiskProfileId(riskPort: RiskEvaluationPort, userId: string): Promise<string> {
  const profile = await riskPort.getRiskProfileByUserId(userId)
  if (profile === null) {
    throw new Error(`Expected onboarded risk profile for user ${userId}.`)
  }
  return profile.riskProfileId
}

function parseAuthCookies(rawSetCookie: string[] | string | undefined): AuthSession {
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

function withCsrf(session: AuthSession) {
  return {
    'Cookie': session.cookieHeader,
    'X-CSRF-Token': session.csrfToken,
  }
}

async function seedAuthUser(
  client: Client,
  fieldCrypto: FieldCryptoPort,
  totpPort: TotpPort,
  passwordHash: string,
  options: {
    readonly tag: string
    readonly role: RoleValue
    readonly mfaEnabled: boolean
    readonly kycVerified: boolean
  },
): Promise<SeededAuthUser> {
  const userId = randomUUID()
  const email =
    `${globalThis.e2ePrefix}_${options.tag}_${userId.slice(0, 6)}@sigma.test`.toLowerCase()
  await client.query(
    `INSERT INTO auth_schema.users
       (user_id, email, full_name, phone_number, password_hash, role, auth_status, mfa_enabled, kyc_verified, kyc_id_encrypted)
     VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', $7, $8, $9)`,
    [
      userId,
      email,
      `Sigma ${options.tag}`,
      fieldCrypto.encrypt('+15550100001'),
      passwordHash,
      options.role,
      options.mfaEnabled,
      options.kycVerified,
      fieldCrypto.encrypt(`KYC-${userId.slice(0, 8)}`),
    ],
  )

  let totpSecret: string | null = null
  if (options.mfaEnabled) {
    totpSecret = totpPort.generateSecret()
    await client.query(
      `INSERT INTO auth_schema.mfa_factors
         (mfa_factor_id, user_id, factor_type, mfa_secret_encrypted, is_active, verified_at)
       VALUES ($1, $2, 'TOTP', $3, true, now())`,
      [randomUUID(), userId, fieldCrypto.encrypt(totpSecret)],
    )
  }

  return {
    userId,
    email,
    role: options.role,
    totpSecret,
  }
}

async function setRecoveryCooldown(
  client: Client,
  userId: string,
  cooldownUntil: Date | null,
): Promise<void> {
  await client.query(
    `UPDATE auth_schema.users SET recovery_cooldown_until = $1 WHERE user_id = $2`,
    [cooldownUntil, userId],
  )
}

async function loginTestUser(
  app: NestExpressApplication,
  user: SeededAuthUser,
): Promise<AuthSession> {
  const body =
    user.totpSecret === null
      ? { email: user.email, password: TEST_PASSWORD }
      : {
          email: user.email,
          password: TEST_PASSWORD,
          totpCode: generateTotpAt(user.totpSecret, Date.now() - 30_000),
        }
  const res = await request(app.getHttpServer()).post('/api/v1/auth/login').send(body).expect(200)
  return parseAuthCookies(res.headers['set-cookie'])
}

describe('accounts & transfers HTTP + PostgreSQL 18 E2E (UR-2..6, SR-2.1..2.3, SR-3.1..3.4, DR-1..3)', () => {
  let app: NestExpressApplication
  let seedClient: Client
  let db: NodePgDatabase<Record<string, unknown>>
  let riskPort: RiskEvaluationPort
  let accountRepo: AccountRepositoryPort
  let accountLedgerPort: AccountLedgerPort

  let lowRiskUserA: SeededAuthUser
  let lowRiskUserB: SeededAuthUser
  let unverifiedUser: SeededAuthUser
  let highRiskUser: SeededAuthUser
  let criticalRiskUser: SeededAuthUser
  let staffUser: SeededAuthUser

  let sessionA: AuthSession
  let sessionB: AuthSession
  let sessionUnverified: AuthSession
  let sessionHighRisk: AuthSession
  let sessionCriticalRisk: AuthSession
  let sessionStaff: AuthSession
  let previousRateLimitAuthMax: string | undefined

  beforeAll(async () => {
    previousRateLimitAuthMax = process.env['RATE_LIMIT_AUTH_MAX']
    // beforeAll logs in 6 distinct personas sequentially from loopback, so raise the test ceiling
    // above the 5 req/min production auth throttle for this suite.
    process.env['RATE_LIMIT_AUTH_MAX'] = '200'
    process.env['JWT_SECRET'] ??= 'test-secret-key-min-32-characters-long'
    process.env['COOKIE_SECRET'] ??= 'test-cookie-secret-min-32-characters-long'
    process.env['MFA_ENCRYPTION_KEY'] ??= 'dGVzdC1tZmEtZW5jcnlwdGlvbi1rZXktMzItYnl0ZXM='
    process.env['BACKUP_CODE_PEPPER'] ??= 'test-backup-code-pepper-min-32-chars'

    seedClient = await connectTestDatabase(
      process.env['MIGRATOR_DATABASE_URL'] ? 'MIGRATOR_DATABASE_URL' : 'DATABASE_URL',
    )

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile()

    app = moduleRef.createNestApplication<NestExpressApplication>()

    configureApp(app)
    await app.init()

    db = app.get<NodePgDatabase<Record<string, unknown>>>(DB_TOKEN)
    riskPort = app.get<RiskEvaluationPort>(RISK_EVALUATION_PORT_TOKEN)
    accountRepo = app.get<AccountRepositoryPort>(ACCOUNT_REPOSITORY_PORT_TOKEN)
    accountLedgerPort = app.get<AccountLedgerPort>(ACCOUNT_LEDGER_PORT_TOKEN)
    const fieldCrypto = app.get<FieldCryptoPort>(FIELD_CRYPTO_TOKEN)
    const passwordHasher = app.get<PasswordHasherPort>(PASSWORD_HASHER_TOKEN)
    const totpPort = app.get<TotpPort>(TOTP_PORT_TOKEN)
    const passwordHash = await passwordHasher.hash(TEST_PASSWORD)

    lowRiskUserA = await seedAuthUser(seedClient, fieldCrypto, totpPort, passwordHash, {
      tag: 'cust-a',
      role: Role.CUSTOMER,
      mfaEnabled: true,
      kycVerified: true,
    })
    lowRiskUserB = await seedAuthUser(seedClient, fieldCrypto, totpPort, passwordHash, {
      tag: 'cust-b',
      role: Role.CUSTOMER,
      mfaEnabled: false,
      kycVerified: true,
    })
    unverifiedUser = await seedAuthUser(seedClient, fieldCrypto, totpPort, passwordHash, {
      tag: 'unverified',
      role: Role.CUSTOMER,
      mfaEnabled: false,
      kycVerified: false,
    })
    highRiskUser = await seedAuthUser(seedClient, fieldCrypto, totpPort, passwordHash, {
      tag: 'high-risk',
      role: Role.CUSTOMER,
      mfaEnabled: false,
      kycVerified: true,
    })
    criticalRiskUser = await seedAuthUser(seedClient, fieldCrypto, totpPort, passwordHash, {
      tag: 'crit-risk',
      role: Role.CUSTOMER,
      mfaEnabled: false,
      kycVerified: true,
    })
    staffUser = await seedAuthUser(seedClient, fieldCrypto, totpPort, passwordHash, {
      tag: 'staff',
      role: Role.BANK_STAFF,
      mfaEnabled: false,
      kycVerified: true,
    })

    sessionA = await loginTestUser(app, lowRiskUserA)
    sessionB = await loginTestUser(app, lowRiskUserB)
    sessionUnverified = await loginTestUser(app, unverifiedUser)
    sessionHighRisk = await loginTestUser(app, highRiskUser)
    sessionCriticalRisk = await loginTestUser(app, criticalRiskUser)
    sessionStaff = await loginTestUser(app, staffUser)

    await riskPort.onboardCustomerProfile({
      userId: lowRiskUserA.userId,
      requestId: `${globalThis.e2ePrefix}_onb_a`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 38, creditScore: 30, tenureScore: 20 },
    })
    await riskPort.onboardCustomerProfile({
      userId: lowRiskUserB.userId,
      requestId: `${globalThis.e2ePrefix}_onb_b`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 38, creditScore: 30, tenureScore: 20 },
    })
    await riskPort.onboardCustomerProfile({
      userId: unverifiedUser.userId,
      requestId: `${globalThis.e2ePrefix}_onb_uv`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 38, creditScore: 30, tenureScore: 20 },
    })
    await riskPort.onboardCustomerProfile({
      userId: highRiskUser.userId,
      requestId: `${globalThis.e2ePrefix}_onb_hi`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 25, creditScore: 15, tenureScore: 0 },
    })
    await riskPort.onboardCustomerProfile({
      userId: criticalRiskUser.userId,
      requestId: `${globalThis.e2ePrefix}_onb_cr`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 10, creditScore: 10, tenureScore: 5 },
    })
  })

  afterAll(async () => {
    if (app) {
      await app.close()
    }
    if (seedClient) {
      await seedClient.end()
    }
    if (previousRateLimitAuthMax === undefined) {
      delete process.env['RATE_LIMIT_AUTH_MAX']
    } else {
      process.env['RATE_LIMIT_AUTH_MAX'] = previousRateLimitAuthMax
    }
  })

  it('rejects unauthenticated requests with 401 ERR_UNAUTHORIZED_ACCESS and mutating requests without CSRF token with 403 ERR_CSRF_INVALID', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/accounts/me').expect(401)
    expect(res.body.errorCode).toBe(ErrorCode.ERR_UNAUTHORIZED_ACCESS)

    const csrfMissingRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set('Cookie', sessionA.cookieHeader)
      .send({ accountType: 'CURRENT' })
      .expect(403)
    expect(csrfMissingRes.body.errorCode).toBe(ErrorCode.ERR_CSRF_INVALID)
  })

  it('correlates outbox_events requestId with canonical X-Request-Id when header is missing or invalid', async () => {
    const missingHeaderRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT' })
      .expect(201)

    const generatedReqId = missingHeaderRes.headers['x-request-id'] as string
    expect(generatedReqId).toMatch(/^req_/u)

    const outboxMissing = await db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, missingHeaderRes.body.accountId as string))
    expect(outboxMissing[0]?.payload).toMatchObject({
      audit: { requestId: generatedReqId },
    })

    const invalidHeaderRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .set('x-request-id', 'bad request id!')
      .send({ accountType: 'CURRENT' })
      .expect(201)

    const canonicalReqId = invalidHeaderRes.headers['x-request-id'] as string
    expect(canonicalReqId).toMatch(/^req_/u)
    expect(canonicalReqId).not.toBe('bad request id!')

    const outboxInvalid = await db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, invalidHeaderRes.body.accountId as string))
    expect(outboxInvalid[0]?.payload).toMatchObject({
      audit: { requestId: canonicalReqId },
    })
  })

  it('creates CURRENT and SAVINGS accounts with risk tiers, ETag, and double-entry opening deposits', async () => {
    // Low-risk CURRENT with $250 opening deposit
    const curRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT', openingDeposit: '250.00' })
      .expect(201)

    expect(curRes.headers['etag']).toBe('"v1"')
    expect(curRes.body).toMatchObject({
      accountType: 'CURRENT',
      accountStatus: 'ACTIVE',
      balance: '250.0000',
      availableBalance: '750.0000',
      overdraftLimit: '500.0000',
      trustTier: 'LOW',
      version: 1,
    })

    // Verify double-entry journal sum for the opening deposit
    const legs = await db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.accountId, curRes.body.accountId))
    expect(legs).toHaveLength(1)
    expect(legs[0]).toMatchObject({ side: 'CREDIT', amount: '250.0000', balanceAfter: '250.0000' })

    // If-None-Match conditional GET -> 304
    await request(app.getHttpServer())
      .get(`/api/v1/accounts/${curRes.body.accountId}`)
      .set(withCsrf(sessionA))
      .set('if-none-match', '"v1"')
      .expect(304)

    // Non-owner read -> 403 ERR_FORBIDDEN_RESOURCE + outbox audit
    const forbRes = await request(app.getHttpServer())
      .get(`/api/v1/accounts/${curRes.body.accountId}`)
      .set(withCsrf(sessionB))
      .expect(403)
    expect(forbRes.body.errorCode).toBe(ErrorCode.ERR_FORBIDDEN_RESOURCE)

    // Staff read succeeds
    await request(app.getHttpServer())
      .get(`/api/v1/accounts/${curRes.body.accountId}`)
      .set(withCsrf(sessionStaff))
      .expect(200)

    // SAVINGS $99.99 rejected with ERR_MIN_BALANCE_FLOOR and zero rows persisted
    const badSavRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionHighRisk))
      .send({ accountType: 'SAVINGS', openingDeposit: '99.99' })
      .expect(422)
    expect(badSavRes.body.errorCode).toBe(ErrorCode.ERR_MIN_BALANCE_FLOOR)

    const highAccountsBefore = await db
      .select()
      .from(accounts)
      .where(eq(accounts.userId, highRiskUser.userId))
    expect(highAccountsBefore).toHaveLength(0)

    // High-risk CURRENT rejected with ERR_RISK_THRESHOLD_EXCEEDED
    const highCurRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionHighRisk))
      .send({ accountType: 'CURRENT' })
      .expect(422)
    expect(highCurRes.body.errorCode).toBe(ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED)

    // Critical-risk rejected with ERR_KYC_MANUAL_REVIEW_REQUIRED
    const critRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionCriticalRisk))
      .send({ accountType: 'SAVINGS', openingDeposit: '100.00' })
      .expect(422)
    expect(critRes.body.errorCode).toBe(ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED)

    // Unverified KYC customer (real auth_schema.users.kyc_verified = false) rejected (DR-3)
    const unverifiedRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionUnverified))
      .send({ accountType: 'CURRENT' })
      .expect(422)
    expect(unverifiedRes.body.errorCode).toBe(ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED)
  })

  it('rolls back risk_evaluations and outbox_events atomically when account persistence fails (H1)', async () => {
    const riskProfileId = await requireRiskProfileId(riskPort, lowRiskUserA.userId)
    const evalsBefore = await db
      .select()
      .from(riskEvaluations)
      .where(eq(riskEvaluations.userId, lowRiskUserA.userId))
    const outboxBefore = await db
      .select()
      .from(outboxEvents)
      .where(inArray(outboxEvents.aggregateId, [riskProfileId, lowRiskUserA.userId]))

    let capturedAccountId = ''
    const createSpy = vi.spyOn(accountRepo, 'create').mockImplementationOnce((_tx, account) => {
      capturedAccountId = account.id
      return Promise.reject(new DomainError(ErrorCode.ERR_TX_ROLLBACK))
    })

    const failRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT', openingDeposit: '50.00' })
      .expect(500)
    expect(failRes.body.errorCode).toBe(ErrorCode.ERR_TX_ROLLBACK)
    createSpy.mockRestore()
    expect(capturedAccountId).not.toBe('')

    const evalsAfter = await db
      .select()
      .from(riskEvaluations)
      .where(eq(riskEvaluations.userId, lowRiskUserA.userId))
    const outboxAfter = await db
      .select()
      .from(outboxEvents)
      .where(
        inArray(outboxEvents.aggregateId, [capturedAccountId, riskProfileId, lowRiskUserA.userId]),
      )
    const accountRows = await db
      .select()
      .from(accounts)
      .where(eq(accounts.accountId, capturedAccountId))

    expect(evalsAfter).toHaveLength(evalsBefore.length)
    expect(outboxAfter).toHaveLength(outboxBefore.length)
    expect(accountRows).toHaveLength(0)
  })

  it('executes deposits (AML flag, >$50k ceiling rollback, idempotency replay/mismatch) and history', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT' })
      .expect(201)
    const accountId = createRes.body.accountId as string

    // Deposit $10,000.00 -> AML flagged
    const depKey = randomUUID()
    const depRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/deposits`)
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', depKey)
      .send({ amount: '10000.00', referenceNote: 'Wire deposit' })
      .expect(201)

    expect(depRes.body).toMatchObject({
      accountId,
      transactionType: 'DEPOSIT',
      amount: '10000.0000',
      balanceAfter: '10000.0000',
      amlFlagged: true,
    })

    // Replay same key + same payload -> 201 with Idempotent-Replayed: true and balance unchanged
    const replayRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/deposits`)
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', depKey)
      .send({ referenceNote: 'Wire deposit', amount: '10000.00' })
      .expect(201)
    expect(replayRes.headers['idempotent-replayed']).toBe('true')
    expect(replayRes.body.transactionId).toBe(depRes.body.transactionId)

    // Reuse key with different payload -> 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH
    const mismatchRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/deposits`)
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', depKey)
      .send({ amount: '500.00' })
      .expect(409)
    expect(mismatchRes.body.errorCode).toBe(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)

    // Deposit > $50,000.00 -> 422 ERR_DEPOSIT_CEILING_EXCEEDED + rollback + separate AML audit
    const ceilRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/deposits`)
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', randomUUID())
      .send({ amount: '50000.01' })
      .expect(422)
    expect(ceilRes.body.errorCode).toBe(ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED)

    const acctAfter = await request(app.getHttpServer())
      .get(`/api/v1/accounts/${accountId}`)
      .set(withCsrf(sessionA))
      .expect(200)
    expect(acctAfter.body.balance).toBe('10000.0000')

    const amlOutbox = await db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, accountId))
    expect(amlOutbox.some((row) => row.eventType === 'aml.flagged')).toBe(true)

    // History invalid date range -> 422 ERR_INVALID_DATE_RANGE
    const badDateRes = await request(app.getHttpServer())
      .get('/api/v1/transactions/history')
      .query({
        accountId,
        from: '2026-12-12T00:00:00.000Z',
        to: '2026-12-01T00:00:00.000Z',
      })
      .set(withCsrf(sessionA))
      .expect(422)
    expect(badDateRes.body.errorCode).toBe(ErrorCode.ERR_INVALID_DATE_RANGE)
  })

  it('proves concurrent $400 withdrawals against $200 + $500 overdraft yield one 201, one 422, and final balance -200.0000', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT', openingDeposit: '200.00' })
      .expect(201)
    const accountId = createRes.body.accountId as string

    const [r1, r2] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/accounts/${accountId}/withdrawals`)
        .set(withCsrf(sessionA))
        .set('x-idempotency-key', randomUUID())
        .send({ amount: '400.00' }),
      request(app.getHttpServer())
        .post(`/api/v1/accounts/${accountId}/withdrawals`)
        .set(withCsrf(sessionA))
        .set('x-idempotency-key', randomUUID())
        .send({ amount: '400.00' }),
    ])

    const statuses = [r1.status, r2.status].toSorted()
    expect(statuses).toEqual([201, 422])
    const failedResponse = [r1, r2].find((res) => res.status === 422)
    expect(failedResponse?.body.errorCode).toBe(ErrorCode.ERR_INSUFFICIENT_FUNDS)

    const finalAcct = await request(app.getHttpServer())
      .get(`/api/v1/accounts/${accountId}`)
      .set(withCsrf(sessionA))
      .expect(200)
    expect(finalAcct.body.balance).toBe('-200.0000')
  })

  it('rejects CURRENT account openingDeposit > $50,000.00 with 422 ERR_DEPOSIT_CEILING_EXCEEDED and standalone aml.flagged outbox event', async () => {
    const accountsBefore = await db
      .select()
      .from(accounts)
      .where(eq(accounts.userId, lowRiskUserA.userId))

    const res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT', openingDeposit: '50000.01' })
      .expect(422)

    expect(res.body.errorCode).toBe(ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED)

    const accountsAfter = await db
      .select()
      .from(accounts)
      .where(eq(accounts.userId, lowRiskUserA.userId))
    expect(accountsAfter).toHaveLength(accountsBefore.length)

    const amlOutbox = await db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, lowRiskUserA.userId))
    const ceilingOutbox = amlOutbox.find((row) => row.eventType === 'aml.flagged')
    expect(ceilingOutbox).toBeDefined()
    expect(ceilingOutbox?.payload).toMatchObject({
      audit: {
        accountId: null,
        resourceId: null,
        reasonCode: ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED,
      },
    })
  })

  it('prevents multi-account SR-1.4 24h recovery cooldown write-skew race under concurrent transfers', async () => {
    const acc1Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT', openingDeposit: '500.00' })
      .expect(201)
    const acc2Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT', openingDeposit: '500.00' })
      .expect(201)
    const dest1Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionB))
      .send({ accountType: 'CURRENT', openingDeposit: '10.00' })
      .expect(201)
    const dest2Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionB))
      .send({ accountType: 'CURRENT', openingDeposit: '10.00' })
      .expect(201)

    await setRecoveryCooldown(seedClient, lowRiskUserA.userId, new Date(Date.now() + 86_400_000))
    const [r1, r2] = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/transfers')
        .set(withCsrf(sessionA))
        .set('x-idempotency-key', randomUUID())
        .send({
          fromAccountId: acc1Res.body.accountId as string,
          toAccountId: dest1Res.body.accountId as string,
          amount: '150.00',
        }),
      request(app.getHttpServer())
        .post('/api/v1/transfers')
        .set(withCsrf(sessionA))
        .set('x-idempotency-key', randomUUID())
        .send({
          fromAccountId: acc2Res.body.accountId as string,
          toAccountId: dest2Res.body.accountId as string,
          amount: '150.00',
        }),
    ])
    await setRecoveryCooldown(seedClient, lowRiskUserA.userId, null)

    expect([r1.status, r2.status].toSorted()).toEqual([201, 422])
    const failedResponse = [r1, r2].find((res) => res.status === 422)
    expect(failedResponse?.body.errorCode).toBe(ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT)
  })

  it('executes deadlock-free ACID transfers, enforces step-up MFA > $2,500 and 24h recovery cooldown, and conserves double-entry sums', async () => {
    const accARes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT', openingDeposit: '4000.00' })
      .expect(201)
    const accBRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionB))
      .send({ accountType: 'CURRENT', openingDeposit: '1000.00' })
      .expect(201)
    const accountA = accARes.body.accountId as string
    const accountB = accBRes.body.accountId as string

    // Self-transfer -> 422 ERR_SELF_TRANSFER_NOT_ALLOWED
    const selfRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', randomUUID())
      .send({ fromAccountId: accountA, toAccountId: accountA, amount: '10.00' })
      .expect(422)
    expect(selfRes.body.errorCode).toBe(ErrorCode.ERR_SELF_TRANSFER_NOT_ALLOWED)

    // > $2,500 without step-up MFA -> 403 ERR_STEP_UP_MFA_REQUIRED
    const noStepUpRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', randomUUID())
      .send({ fromAccountId: accountA, toAccountId: accountB, amount: '2500.01' })
      .expect(403)
    expect(noStepUpRes.body.errorCode).toBe(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)

    // Mint first real single-use step-up proof and verify single-use consumption + L1 conflict trade-off
    const conflictStepUpRes = await request(app.getHttpServer())
      .post('/api/v1/auth/mfa/step-up')
      .set(withCsrf(sessionA))
      .send({
        action: 'TRANSFER',
        totpCode: generateTotpAt(requireTotpSecret(lowRiskUserA), Date.now()),
        fromAccountId: accountA,
        toAccountId: accountB,
        amount: '2500.01',
      })
      .expect(200)
    const conflictStepUpToken = conflictStepUpRes.body.stepUpToken as string

    const conflictSpy = vi
      .spyOn(accountLedgerPort, 'applyTransferPosting')
      .mockRejectedValueOnce(new DomainError(ErrorCode.ERR_CONCURRENT_TX_CONFLICT))
    const conflictTransferRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', randomUUID())
      .set('x-step-up-token', conflictStepUpToken)
      .send({ fromAccountId: accountA, toAccountId: accountB, amount: '2500.01' })
      .expect(409)
    expect(conflictTransferRes.body.errorCode).toBe(ErrorCode.ERR_CONCURRENT_TX_CONFLICT)
    conflictSpy.mockRestore()

    // Replaying the consumed single-use step-up token after rollback fails (403 ERR_STEP_UP_MFA_REQUIRED)
    const replayTokenRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', randomUUID())
      .set('x-step-up-token', conflictStepUpToken)
      .send({ fromAccountId: accountA, toAccountId: accountB, amount: '2500.01' })
      .expect(403)
    expect(replayTokenRes.body.errorCode).toBe(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)

    // Mint fresh real step-up proof (using +30s window step) for payload-binding & transfer execution
    const stepUpMintRes = await request(app.getHttpServer())
      .post('/api/v1/auth/mfa/step-up')
      .set(withCsrf(sessionA))
      .send({
        action: 'TRANSFER',
        totpCode: generateTotpAt(requireTotpSecret(lowRiskUserA), Date.now() + 30_000),
        fromAccountId: accountA,
        toAccountId: accountB,
        amount: '2500.01',
      })
      .expect(200)
    const realStepUpToken = stepUpMintRes.body.stepUpToken as string

    // Mismatched amount fails without burning the valid token
    const mismatchAmountRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', randomUUID())
      .set('x-step-up-token', realStepUpToken)
      .send({ fromAccountId: accountA, toAccountId: accountB, amount: '2600.00' })
      .expect(403)
    expect(mismatchAmountRes.body.errorCode).toBe(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)

    // > $2,500 with valid real X-Step-Up-Token -> 201 + zero-sum double-entry legs
    const stepUpRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', randomUUID())
      .set('x-step-up-token', realStepUpToken)
      .send({ fromAccountId: accountA, toAccountId: accountB, amount: '2500.01' })
      .expect(201)

    const transferId = stepUpRes.body.transferId as string
    const txLegs = await db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.transactionId, transferId))
    expect(txLegs).toHaveLength(2)
    expect(txLegs.find((l) => l.side === 'DEBIT')?.amount).toBe('2500.0100')
    expect(txLegs.find((l) => l.side === 'CREDIT')?.amount).toBe('2500.0100')

    // Participant B can view transfer receipt; unrelated customer cannot; non-participant staff gets null balanceAfter
    const destReceipt = await request(app.getHttpServer())
      .get(`/api/v1/transfers/${transferId}`)
      .set(withCsrf(sessionB))
      .expect(200)
    expect(destReceipt.body.balanceAfter).toBe('3500.0100')

    const staffTransferReceipt = await request(app.getHttpServer())
      .get(`/api/v1/transfers/${transferId}`)
      .set(withCsrf(sessionStaff))
      .expect(200)
    expect(staffTransferReceipt.body.balanceAfter).toBeNull()

    const staffHistoryRes = await request(app.getHttpServer())
      .get(`/api/v1/transactions/history?accountId=${accountA}`)
      .set(withCsrf(sessionStaff))
      .expect(200)
    expect(staffHistoryRes.body.data.length).toBeGreaterThan(0)
    expect(staffHistoryRes.body.data[0].balanceAfter).toBeNull()

    await request(app.getHttpServer())
      .get(`/api/v1/transfers/${transferId}`)
      .set(withCsrf(sessionHighRisk))
      .expect(403)

    // Concurrent opposing transfers A -> B and B -> A (deadlock-free sorted locks)
    const [opp1, opp2] = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/transfers')
        .set(withCsrf(sessionA))
        .set('x-idempotency-key', randomUUID())
        .send({ fromAccountId: accountA, toAccountId: accountB, amount: '100.00' }),
      request(app.getHttpServer())
        .post('/api/v1/transfers')
        .set(withCsrf(sessionB))
        .set('x-idempotency-key', randomUUID())
        .send({ fromAccountId: accountB, toAccountId: accountA, amount: '50.00' }),
    ])
    expect(opp1.status).toBe(201)
    expect(opp2.status).toBe(201)

    // Real DB recovery cooldown $200/day cap enforced (auth_schema.users.recovery_cooldown_until)
    await setRecoveryCooldown(seedClient, lowRiskUserB.userId, new Date(Date.now() + 86_400_000))
    const cooldownRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(sessionB))
      .set('x-idempotency-key', randomUUID())
      .send({ fromAccountId: accountB, toAccountId: accountA, amount: '150.01' })
      .expect(422)
    expect(cooldownRes.body.errorCode).toBe(ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT)
    await setRecoveryCooldown(seedClient, lowRiskUserB.userId, null)

    // Verify ledger_transactions count and final conserved balances
    const aFinal = await request(app.getHttpServer())
      .get(`/api/v1/accounts/${accountA}`)
      .set(withCsrf(sessionA))
      .expect(200)
    const bFinal = await request(app.getHttpServer())
      .get(`/api/v1/accounts/${accountB}`)
      .set(withCsrf(sessionB))
      .expect(200)
    expect(aFinal.body.balance).toBe('1449.9900')
    expect(bFinal.body.balance).toBe('3550.0100')

    const ledgerRow = await db
      .select()
      .from(ledgerTransactions)
      .where(eq(ledgerTransactions.transactionId, transferId))
    expect(ledgerRow).toHaveLength(1)
  })

  it('supports payee lookup via toAccountNumber, step-up binding, uniform 422 boundary, self-transfer guard, and opposing concurrent deadlock safety (#138)', async () => {
    const fieldCrypto = app.get<FieldCryptoPort>(FIELD_CRYPTO_TOKEN)
    const passwordHasher = app.get<PasswordHasherPort>(PASSWORD_HASHER_TOKEN)
    const totpPort = app.get<TotpPort>(TOTP_PORT_TOKEN)
    const passwordHash = await passwordHasher.hash(TEST_PASSWORD)

    const senderUser = await seedAuthUser(seedClient, fieldCrypto, totpPort, passwordHash, {
      tag: 'num-sender',
      role: Role.CUSTOMER,
      mfaEnabled: true,
      kycVerified: true,
    })
    const receiverUser = await seedAuthUser(seedClient, fieldCrypto, totpPort, passwordHash, {
      tag: 'num-receiver',
      role: Role.CUSTOMER,
      mfaEnabled: false,
      kycVerified: true,
    })
    await Promise.all([
      riskPort.onboardCustomerProfile({
        userId: senderUser.userId,
        requestId: `${globalThis.e2ePrefix}_onb_num_s`,
        actorRole: Role.CUSTOMER,
        trustScoreComponents: { kycScore: 40, creditScore: 30, tenureScore: 20 },
      }),
      riskPort.onboardCustomerProfile({
        userId: receiverUser.userId,
        requestId: `${globalThis.e2ePrefix}_onb_num_r`,
        actorRole: Role.CUSTOMER,
        trustScoreComponents: { kycScore: 40, creditScore: 30, tenureScore: 20 },
      }),
    ])

    const [senderSession, receiverSession] = await Promise.all([
      loginTestUser(app, senderUser),
      loginTestUser(app, receiverUser),
    ])

    const senderAccRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(senderSession))
      .send({ accountType: 'CURRENT', openingDeposit: '4500.00' })
      .expect(201)
    const receiverAccRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(receiverSession))
      .send({ accountType: 'CURRENT', openingDeposit: '500.00' })
      .expect(201)
    const frozenReceiverAccRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(receiverSession))
      .send({ accountType: 'CURRENT', openingDeposit: '100.00' })
      .expect(201)

    const senderId = senderAccRes.body.accountId as string
    const senderNumber = senderAccRes.body.accountNumber as string
    const receiverId = receiverAccRes.body.accountId as string
    const receiverNumber = receiverAccRes.body.accountNumber as string
    const frozenReceiverId = frozenReceiverAccRes.body.accountId as string
    const frozenReceiverNumber = frozenReceiverAccRes.body.accountNumber as string

    await db
      .update(accounts)
      .set({ status: 'FROZEN', freezeReasonCode: 'FRAUD_SUSPECTED' })
      .where(eq(accounts.accountId, frozenReceiverId))

    // 1. Standard <= $2,500 transfer using toAccountNumber (no owner name exposed)
    const numTransferRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(senderSession))
      .set('x-idempotency-key', randomUUID())
      .send({
        fromAccountId: senderId,
        toAccountNumber: receiverNumber,
        amount: '150.00',
        referenceNote: 'Account number lookup',
      })
      .expect(201)
    expect(numTransferRes.body.toAccountId).toBe(receiverId)
    expect(numTransferRes.body.amount).toBe('150.0000')
    expect(numTransferRes.body.balanceAfter).toBe('4350.0000')
    expect(numTransferRes.body).not.toHaveProperty('toOwnerName')
    expect(numTransferRes.body).not.toHaveProperty('ownerName')

    // 2. High-value > $2,500 transfer with step-up bound to toAccountNumber + cross-field mismatch check
    const stepUpByNumberRes = await request(app.getHttpServer())
      .post('/api/v1/auth/mfa/step-up')
      .set(withCsrf(senderSession))
      .send({
        action: 'TRANSFER',
        totpCode: generateTotpAt(requireTotpSecret(senderUser), Date.now()),
        fromAccountId: senderId,
        toAccountNumber: receiverNumber,
        amount: '2600.00',
      })
      .expect(200)
    const numberBoundToken = stepUpByNumberRes.body.stepUpToken as string

    const mismatchFieldRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(senderSession))
      .set('x-idempotency-key', randomUUID())
      .set('x-step-up-token', numberBoundToken)
      .send({
        fromAccountId: senderId,
        toAccountId: receiverId,
        amount: '2600.00',
      })
      .expect(403)
    expect(mismatchFieldRes.body.errorCode).toBe(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)

    const highValueNumRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(senderSession))
      .set('x-idempotency-key', randomUUID())
      .set('x-step-up-token', numberBoundToken)
      .send({
        fromAccountId: senderId,
        toAccountNumber: receiverNumber,
        amount: '2600.00',
      })
      .expect(201)
    expect(highValueNumRes.body.toAccountId).toBe(receiverId)
    expect(highValueNumRes.body.balanceAfter).toBe('1750.0000')

    // 3. Unknown and FROZEN toAccountNumber both return uniform 422 ERR_INVALID_DESTINATION_ACCOUNT
    const unknownDestRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(senderSession))
      .set('x-idempotency-key', randomUUID())
      .send({ fromAccountId: senderId, toAccountNumber: 'SIGMA-UNKNOWN999', amount: '10.00' })
      .expect(422)
    expect(unknownDestRes.body.errorCode).toBe(ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT)

    const frozenDestRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(senderSession))
      .set('x-idempotency-key', randomUUID())
      .send({ fromAccountId: senderId, toAccountNumber: frozenReceiverNumber, amount: '10.00' })
      .expect(422)
    expect(frozenDestRes.body.errorCode).toBe(ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT)

    // 4. Self-transfer via own accountNumber -> 422 ERR_SELF_TRANSFER_NOT_ALLOWED
    const selfByNumberRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(senderSession))
      .set('x-idempotency-key', randomUUID())
      .send({ fromAccountId: senderId, toAccountNumber: senderNumber, amount: '10.00' })
      .expect(422)
    expect(selfByNumberRes.body.errorCode).toBe(ErrorCode.ERR_SELF_TRANSFER_NOT_ALLOWED)

    // 5. XOR contract violations (neither or both) -> 422 ERR_VALIDATION_FAILED
    const neitherDestRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(senderSession))
      .set('x-idempotency-key', randomUUID())
      .send({ fromAccountId: senderId, amount: '10.00' })
      .expect(422)
    expect(neitherDestRes.body.errorCode).toBe(ErrorCode.ERR_VALIDATION_FAILED)

    const bothDestRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(withCsrf(senderSession))
      .set('x-idempotency-key', randomUUID())
      .send({
        fromAccountId: senderId,
        toAccountId: receiverId,
        toAccountNumber: receiverNumber,
        amount: '10.00',
      })
      .expect(422)
    expect(bothDestRes.body.errorCode).toBe(ErrorCode.ERR_VALIDATION_FAILED)

    // 6. Opposing concurrent transfers (A -> B via toAccountNumber and B -> A via toAccountId) without deadlock
    const [oppByNum, oppById] = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/transfers')
        .set(withCsrf(senderSession))
        .set('x-idempotency-key', randomUUID())
        .send({ fromAccountId: senderId, toAccountNumber: receiverNumber, amount: '50.00' }),
      request(app.getHttpServer())
        .post('/api/v1/transfers')
        .set(withCsrf(receiverSession))
        .set('x-idempotency-key', randomUUID())
        .send({ fromAccountId: receiverId, toAccountId: senderId, amount: '25.00' }),
    ])
    expect(oppByNum.status).toBe(201)
    expect(oppById.status).toBe(201)

    const [senderAfter, receiverAfter] = await Promise.all([
      request(app.getHttpServer())
        .get(`/api/v1/accounts/${senderId}`)
        .set(withCsrf(senderSession))
        .expect(200),
      request(app.getHttpServer())
        .get(`/api/v1/accounts/${receiverId}`)
        .set(withCsrf(receiverSession))
        .expect(200),
    ])
    expect(senderAfter.body.balance).toBe('1725.0000')
    expect(receiverAfter.body.balance).toBe('3275.0000')
  })
})
