import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { Test } from '@nestjs/testing'
import {
  accountStateTransitionResponseSchema,
  adminAccountLookupResponseSchema,
  financialSummaryReportResponseSchema,
  riskExposureReportResponseSchema,
  securityAuditReportResponseSchema,
} from '@workspace/contracts/admin'
import { auditLogs, outboxEvents } from '@workspace/database/audit'
import { and, eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { DB_POOL_TOKEN, DB_TOKEN, REPORTING_DB_POOL_TOKEN } from '@/app/database/database.tokens.js'
import { configureApp } from '@/create-app.js'
import { FIELD_CRYPTO_TOKEN } from '@/modules/auth/application/ports/field-crypto.port.js'
import { PASSWORD_HASHER_TOKEN } from '@/modules/auth/application/ports/password-hasher.port.js'
import { TOTP_PORT_TOKEN } from '@/modules/auth/application/ports/totp.port.js'
import {
  decodeBase32,
  generateHotpForStep,
} from '@/modules/auth/infrastructure/adapters/rfc6238-totp.adapter.js'
import { OutboxWorkerService } from '@/modules/outbox/application/services/outbox-worker.service.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { connectTestDatabase } from './support/database.js'

import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type { PasswordHasherPort } from '@/modules/auth/application/ports/password-hasher.port.js'
import type { TotpPort } from '@/modules/auth/application/ports/totp.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { Client, Pool } from 'pg'
import type { Response as SupertestResponse } from 'supertest'

const SEED_SQL_URL = new URL('../../../../../docs/database/seed.sql', import.meta.url)
const TEST_PASSWORD = 'SigmaBankPassword123!'

interface SeededUser {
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

function parseAuthCookies(rawSetCookie: string[] | string | undefined): AuthSession {
  const entries = Array.isArray(rawSetCookie) ? rawSetCookie : rawSetCookie ? [rawSetCookie] : []
  const sessionPair = entries.find((c) => c.startsWith('sigma_session='))?.split(';', 1)[0]
  const csrfPair = entries.find((c) => c.startsWith('sigma_csrf='))?.split(';', 1)[0]
  if (!sessionPair || !csrfPair) {
    throw new Error('Expected auth session and CSRF cookies from login.')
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

function parseBinaryResponse(
  res: SupertestResponse,
  callback: (err: Error | null, body: Buffer) => void,
): void {
  const chunks: Buffer[] = []
  const stream = res as unknown as NodeJS.ReadableStream
  stream.on('data', (chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  })
  stream.on('end', () => callback(null, Buffer.concat(chunks)))
  stream.on('error', (err: Error) => callback(err, Buffer.alloc(0)))
}

async function seedAuthUser(
  client: Client,
  fieldCrypto: FieldCryptoPort,
  totpPort: TotpPort,
  passwordHash: string,
  options: { readonly tag: string; readonly role: RoleValue; readonly mfaEnabled: boolean },
): Promise<SeededUser> {
  const userId = randomUUID()
  const email =
    `${globalThis.e2ePrefix}_${options.tag}_${userId.slice(0, 6)}@sigma.test`.toLowerCase()
  await client.query(
    `INSERT INTO auth_schema.users
       (user_id, email, full_name, phone_number, password_hash, role, auth_status, mfa_enabled, kyc_verified, kyc_id_encrypted)
     VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', $7, true, $8)`,
    [
      userId,
      email,
      `Sigma ${options.tag}`,
      fieldCrypto.encrypt('+15550100001'),
      passwordHash,
      options.role,
      options.mfaEnabled,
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

  return { userId, email, role: options.role, totpSecret }
}

async function loginUser(app: NestExpressApplication, user: SeededUser): Promise<AuthSession> {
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

async function drainUntilAuditAction(
  worker: OutboxWorkerService,
  db: NodePgDatabase<Record<string, unknown>>,
  accountId: string,
  action: string,
): Promise<void> {
  for (let round = 0; round < 30; round++) {
    // oxlint-disable-next-line no-await-in-loop
    const batch = await worker.processBatch(100)
    // oxlint-disable-next-line no-await-in-loop
    const rows = await db
      .select({ auditId: auditLogs.auditId })
      .from(auditLogs)
      .where(and(eq(auditLogs.accountId, accountId), eq(auditLogs.action, action)))
      .limit(1)
    if (rows.length > 0 || batch.stoppedEarly) {
      break
    }
  }
}

describe('admin governance & sigma_reporting views HTTP + PG18 E2E (SR-1.5, SR-4.1..4.4, ADR 0013)', () => {
  let app: NestExpressApplication
  let seedClient: Client
  let db: NodePgDatabase<Record<string, unknown>>
  let appPool: Pool
  let reportingPool: Pool
  let outboxWorker: OutboxWorkerService
  let riskPort: RiskEvaluationPort

  let customer: SeededUser
  let staffUser: SeededUser
  let auditorUser: SeededUser
  let customerSession: AuthSession
  let staffSession: AuthSession
  let auditorSession: AuthSession

  let prevRateAuth: string | undefined
  let prevRateDefault: string | undefined
  let prevRatePrefix: string | undefined

  beforeAll(async () => {
    prevRateAuth = process.env['RATE_LIMIT_AUTH_MAX']
    prevRateDefault = process.env['RATE_LIMIT_DEFAULT_MAX']
    prevRatePrefix = process.env['RATE_LIMIT_KEY_PREFIX']
    process.env['RATE_LIMIT_AUTH_MAX'] = '200'
    process.env['RATE_LIMIT_DEFAULT_MAX'] = '500'
    process.env['RATE_LIMIT_KEY_PREFIX'] = `${globalThis.e2ePrefix}_adm`
    process.env['JWT_SECRET'] ??= 'test-secret-key-min-32-characters-long'
    process.env['COOKIE_SECRET'] ??= 'test-cookie-secret-min-32-characters-long'
    process.env['MFA_ENCRYPTION_KEY'] ??= 'dGVzdC1tZmEtZW5jcnlwdGlvbi1rZXktMzItYnl0ZXM='
    process.env['BACKUP_CODE_PEPPER'] ??= 'test-backup-code-pepper-min-32-chars'

    seedClient = await connectTestDatabase(
      process.env['MIGRATOR_DATABASE_URL'] ? 'MIGRATOR_DATABASE_URL' : 'DATABASE_URL',
    )
    await seedClient.query('SELECT pg_advisory_lock(401001)')
    try {
      await seedClient.query(readFileSync(fileURLToPath(SEED_SQL_URL), 'utf8'))
    } finally {
      await seedClient.query('SELECT pg_advisory_unlock(401001)').catch(() => undefined)
    }

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile()

    app = moduleRef.createNestApplication<NestExpressApplication>()
    configureApp(app)
    await app.init()

    db = app.get<NodePgDatabase<Record<string, unknown>>>(DB_TOKEN)
    appPool = app.get<Pool>(DB_POOL_TOKEN)
    reportingPool = app.get<Pool>(REPORTING_DB_POOL_TOKEN)
    outboxWorker = app.get(OutboxWorkerService)
    riskPort = app.get<RiskEvaluationPort>(RISK_EVALUATION_PORT_TOKEN)

    const fieldCrypto = app.get<FieldCryptoPort>(FIELD_CRYPTO_TOKEN)
    const passwordHasher = app.get<PasswordHasherPort>(PASSWORD_HASHER_TOKEN)
    const totpPort = app.get<TotpPort>(TOTP_PORT_TOKEN)
    const passwordHash = await passwordHasher.hash(TEST_PASSWORD)

    customer = await seedAuthUser(seedClient, fieldCrypto, totpPort, passwordHash, {
      tag: 'adm-cust',
      role: Role.CUSTOMER,
      mfaEnabled: false,
    })
    staffUser = await seedAuthUser(seedClient, fieldCrypto, totpPort, passwordHash, {
      tag: 'adm-staff',
      role: Role.BANK_STAFF,
      mfaEnabled: true,
    })
    auditorUser = await seedAuthUser(seedClient, fieldCrypto, totpPort, passwordHash, {
      tag: 'adm-audit',
      role: Role.ADMIN_AUDITOR,
      mfaEnabled: true,
    })

    await riskPort.onboardCustomerProfile({
      userId: customer.userId,
      requestId: `${globalThis.e2ePrefix}_onb_adm`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 30, creditScore: 20, tenureScore: 10 },
    })

    customerSession = await loginUser(app, customer)
    staffSession = await loginUser(app, staffUser)
    auditorSession = await loginUser(app, auditorUser)
  })

  afterAll(async () => {
    if (app) {
      await app.close()
    }
    if (seedClient) {
      await seedClient.end()
    }
    if (prevRateAuth === undefined) delete process.env['RATE_LIMIT_AUTH_MAX']
    else process.env['RATE_LIMIT_AUTH_MAX'] = prevRateAuth
    if (prevRateDefault === undefined) delete process.env['RATE_LIMIT_DEFAULT_MAX']
    else process.env['RATE_LIMIT_DEFAULT_MAX'] = prevRateDefault
    if (prevRatePrefix === undefined) delete process.env['RATE_LIMIT_KEY_PREFIX']
    else process.env['RATE_LIMIT_KEY_PREFIX'] = prevRatePrefix
  })

  it('rejects CUSTOMER with 403 ERR_FORBIDDEN_ROLE on all 5 governance & reporting endpoints', async () => {
    const fakeAcc = randomUUID()
    const routes = [
      request(app.getHttpServer())
        .post(`/api/v1/accounts/${fakeAcc}/freeze`)
        .set(withCsrf(customerSession))
        .set('if-match', '"v1"')
        .send({ reasonCode: 'FRAUD' }),
      request(app.getHttpServer())
        .post(`/api/v1/accounts/${fakeAcc}/unfreeze`)
        .set(withCsrf(customerSession))
        .set('if-match', '"v2"')
        .send({ reasonCode: 'CLEAR', complianceReference: 'COMP-1' }),
      request(app.getHttpServer())
        .get(
          '/api/v1/admin/reports/financial-summary?from=2026-12-01T00:00:00.000Z&to=2026-12-12T23:59:59.999Z',
        )
        .set(withCsrf(customerSession)),
      request(app.getHttpServer())
        .get(
          '/api/v1/admin/reports/security-audit?from=2026-12-01T00:00:00.000Z&to=2026-12-12T23:59:59.999Z',
        )
        .set(withCsrf(customerSession)),
      request(app.getHttpServer())
        .get('/api/v1/admin/reports/risk-exposure')
        .set(withCsrf(customerSession)),
      request(app.getHttpServer())
        .get(`/api/v1/admin/accounts?userId=${customer.userId}`)
        .set(withCsrf(customerSession)),
    ]

    for (const reqPromise of routes) {
      // oxlint-disable-next-line no-await-in-loop
      const res = await reqPromise.expect(403)
      expect(res.body.errorCode).toBe(ErrorCode.ERR_FORBIDDEN_ROLE)
    }
  })

  it('enforces freeze preconditions, step-up MFA, session revocation, frozen debit lock & BANK_STAFF-only unfreeze', async () => {
    const createAccRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(customerSession))
      .send({ accountType: 'CURRENT', openingDeposit: '800.00' })
      .expect(201)
    const accountId = createAccRes.body.accountId as string
    const initialEtag = createAccRes.headers['etag'] as string
    expect(initialEtag).toBe('"v1"')

    // Missing If-Match -> 428
    const missingEtagRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/freeze`)
      .set(withCsrf(auditorSession))
      .send({ reasonCode: 'FRAUD_SUSPECTED' })
      .expect(428)
    expect(missingEtagRes.body.errorCode).toBe(ErrorCode.ERR_PRECONDITION_REQUIRED)

    // Weak If-Match -> 412
    const weakEtagRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/freeze`)
      .set(withCsrf(auditorSession))
      .set('if-match', 'W/"v1"')
      .send({ reasonCode: 'FRAUD_SUSPECTED' })
      .expect(412)
    expect(weakEtagRes.body.errorCode).toBe(ErrorCode.ERR_PRECONDITION_FAILED)

    // Mint valid step-up token for ADMIN_AUDITOR
    const auditorTotp = auditorUser.totpSecret
    if (!auditorTotp) throw new Error('Expected auditor TOTP secret')
    const stepUpRes = await request(app.getHttpServer())
      .post('/api/v1/auth/mfa/step-up')
      .set(withCsrf(auditorSession))
      .send({
        action: 'ACCOUNT_FREEZE',
        totpCode: generateTotpAt(auditorTotp, Date.now()),
        accountId,
        reasonCode: 'FRAUD_SUSPECTED',
      })
      .expect(200)
    const freezeStepUpToken = stepUpRes.body.stepUpToken as string

    // Missing X-Step-Up-Token returns 403 ERR_STEP_UP_MFA_REQUIRED even for a non-existent accountId (no oracle)
    const missingTokenMissingAcc = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${randomUUID()}/freeze`)
      .set(withCsrf(auditorSession))
      .set('if-match', '"v1"')
      .send({ reasonCode: 'FRAUD_SUSPECTED' })
      .expect(403)
    expect(missingTokenMissingAcc.body.errorCode).toBe(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)

    // Missing X-Step-Up-Token on real account -> 403 ERR_STEP_UP_MFA_REQUIRED
    const noMfaRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/freeze`)
      .set(withCsrf(auditorSession))
      .set('if-match', '"v1"')
      .send({ reasonCode: 'FRAUD_SUSPECTED' })
      .expect(403)
    expect(noMfaRes.body.errorCode).toBe(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)

    // Stale ETag with valid step-up token -> 412 WITHOUT burning the single-use step-up token
    await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/freeze`)
      .set(withCsrf(auditorSession))
      .set('if-match', '"v99"')
      .set('x-step-up-token', freezeStepUpToken)
      .send({ reasonCode: 'FRAUD_SUSPECTED' })
      .expect(412)

    // Valid freeze with exact ETag and preserved step-up token -> 200, ETag "v2", sessionsRevoked: true
    const freezeRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/freeze`)
      .set(withCsrf(auditorSession))
      .set('if-match', '"v1"')
      .set('x-step-up-token', freezeStepUpToken)
      .send({ reasonCode: 'FRAUD_SUSPECTED', notes: 'Flagged high-velocity activity' })
      .expect(200)
    const freezeBody = accountStateTransitionResponseSchema.parse(freezeRes.body)
    expect(freezeBody.previousStatus).toBe('ACTIVE')
    expect(freezeBody.accountStatus).toBe('FROZEN')
    expect(freezeBody.version).toBe(2)
    expect(freezeBody.sessionsRevoked).toBe(true)
    expect(freezeRes.headers['etag']).toBe('"v2"')

    // Customer's active session MUST immediately return 401 on subsequent request (SR-4.4)
    await request(app.getHttpServer())
      .get('/api/v1/accounts/me')
      .set(withCsrf(customerSession))
      .expect(401)

    // Stale ETag on already-FROZEN account returns 412 before 409; fresh ETag returns 409 (H4)
    const secondFreezeStepUp = await request(app.getHttpServer())
      .post('/api/v1/auth/mfa/step-up')
      .set(withCsrf(auditorSession))
      .send({
        action: 'ACCOUNT_FREEZE',
        totpCode: generateTotpAt(auditorTotp, Date.now() + 30_000),
        accountId,
        reasonCode: 'FRAUD_SUSPECTED',
      })
      .expect(200)
    const secondStepUpToken = secondFreezeStepUp.body.stepUpToken as string

    const staleFreezeOnFrozen = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/freeze`)
      .set(withCsrf(auditorSession))
      .set('if-match', '"v1"')
      .set('x-step-up-token', secondStepUpToken)
      .send({ reasonCode: 'FRAUD_SUSPECTED' })
      .expect(412)
    expect(staleFreezeOnFrozen.body.errorCode).toBe(ErrorCode.ERR_PRECONDITION_FAILED)

    const currentFreezeOnFrozen = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/freeze`)
      .set(withCsrf(auditorSession))
      .set('if-match', '"v2"')
      .set('x-step-up-token', secondStepUpToken)
      .send({ reasonCode: 'FRAUD_SUSPECTED' })
      .expect(409)
    expect(currentFreezeOnFrozen.body.errorCode).toBe(ErrorCode.ERR_ACCOUNT_STATE_INVALID)

    // ADMIN_AUDITOR is forbidden from unfreezing (ADR 0013 separation of duties)
    const auditorUnfreezeRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/unfreeze`)
      .set(withCsrf(auditorSession))
      .set('if-match', '"v2"')
      .send({ reasonCode: 'COMPLIANCE_CLEARED', complianceReference: 'COMP-2026-001' })
      .expect(403)
    expect(auditorUnfreezeRes.body.errorCode).toBe(ErrorCode.ERR_FORBIDDEN_ROLE)

    // While FROZEN the owner cannot sign in (UC-01 1a, ADR 0015, #126)
    const frozenLoginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: customer.email, password: TEST_PASSWORD })
      .expect(403)
    expect(frozenLoginRes.body.errorCode).toBe(ErrorCode.ERR_ACCOUNT_FROZEN)

    // BANK_STAFF with stale ETag gets 412, then succeeds with "v2" -> ETag "v3"
    await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/unfreeze`)
      .set(withCsrf(staffSession))
      .set('if-match', '"v1"')
      .send({ reasonCode: 'COMPLIANCE_CLEARED', complianceReference: 'COMP-2026-001' })
      .expect(412)

    const unfreezeRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/unfreeze`)
      .set(withCsrf(staffSession))
      .set('if-match', '"v2"')
      .send({
        reasonCode: 'COMPLIANCE_CLEARED',
        complianceReference: 'COMP-2026-001',
        approverNote: 'Identity docs confirmed',
      })
      .expect(200)
    const unfreezeBody = accountStateTransitionResponseSchema.parse(unfreezeRes.body)
    expect(unfreezeBody.previousStatus).toBe('FROZEN')
    expect(unfreezeBody.accountStatus).toBe('ACTIVE')
    expect(unfreezeBody.version).toBe(3)
    expect(unfreezeRes.headers['etag']).toBe('"v3"')

    // Stale ETag on already-ACTIVE account returns 412 before 409; fresh ETag returns 409 (H4)
    const staleUnfreezeOnActive = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/unfreeze`)
      .set(withCsrf(staffSession))
      .set('if-match', '"v2"')
      .send({ reasonCode: 'COMPLIANCE_CLEARED', complianceReference: 'COMP-2026-001' })
      .expect(412)
    expect(staleUnfreezeOnActive.body.errorCode).toBe(ErrorCode.ERR_PRECONDITION_FAILED)

    const currentUnfreezeOnActive = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/unfreeze`)
      .set(withCsrf(staffSession))
      .set('if-match', '"v3"')
      .send({ reasonCode: 'COMPLIANCE_CLEARED', complianceReference: 'COMP-2026-001' })
      .expect(409)
    expect(currentUnfreezeOnActive.body.errorCode).toBe(ErrorCode.ERR_ACCOUNT_STATE_INVALID)

    // No other frozen account: the owner signs in and transacts again
    const reloginCustomer = await loginUser(app, customer)
    await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/withdrawals`)
      .set(withCsrf(reloginCustomer))
      .set('x-idempotency-key', randomUUID())
      .send({ amount: '10.00' })
      .expect(201)

    await drainUntilAuditAction(outboxWorker, db, accountId, 'account.unfrozen')

    // Query audit trail generated by freeze & unfreeze via security-audit report
    const windowFrom = new Date(Date.now() - 3_600_000).toISOString()
    const windowTo = new Date(Date.now() + 3_600_000).toISOString()
    const auditPage1 = await request(app.getHttpServer())
      .get(
        `/api/v1/admin/reports/security-audit?from=${encodeURIComponent(windowFrom)}&to=${encodeURIComponent(windowTo)}&action=account.frozen&pageSize=10`,
      )
      .set(withCsrf(auditorSession))
      .expect(200)
    const parsedAudit1 = securityAuditReportResponseSchema.parse(auditPage1.body)
    expect(
      parsedAudit1.entries.data.some(
        (e) => e.accountId === accountId && e.action === 'account.frozen',
      ),
    ).toBe(true)
  })

  it('executes all 3 reports exclusively on sigma_reporting pool with JSON, CSV, and PDF + SHA-256 verification', async () => {
    // Seed a risky negative-NRP evaluation row on our isolated customer for risk-exposure coverage
    const riskProfile = await riskPort.getRiskProfileByUserId(customer.userId)
    if (!riskProfile) throw new Error('Expected customer risk profile')
    const snapshotAccountId = randomUUID()
    await seedClient.query(
      `INSERT INTO risk_schema.el_nrp_snapshots
         (risk_profile_id, user_id, account_id, billing_cycle, probability_of_default, exposure_at_default, loss_given_default, expected_loss, gross_profit, net_risk_adjusted_profit, overdraft_suspended, trust_score, risk_tier, consecutive_negative_cycles, evaluated_at)
       VALUES ($1, $2, $3, '2026-12', '0.2500', '400.0000', '0.7500', '75.0000', '40.0000', '-35.0000', true, 40, 'HIGH', 2, now())
       ON CONFLICT (account_id, billing_cycle) DO UPDATE
         SET net_risk_adjusted_profit = '-35.0000', expected_loss = '75.0000'`,
      [riskProfile.riskProfileId, customer.userId, snapshotAccountId],
    )
    await seedClient.query(
      `UPDATE risk_schema.trust_profiles
          SET trust_score = 40,
              risk_tier = 'HIGH',
              probability_of_default = '0.2500',
              consecutive_negative_cycles = 2,
              overdraft_suspended = true,
              last_evaluated_cycle = '2026-12'
        WHERE risk_profile_id = $1`,
      [riskProfile.riskProfileId],
    )

    const reportingQuerySpy = vi.spyOn(reportingPool, 'query')
    const appQuerySpy = vi.spyOn(appPool, 'query')

    const from = '2026-01-01T00:00:00.000Z'
    const to = '2027-01-01T00:00:00.000Z'

    // Invalid date range -> 422 ERR_INVALID_DATE_RANGE
    const invalidRange = await request(app.getHttpServer())
      .get(
        `/api/v1/admin/reports/financial-summary?from=${encodeURIComponent(to)}&to=${encodeURIComponent(from)}`,
      )
      .set(withCsrf(auditorSession))
      .expect(422)
    expect(invalidRange.body.errorCode).toBe(ErrorCode.ERR_INVALID_DATE_RANGE)

    // Invalid cursor -> 422 ERR_VALIDATION_FAILED
    const badCursor = await request(app.getHttpServer())
      .get(
        `/api/v1/admin/reports/security-audit?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&cursor=bad-cursor`,
      )
      .set(withCsrf(auditorSession))
      .expect(422)
    expect(badCursor.body.errorCode).toBe(ErrorCode.ERR_VALIDATION_FAILED)

    reportingQuerySpy.mockClear()
    appQuerySpy.mockClear()

    // 1. JSON format across all 3 report views
    const finJson = await request(app.getHttpServer())
      .get(
        `/api/v1/admin/reports/financial-summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      )
      .set(withCsrf(staffSession))
      .expect(200)
    financialSummaryReportResponseSchema.parse(finJson.body)

    const secPage1 = await request(app.getHttpServer())
      .get(
        `/api/v1/admin/reports/security-audit?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&pageSize=1`,
      )
      .set(withCsrf(auditorSession))
      .expect(200)
    const parsedSec1 = securityAuditReportResponseSchema.parse(secPage1.body)
    expect(parsedSec1.entries.nextCursor).not.toBeNull()
    const secPage2 = await request(app.getHttpServer())
      .get(
        `/api/v1/admin/reports/security-audit?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&pageSize=1&cursor=${encodeURIComponent(String(parsedSec1.entries.nextCursor))}`,
      )
      .set(withCsrf(auditorSession))
      .expect(200)
    const parsedSec2 = securityAuditReportResponseSchema.parse(secPage2.body)
    expect(parsedSec2.entries.data[0]?.eventId).not.toBe(parsedSec1.entries.data[0]?.eventId)

    const riskJson = await request(app.getHttpServer())
      .get('/api/v1/admin/reports/risk-exposure?tier=HIGH&negativeNrpOnly=true')
      .set(withCsrf(auditorSession))
      .expect(200)
    const parsedRisk = riskExposureReportResponseSchema.parse(riskJson.body)
    expect(
      parsedRisk.flaggedProfiles.some(
        (p) => p.userId === customer.userId && p.netRiskAdjustedProfit === '-35.0000',
      ),
    ).toBe(true)

    // Verify reporting pool executed the report queries and primary sigma_app pool was NEVER queried by reports
    expect(reportingQuerySpy.mock.calls.length).toBeGreaterThanOrEqual(3)
    const appSqlStrings = appQuerySpy.mock.calls.map((c) => String(c[0]))
    expect(
      appSqlStrings.some(
        (sql) =>
          sql.includes('v_financial_summary') ||
          sql.includes('v_security_audit') ||
          sql.includes('v_risk_exposure'),
      ),
    ).toBe(false)

    reportingQuerySpy.mockRestore()
    appQuerySpy.mockRestore()

    // 2. CSV & PDF exports + exact X-Content-SHA256 verification on all 3 report routes
    const exportUrls = [
      `/api/v1/admin/reports/financial-summary?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      `/api/v1/admin/reports/security-audit?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&pageSize=10`,
      '/api/v1/admin/reports/risk-exposure?negativeNrpOnly=true',
    ]

    for (const baseUrl of exportUrls) {
      // oxlint-disable-next-line no-await-in-loop
      const csvRes = await request(app.getHttpServer())
        .get(`${baseUrl}&format=csv`)
        .set(withCsrf(auditorSession))
        .buffer(true)
        .parse(parseBinaryResponse)
        .expect(200)
      expect(csvRes.headers['content-type']).toMatch(/^text\/csv/u)
      expect(csvRes.headers['content-disposition']).toContain('attachment; filename=')
      expect(csvRes.headers['cache-control']).toBe('no-store')
      const csvBuffer = csvRes.body as Buffer
      expect(csvRes.headers['x-content-sha256']).toBe(
        createHash('sha256').update(csvBuffer).digest('hex'),
      )

      // oxlint-disable-next-line no-await-in-loop
      const pdfRes = await request(app.getHttpServer())
        .get(`${baseUrl}&format=pdf`)
        .set(withCsrf(auditorSession))
        .buffer(true)
        .parse(parseBinaryResponse)
        .expect(200)
      expect(pdfRes.headers['content-type']).toMatch(/^application\/pdf/u)
      expect(pdfRes.headers['content-disposition']).toContain('attachment; filename=')
      expect(pdfRes.headers['cache-control']).toBe('no-store')
      const pdfBuffer = pdfRes.body as Buffer
      const pdfText = pdfBuffer.toString('latin1')
      expect(pdfText.startsWith('%PDF-1.4\n')).toBe(true)
      expect(pdfText.endsWith('%%EOF\n')).toBe(true)
      expect(pdfRes.headers['x-content-sha256']).toBe(
        createHash('sha256').update(pdfBuffer).digest('hex'),
      )
    }

    // 3. H5: Real auth.account_locked lockout event increments security-audit summary.lockoutCount
    const fieldCrypto = app.get<FieldCryptoPort>(FIELD_CRYPTO_TOKEN)
    const passwordHasher = app.get<PasswordHasherPort>(PASSWORD_HASHER_TOKEN)
    const totpPort = app.get<TotpPort>(TOTP_PORT_TOKEN)
    const lockedTarget = await seedAuthUser(
      seedClient,
      fieldCrypto,
      totpPort,
      await passwordHasher.hash(TEST_PASSWORD),
      { tag: 'adm-lock', role: Role.CUSTOMER, mfaEnabled: false },
    )
    for (let attempt = 0; attempt < 3; attempt++) {
      // oxlint-disable-next-line no-await-in-loop
      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: lockedTarget.email, password: 'WrongPassword123!' })
    }
    for (let round = 0; round < 30; round++) {
      // oxlint-disable-next-line no-await-in-loop
      const b = await outboxWorker.processBatch(100)
      if (b.stoppedEarly) break
    }
    const lockoutAuditRes = await request(app.getHttpServer())
      .get(
        `/api/v1/admin/reports/security-audit?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&action=auth.account_locked`,
      )
      .set(withCsrf(auditorSession))
      .expect(200)
    expect(lockoutAuditRes.body.summary.lockoutCount).toBeGreaterThanOrEqual(1)

    // 4. H6b: risk-exposure CSV with negativeNrpOnly=false exports healthy non-flagged profiles too
    const healthyCust = await seedAuthUser(
      seedClient,
      fieldCrypto,
      totpPort,
      await passwordHasher.hash(TEST_PASSWORD),
      { tag: 'adm-hlth', role: Role.CUSTOMER, mfaEnabled: false },
    )
    await riskPort.onboardCustomerProfile({
      userId: healthyCust.userId,
      requestId: `${globalThis.e2ePrefix}_onb_hlth`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 40, creditScore: 35, tenureScore: 25 },
    })
    const fullRiskCsv = await request(app.getHttpServer())
      .get('/api/v1/admin/reports/risk-exposure?negativeNrpOnly=false&format=csv')
      .set(withCsrf(auditorSession))
      .buffer(true)
      .parse(parseBinaryResponse)
      .expect(200)
    expect((fullRiskCsv.body as Buffer).toString('utf8')).toContain(healthyCust.userId)
  })

  it('supports exact-match GET /api/v1/admin/accounts lookup by accountNumber or userId with RBAC, audit logging, and If-Match freeze handoff (#138)', async () => {
    // Seed a fresh customer with two accounts to verify multi-account userId drilldown and clean freeze handoff
    const fieldCrypto = app.get<FieldCryptoPort>(FIELD_CRYPTO_TOKEN)
    const passwordHasher = app.get<PasswordHasherPort>(PASSWORD_HASHER_TOKEN)
    const totpPort = app.get<TotpPort>(TOTP_PORT_TOKEN)
    const passwordHash = await passwordHasher.hash(TEST_PASSWORD)
    const targetCust = await seedAuthUser(seedClient, fieldCrypto, totpPort, passwordHash, {
      tag: 'adm-lkp',
      role: Role.CUSTOMER,
      mfaEnabled: false,
    })
    await riskPort.onboardCustomerProfile({
      userId: targetCust.userId,
      requestId: `${globalThis.e2ePrefix}_onb_lkp`,
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 40, creditScore: 30, tenureScore: 20 },
    })
    const targetSession = await loginUser(app, targetCust)

    const acc1Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(targetSession))
      .send({ accountType: 'CURRENT', openingDeposit: '300.00' })
      .expect(201)
    const acc2Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(targetSession))
      .send({ accountType: 'SAVINGS', openingDeposit: '200.00' })
      .expect(201)
    const acc1Id = acc1Res.body.accountId as string
    const acc1Number = acc1Res.body.accountNumber as string
    const acc2Id = acc2Res.body.accountId as string

    // 1. CUSTOMER -> 403 ERR_FORBIDDEN_ROLE
    const forbiddenRes = await request(app.getHttpServer())
      .get(`/api/v1/admin/accounts?accountNumber=${encodeURIComponent(acc1Number)}`)
      .set(withCsrf(targetSession))
      .expect(403)
    expect(forbiddenRes.body.errorCode).toBe(ErrorCode.ERR_FORBIDDEN_ROLE)

    // 2. Query validation failures (missing, both, partial, unknown key) -> 422 ERR_VALIDATION_FAILED
    const invalidQueries = [
      '/api/v1/admin/accounts',
      `/api/v1/admin/accounts?accountNumber=${encodeURIComponent(acc1Number)}&userId=${targetCust.userId}`,
      '/api/v1/admin/accounts?accountNumber=SIGMA',
      '/api/v1/admin/accounts?email=alice@sigma.local',
    ]
    for (const url of invalidQueries) {
      // oxlint-disable-next-line no-await-in-loop
      const badRes = await request(app.getHttpServer())
        .get(url)
        .set(withCsrf(staffSession))
        .expect(422)
      expect(badRes.body.errorCode).toBe(ErrorCode.ERR_VALIDATION_FAILED)
    }

    // 3. Exact accountNumber lookup by ADMIN_AUDITOR -> 200 with no-store & version
    const byNumberRes = await request(app.getHttpServer())
      .get(`/api/v1/admin/accounts?accountNumber=${encodeURIComponent(acc1Number)}`)
      .set(withCsrf(auditorSession))
      .expect(200)
    expect(byNumberRes.headers['cache-control']).toBe('no-store')
    const parsedByNumber = adminAccountLookupResponseSchema.parse(byNumberRes.body)
    expect(parsedByNumber.total).toBe(1)
    expect(parsedByNumber.data[0]?.accountId).toBe(acc1Id)
    expect(parsedByNumber.data[0]?.version).toBe(1)

    // 4. Exact userId lookup by BANK_STAFF returns both owned accounts -> If-Match freeze handoff succeeds
    const byUserRes = await request(app.getHttpServer())
      .get(`/api/v1/admin/accounts?userId=${encodeURIComponent(targetCust.userId)}`)
      .set(withCsrf(staffSession))
      .expect(200)
    const parsedByUser = adminAccountLookupResponseSchema.parse(byUserRes.body)
    expect(parsedByUser.total).toBe(2)
    expect(parsedByUser.data.map((a) => a.accountId)).toEqual(
      expect.arrayContaining([acc1Id, acc2Id]),
    )

    const matchedAcc1 = parsedByUser.data.find((a) => a.accountId === acc1Id)
    expect(matchedAcc1).toBeDefined()

    const staffTotp = staffUser.totpSecret
    if (!staffTotp) throw new Error('Expected staff TOTP secret')
    const freezeStepUpRes = await request(app.getHttpServer())
      .post('/api/v1/auth/mfa/step-up')
      .set(withCsrf(staffSession))
      .send({
        action: 'ACCOUNT_FREEZE',
        totpCode: generateTotpAt(staffTotp, Date.now()),
        accountId: acc1Id,
        reasonCode: 'RISK_NRP_SUSPENSION',
      })
      .expect(200)

    const freezeFromLookupRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${acc1Id}/freeze`)
      .set(withCsrf(staffSession))
      .set('if-match', `"v${matchedAcc1!.version}"`)
      .set('x-step-up-token', freezeStepUpRes.body.stepUpToken as string)
      .send({ reasonCode: 'RISK_NRP_SUSPENSION' })
      .expect(200)
    expect(freezeFromLookupRes.body.accountStatus).toBe('FROZEN')

    // 5. 0-match lookup succeeds cleanly without PG UUID cast error and still emits admin.account_lookup audit row
    const missingAccountNumber = `SIGMA-MISS${staffUser.userId.slice(0, 8).toUpperCase()}`
    const missingRes = await request(app.getHttpServer())
      .get(`/api/v1/admin/accounts?accountNumber=${missingAccountNumber}`)
      .set(withCsrf(staffSession))
      .expect(200)
    expect(adminAccountLookupResponseSchema.parse(missingRes.body)).toEqual({
      object: 'list',
      data: [],
      total: 0,
    })

    const lookupOutboxRows = await db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, staffUser.userId))
    const missAudit = lookupOutboxRows.find((row) => {
      const payload = row.payload as {
        audit?: { actorId?: unknown }
        data?: { filterValue?: unknown }
      }
      return (
        row.eventType === 'admin.account_lookup' &&
        payload.audit?.actorId === staffUser.userId &&
        payload.data?.filterValue === missingAccountNumber
      )
    })
    expect(missAudit).toBeDefined()
    expect(missAudit?.payload).toMatchObject({
      audit: {
        actorId: staffUser.userId,
        accountId: null,
        resourceId: null,
        action: 'admin.account_lookup',
        outcome: 'SUCCESS',
      },
      data: {
        filterType: 'accountNumber',
        matchCount: 0,
      },
    })
  })
})
