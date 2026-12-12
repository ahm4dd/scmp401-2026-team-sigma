import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { Test } from '@nestjs/testing'
import { merchantListResponseSchema, paymentResponseSchema } from '@workspace/contracts/payments'
import { accounts } from '@workspace/database/accounts'
import { outboxEvents } from '@workspace/database/audit'
import { journalEntries, ledgerTransactions, paymentHolds } from '@workspace/database/ledger'
import { eq, sql } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { configureApp } from '@/create-app.js'
import { FIELD_CRYPTO_TOKEN } from '@/modules/auth/application/ports/field-crypto.port.js'
import { PASSWORD_HASHER_TOKEN } from '@/modules/auth/application/ports/password-hasher.port.js'
import { TOTP_PORT_TOKEN } from '@/modules/auth/application/ports/totp.port.js'
import {
  PAYMENT_GATEWAY_PORT_TOKEN,
  PaymentGatewayError,
} from '@/modules/payments/application/ports/payment-gateway.port.js'
import { PaymentsService } from '@/modules/payments/application/services/payments.service.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { connectTestDatabase } from './support/database.js'

import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type { PasswordHasherPort } from '@/modules/auth/application/ports/password-hasher.port.js'
import type { TotpPort } from '@/modules/auth/application/ports/totp.port.js'
import type {
  PaymentGatewayAuthorizeRequest,
  PaymentGatewayPort,
  PaymentGatewayResult,
} from '@/modules/payments/application/ports/payment-gateway.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { Client } from 'pg'

const SEED_SQL_URL = new URL('../../../../../docs/database/seed.sql', import.meta.url)
const TEST_PASSWORD = 'SigmaBankPassword123!'

interface SeededAuthUser {
  readonly userId: string
  readonly email: string
  readonly role: RoleValue
}

interface AuthSession {
  readonly cookieHeader: string
  readonly csrfToken: string
}

class ControllablePaymentGateway implements PaymentGatewayPort {
  handler: (request: PaymentGatewayAuthorizeRequest) => Promise<PaymentGatewayResult> = async (
    req,
  ) => ({
    status: 'SETTLED',
    gatewayReference: `e2e_gw_${req.paymentId.slice(0, 12)}`,
  })
  callCount = 0

  async authorizeAndSettle(payload: PaymentGatewayAuthorizeRequest): Promise<PaymentGatewayResult> {
    this.callCount += 1
    return this.handler(payload)
  }

  reset(): void {
    this.callCount = 0
    this.handler = async (req) => ({
      status: 'SETTLED',
      gatewayReference: `e2e_gw_${req.paymentId.slice(0, 12)}`,
    })
  }
}

function parseAuthCookies(rawSetCookie: string[] | string | undefined): AuthSession {
  const entries = Array.isArray(rawSetCookie) ? rawSetCookie : rawSetCookie ? [rawSetCookie] : []
  const sessionPair = entries.find((c) => c.startsWith('sigma_session='))?.split(';', 1)[0]
  const csrfPair = entries.find((c) => c.startsWith('sigma_csrf='))?.split(';', 1)[0]
  if (!sessionPair || !csrfPair) {
    throw new Error('Expected sigma_session and sigma_csrf cookies from login.')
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

async function seedUser(
  client: Client,
  fieldCrypto: FieldCryptoPort,
  passwordHash: string,
  tag: string,
  role: RoleValue,
): Promise<SeededAuthUser> {
  const userId = randomUUID()
  const email = `${globalThis.e2ePrefix}_${tag}_${userId.slice(0, 6)}@sigma.test`.toLowerCase()
  await client.query(
    `INSERT INTO auth_schema.users
       (user_id, email, full_name, phone_number, password_hash, role, auth_status, mfa_enabled, kyc_verified, kyc_id_encrypted)
     VALUES ($1, $2, $3, $4, $5, $6, 'ACTIVE', false, true, $7)`,
    [
      userId,
      email,
      `Sigma ${tag}`,
      fieldCrypto.encrypt('+15550100001'),
      passwordHash,
      role,
      fieldCrypto.encrypt(`KYC-${userId.slice(0, 8)}`),
    ],
  )
  return { userId, email, role }
}

async function loginUser(app: NestExpressApplication, user: SeededAuthUser): Promise<AuthSession> {
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .send({ email: user.email, password: TEST_PASSWORD })
    .expect(200)
  return parseAuthCookies(res.headers['set-cookie'])
}

describe('payments & merchant gateway HTTP + PG18 E2E (UR-7, SR-3.5, SRS §6, ADR 0007)', () => {
  let app: NestExpressApplication
  let seedClient: Client
  let db: NodePgDatabase<Record<string, unknown>>
  let paymentsService: PaymentsService
  let controllableGateway: ControllablePaymentGateway

  let custA: SeededAuthUser
  let custB: SeededAuthUser
  let staffUser: SeededAuthUser
  let auditorUser: SeededAuthUser
  let sessionA: AuthSession
  let sessionB: AuthSession
  let sessionStaff: AuthSession
  let sessionAuditor: AuthSession

  let zeroFeeMerchantId: string
  let feeMerchantId: string
  let inactiveMerchantId: string

  let prevRateAuth: string | undefined
  let prevRateDefault: string | undefined
  let prevRatePrefix: string | undefined

  beforeAll(async () => {
    prevRateAuth = process.env['RATE_LIMIT_AUTH_MAX']
    prevRateDefault = process.env['RATE_LIMIT_DEFAULT_MAX']
    prevRatePrefix = process.env['RATE_LIMIT_KEY_PREFIX']
    process.env['RATE_LIMIT_AUTH_MAX'] = '200'
    process.env['RATE_LIMIT_DEFAULT_MAX'] = '500'
    process.env['RATE_LIMIT_KEY_PREFIX'] = `${globalThis.e2ePrefix}_pay`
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

    inactiveMerchantId = randomUUID()
    await seedClient.query(
      `INSERT INTO ledger_schema.merchants
         (merchant_id, merchant_code, name, category, fee_amount, currency, is_active)
       VALUES ($1, $2, $3, 'UTILITIES', '0.0000', 'USD', false)`,
      [
        inactiveMerchantId,
        `INACT-${inactiveMerchantId.slice(0, 8)}`.toUpperCase(),
        `Inactive Biller ${globalThis.e2ePrefix}`,
      ],
    )

    controllableGateway = new ControllablePaymentGateway()

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PAYMENT_GATEWAY_PORT_TOKEN)
      .useValue(controllableGateway)
      .compile()

    app = moduleRef.createNestApplication<NestExpressApplication>()
    configureApp(app)
    await app.init()

    db = app.get<NodePgDatabase<Record<string, unknown>>>(DB_TOKEN)
    paymentsService = app.get(PaymentsService)
    const riskPort = app.get<RiskEvaluationPort>(RISK_EVALUATION_PORT_TOKEN)
    const fieldCrypto = app.get<FieldCryptoPort>(FIELD_CRYPTO_TOKEN)
    const passwordHasher = app.get<PasswordHasherPort>(PASSWORD_HASHER_TOKEN)
    // Resolve TOTP port to confirm DI graph completeness.
    app.get<TotpPort>(TOTP_PORT_TOKEN)
    const passwordHash = await passwordHasher.hash(TEST_PASSWORD)

    custA = await seedUser(seedClient, fieldCrypto, passwordHash, 'pay-a', Role.CUSTOMER)
    custB = await seedUser(seedClient, fieldCrypto, passwordHash, 'pay-b', Role.CUSTOMER)
    staffUser = await seedUser(seedClient, fieldCrypto, passwordHash, 'pay-st', Role.BANK_STAFF)
    auditorUser = await seedUser(
      seedClient,
      fieldCrypto,
      passwordHash,
      'pay-au',
      Role.ADMIN_AUDITOR,
    )

    await riskPort.onboardCustomerProfile({
      userId: custA.userId,
      requestId: `${globalThis.e2ePrefix}_onb_pa`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 38, creditScore: 30, tenureScore: 20 },
    })
    await riskPort.onboardCustomerProfile({
      userId: custB.userId,
      requestId: `${globalThis.e2ePrefix}_onb_pb`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 38, creditScore: 30, tenureScore: 20 },
    })

    sessionA = await loginUser(app, custA)
    sessionB = await loginUser(app, custB)
    sessionStaff = await loginUser(app, staffUser)
    sessionAuditor = await loginUser(app, auditorUser)

    const merchantsRes = await request(app.getHttpServer())
      .get('/api/v1/merchants?page=1&pageSize=100')
      .set(withCsrf(sessionA))
      .expect(200)
    const parsedList = merchantListResponseSchema.parse(merchantsRes.body)
    const zeroFeeMerchant = parsedList.data.find((m) => m.merchantCode === 'UTIL-POWER-01')
    const feeMerchant = parsedList.data.find((m) => m.merchantCode === 'TELECOM-FIBER-01')
    if (!zeroFeeMerchant || !feeMerchant) {
      throw new Error('Expected seeded UTIL-POWER-01 and TELECOM-FIBER-01 merchants.')
    }
    zeroFeeMerchantId = zeroFeeMerchant.merchantId
    feeMerchantId = feeMerchant.merchantId
  })

  beforeEach(() => {
    controllableGateway.reset()
    paymentsService.resetCircuitBreaker()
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

  it('filters active/inactive and category on GET /merchants with offset pagination', async () => {
    const activePage = await request(app.getHttpServer())
      .get('/api/v1/merchants?page=1&pageSize=1')
      .set(withCsrf(sessionA))
      .expect(200)
    expect(activePage.headers['cache-control']).toBe('no-store')
    const parsedPage = merchantListResponseSchema.parse(activePage.body)
    expect(parsedPage.data).toHaveLength(1)
    expect(parsedPage.hasMore).toBe(true)

    const telecomRes = await request(app.getHttpServer())
      .get('/api/v1/merchants?category=TELECOM')
      .set(withCsrf(sessionA))
      .expect(200)
    const parsedTelecom = merchantListResponseSchema.parse(telecomRes.body)
    expect(parsedTelecom.data.some((m) => m.merchantCode === 'TELECOM-FIBER-01')).toBe(true)
    expect(parsedTelecom.data.every((m) => m.category === 'TELECOM' && m.active)).toBe(true)

    const includeInactive = await request(app.getHttpServer())
      .get('/api/v1/merchants?activeOnly=false&pageSize=100')
      .set(withCsrf(sessionStaff))
      .expect(200)
    const parsedAll = merchantListResponseSchema.parse(includeInactive.body)
    expect(parsedAll.data.some((m) => m.merchantId === inactiveMerchantId && !m.active)).toBe(true)
  })

  it('settles zero-fee and fee payments atomically, enforces double-entry, idempotency replay & mismatch', async () => {
    const accRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT', openingDeposit: '1000.00' })
      .expect(201)
    const accountId = accRes.body.accountId as string

    // 1. Zero-fee payment ($125.50) -> 2 journal legs only (CUSTOMER DEBIT + MERCHANT_SETTLEMENT CREDIT)
    const idempZero = randomUUID()
    const zeroPayRes = await request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', idempZero)
      .send({
        fromAccountId: accountId,
        merchantId: zeroFeeMerchantId,
        invoiceReference: 'INV-ZERO-01',
        amount: '125.50',
      })
      .expect(201)
    const zeroPayment = paymentResponseSchema.parse(zeroPayRes.body)
    expect(zeroPayment.status).toBe('COMPLETED')
    expect(zeroPayment.feeAmount).toBe('0.0000')
    expect(zeroPayment.totalAmount).toBe('125.5000')
    expect(zeroPayment.balanceAfter).toBe('874.5000')

    const zeroLegs = await db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.transactionId, zeroPayment.transactionId))
    expect(zeroLegs).toHaveLength(2)

    // 2. Fee-bearing payment ($100.00 + $1.50 fee = $101.50) -> 3 journal legs
    const idempFee = randomUUID()
    const feePayBody = {
      fromAccountId: accountId,
      merchantId: feeMerchantId,
      invoiceReference: 'INV-FEE-01',
      amount: '100.00',
    }
    const feePayRes = await request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', idempFee)
      .send(feePayBody)
      .expect(201)
    const feePayment = paymentResponseSchema.parse(feePayRes.body)
    expect(feePayment.status).toBe('COMPLETED')
    expect(feePayment.feeAmount).toBe('1.5000')
    expect(feePayment.totalAmount).toBe('101.5000')
    expect(feePayment.balanceAfter).toBe('773.0000')

    const feeLegs = await db
      .select()
      .from(journalEntries)
      .where(eq(journalEntries.transactionId, feePayment.transactionId))
    expect(feeLegs).toHaveLength(3)

    // Replay returns cached 201 with Idempotent-Replayed: true and does NOT call gateway again
    const callsBeforeReplay = controllableGateway.callCount
    const replayRes = await request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', idempFee)
      .send(feePayBody)
      .expect(201)
    expect(replayRes.headers['idempotent-replayed']).toBe('true')
    expect(replayRes.body.paymentId).toBe(feePayment.paymentId)
    expect(controllableGateway.callCount).toBe(callsBeforeReplay)

    // Mismatched body with same key -> 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH
    const mismatchRes = await request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', idempFee)
      .send({ ...feePayBody, amount: '100.01' })
      .expect(409)
    expect(mismatchRes.body.errorCode).toBe(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)

    // GET /payments/:paymentId RBAC checks
    const ownerReceipt = await request(app.getHttpServer())
      .get(`/api/v1/payments/${feePayment.paymentId}`)
      .set(withCsrf(sessionA))
      .expect(200)
    expect(ownerReceipt.body.balanceAfter).toBe('773.0000')

    const staffReceipt = await request(app.getHttpServer())
      .get(`/api/v1/payments/${feePayment.paymentId}`)
      .set(withCsrf(sessionStaff))
      .expect(200)
    expect(staffReceipt.body.balanceAfter).toBe('773.0000')

    const auditorReceipt = await request(app.getHttpServer())
      .get(`/api/v1/payments/${feePayment.paymentId}`)
      .set(withCsrf(sessionAuditor))
      .expect(200)
    expect(auditorReceipt.body.balanceAfter).toBe('773.0000')

    const otherCustRes = await request(app.getHttpServer())
      .get(`/api/v1/payments/${feePayment.paymentId}`)
      .set(withCsrf(sessionB))
      .expect(403)
    expect(otherCustRes.body.errorCode).toBe(ErrorCode.ERR_FORBIDDEN_RESOURCE)

    const missingRes = await request(app.getHttpServer())
      .get(`/api/v1/payments/${randomUUID()}`)
      .set(withCsrf(sessionA))
      .expect(404)
    expect(missingRes.body.errorCode).toBe(ErrorCode.ERR_NOT_FOUND)
  })

  it('supports forced-post settlement when overdraft limit drops mid-flight (ADR 0007 #103)', async () => {
    const accRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT', openingDeposit: '100.00' })
      .expect(201)
    const accountId = accRes.body.accountId as string

    // Balance = 100, overdraft = 500 -> pay 250 using overdraft while risk drops overdraft to 0 mid-flight!
    controllableGateway.handler = async (gwReq) => {
      await seedClient.query(
        `UPDATE accounts_schema.accounts
            SET overdraft_limit = '0.0000', version = version + 1
          WHERE account_id = $1`,
        [accountId],
      )
      return {
        status: 'SETTLED',
        gatewayReference: `forced_post_${gwReq.paymentId.slice(0, 8)}`,
      }
    }

    const payRes = await request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', randomUUID())
      .send({
        fromAccountId: accountId,
        merchantId: zeroFeeMerchantId,
        invoiceReference: 'INV-FORCED-POST',
        amount: '250.00',
      })
      .expect(201)
    expect(payRes.body.status).toBe('COMPLETED')
    expect(payRes.body.balanceAfter).toBe('-150.0000')

    // Reconcile account balance against journal entries
    const [accountRow] = await db
      .select({ balance: accounts.balance })
      .from(accounts)
      .where(eq(accounts.accountId, accountId))
    expect(accountRow?.balance).toBe('-150.0000')
  })

  it('force-posts an already gateway-SETTLED hold when account is FROZEN mid-flight (C1 / ADR 0007)', async () => {
    const accRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT', openingDeposit: '600.00' })
      .expect(201)
    const accountId = accRes.body.accountId as string

    controllableGateway.handler = async (gwReq) => {
      await seedClient.query(
        `UPDATE accounts_schema.accounts
            SET status = 'FROZEN', freeze_reason_code = 'FRAUD_REVIEW', version = version + 1
          WHERE account_id = $1`,
        [accountId],
      )
      return {
        status: 'SETTLED',
        gatewayReference: `frozen_forced_${gwReq.paymentId.slice(0, 8)}`,
      }
    }

    const payRes = await request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', randomUUID())
      .send({
        fromAccountId: accountId,
        merchantId: zeroFeeMerchantId,
        invoiceReference: 'INV-FROZEN-FORCED',
        amount: '200.00',
      })
      .expect(201)
    expect(payRes.body.status).toBe('COMPLETED')
    expect(payRes.body.balanceAfter).toBe('400.0000')

    const [accountRow] = await db
      .select({ balance: accounts.balance, status: accounts.status })
      .from(accounts)
      .where(eq(accounts.accountId, accountId))
    expect(accountRow).toEqual({ balance: '400.0000', status: 'FROZEN' })

    // Any NEW payment authorization on the frozen account is blocked with 409 ERR_ACCOUNT_STATE_INVALID
    controllableGateway.reset()
    const newPayOnFrozen = await request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', randomUUID())
      .send({
        fromAccountId: accountId,
        merchantId: zeroFeeMerchantId,
        invoiceReference: 'INV-AFTER-FREEZE',
        amount: '10.00',
      })
      .expect(409)
    expect(newPayOnFrozen.body.errorCode).toBe(ErrorCode.ERR_ACCOUNT_STATE_INVALID)
  })

  it('releases holds cleanly on DECLINED and TIMEOUT, then opens circuit breaker after 5 infra failures', async () => {
    const accRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionA))
      .send({ accountType: 'CURRENT', openingDeposit: '500.00' })
      .expect(201)
    const accountId = accRes.body.accountId as string

    // 1. Gateway DECLINED -> 422, hold FAILED, 0 journal legs, balance preserved
    controllableGateway.handler = async () => ({
      status: 'DECLINED',
      declineCode: 'ISSUER_DECLINE',
      gatewayReference: 'dec_001',
    })
    const declineRes = await request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', randomUUID())
      .send({
        fromAccountId: accountId,
        merchantId: zeroFeeMerchantId,
        invoiceReference: 'INV-DECLINE',
        amount: '50.00',
      })
      .expect(422)
    expect(declineRes.body.errorCode).toBe(ErrorCode.ERR_PAYMENT_DECLINED)

    const holdsAfterDecline = await db
      .select()
      .from(paymentHolds)
      .where(eq(paymentHolds.sourceAccountId, accountId))
    expect(holdsAfterDecline).toHaveLength(1)
    expect(holdsAfterDecline[0]?.status).toBe('FAILED')
    const failedAuditRows = await db
      .select()
      .from(outboxEvents)
      .where(sql`${outboxEvents.aggregateId} = ${holdsAfterDecline[0]?.paymentId}::uuid`)
    expect(failedAuditRows.some((e) => e.eventType === 'payment.failed')).toBe(true)

    // 2. Five consecutive timeouts -> 504 + hold FAILED + circuit opens -> 6th fast-fails without gateway
    controllableGateway.handler = async () => {
      throw PaymentGatewayError.timeout(5000)
    }
    const callsBeforeTimeoutSeries = controllableGateway.callCount

    for (let i = 0; i < 5; i++) {
      // oxlint-disable-next-line no-await-in-loop
      const timeoutRes = await request(app.getHttpServer())
        .post('/api/v1/payments')
        .set(withCsrf(sessionA))
        .set('x-idempotency-key', randomUUID())
        .send({
          fromAccountId: accountId,
          merchantId: zeroFeeMerchantId,
          invoiceReference: `INV-TO-${i}`,
          amount: '10.00',
        })
        .expect(504)
      expect(timeoutRes.body.errorCode).toBe(ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT)
    }
    expect(controllableGateway.callCount).toBe(callsBeforeTimeoutSeries + 5)

    const startOpenCall = Date.now()
    const fastFailRes = await request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionA))
      .set('x-idempotency-key', randomUUID())
      .send({
        fromAccountId: accountId,
        merchantId: zeroFeeMerchantId,
        invoiceReference: 'INV-FAST-FAIL',
        amount: '10.00',
      })
      .expect(504)
    expect(fastFailRes.body.errorCode).toBe(ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT)
    expect(Date.now() - startOpenCall).toBeLessThan(1000)
    // Gateway MUST NOT be invoked when circuit is OPEN
    expect(controllableGateway.callCount).toBe(callsBeforeTimeoutSeries + 5)

    // Balance remained untouched through 1 decline + 5 timeouts + 1 open circuit fast-fail
    const [accountRow] = await db
      .select({ balance: accounts.balance })
      .from(accounts)
      .where(eq(accounts.accountId, accountId))
    expect(accountRow?.balance).toBe('500.0000')
  })

  it('prevents overdraft double-spend during concurrent PENDING_SETTLEMENT hold and withdrawal, and checks merchant & cooldown limits', async () => {
    const acc1Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionB))
      .send({ accountType: 'SAVINGS', openingDeposit: '200.00' })
      .expect(201)
    const savingsId = acc1Res.body.accountId as string

    const acc2Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionB))
      .send({ accountType: 'CURRENT', openingDeposit: '500.00' })
      .expect(201)
    const currentId = acc2Res.body.accountId as string

    // Inactive & unknown merchant rejected cleanly
    const inactiveRes = await request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionB))
      .set('x-idempotency-key', randomUUID())
      .send({
        fromAccountId: currentId,
        merchantId: inactiveMerchantId,
        invoiceReference: 'INV-INACTIVE',
        amount: '10.00',
      })
      .expect(422)
    expect(inactiveRes.body.errorCode).toBe(ErrorCode.ERR_INVALID_MERCHANT)

    // Reserve $90 from Savings ($200 balance, $100 floor -> max $100 spendable); pause inside Phase 2 while a $20 withdrawal runs
    let releaseGateway!: () => void
    let markInGateway!: () => void
    const inGatewayPromise = new Promise<void>((resolve) => {
      markInGateway = resolve
    })
    const gateReleasePromise = new Promise<void>((resolve) => {
      releaseGateway = resolve
    })

    controllableGateway.handler = async (gwReq) => {
      markInGateway()
      await gateReleasePromise
      return {
        status: 'SETTLED',
        gatewayReference: `conc_gw_${gwReq.paymentId.slice(0, 8)}`,
      }
    }

    const pendingPaymentPromise = request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionB))
      .set('x-idempotency-key', randomUUID())
      .send({
        fromAccountId: savingsId,
        merchantId: zeroFeeMerchantId,
        invoiceReference: 'INV-CONCURRENT-HOLD',
        amount: '90.00',
      })
      .then((res) => res)

    await inGatewayPromise

    // Competing withdrawal of $20 must fail with ERR_INSUFFICIENT_FUNDS because $90 is held (200 - 90 - 20 = 90 < 100 floor)
    const competingWithdrawRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${savingsId}/withdrawals`)
      .set(withCsrf(sessionB))
      .set('x-idempotency-key', randomUUID())
      .send({ amount: '20.00' })
      .expect(422)
    expect(competingWithdrawRes.body.errorCode).toBe(ErrorCode.ERR_INSUFFICIENT_FUNDS)

    releaseGateway()
    const settledHoldRes = await pendingPaymentPromise
    expect(settledHoldRes.status).toBe(201)
    expect(settledHoldRes.body.balanceAfter).toBe('110.0000')

    // Combined TRANSFER + PAYMENT <= $200/day during recovery cooldown across accounts
    controllableGateway.reset()
    await seedClient.query(
      `UPDATE auth_schema.users SET recovery_cooldown_until = $1 WHERE user_id = $2`,
      [new Date(Date.now() + 86_400_000), custB.userId],
    )
    try {
      await request(app.getHttpServer())
        .post('/api/v1/transfers')
        .set(withCsrf(sessionB))
        .set('x-idempotency-key', randomUUID())
        .send({ fromAccountId: currentId, toAccountId: savingsId, amount: '80.00' })
        .expect(201)

      // Prior payment ($90) + transfer ($80) = $170 today; new $30.01 payment breaches $200 cooldown cap
      const cooldownBlockedRes = await request(app.getHttpServer())
        .post('/api/v1/payments')
        .set(withCsrf(sessionB))
        .set('x-idempotency-key', randomUUID())
        .send({
          fromAccountId: currentId,
          merchantId: zeroFeeMerchantId,
          invoiceReference: 'INV-COOLDOWN-CAP',
          amount: '30.01',
        })
        .expect(422)
      expect(cooldownBlockedRes.body.errorCode).toBe(ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT)

      // Ledger tx check for payments
      const settledTxRows = await db
        .select()
        .from(ledgerTransactions)
        .where(eq(ledgerTransactions.transactionId, settledHoldRes.body.transactionId))
      expect(settledTxRows[0]?.status).toBe('COMPLETED')
    } finally {
      await seedClient.query(
        `UPDATE auth_schema.users SET recovery_cooldown_until = NULL WHERE user_id = $1`,
        [custB.userId],
      )
    }
  })

  it('serializes concurrent same-X-Idempotency-Key payments across different accounts without double gateway charge (H2)', async () => {
    const acc1Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionB))
      .send({ accountType: 'CURRENT', openingDeposit: '400.00' })
      .expect(201)
    const acc2Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(withCsrf(sessionB))
      .send({ accountType: 'CURRENT', openingDeposit: '400.00' })
      .expect(201)
    const acc1 = acc1Res.body.accountId as string
    const acc2 = acc2Res.body.accountId as string

    let markInGateway!: () => void
    let releaseGateway!: () => void
    const inGateway = new Promise<void>((resolve) => {
      markInGateway = resolve
    })
    const gateRelease = new Promise<void>((resolve) => {
      releaseGateway = resolve
    })

    controllableGateway.handler = async (gwReq) => {
      markInGateway()
      await gateRelease
      return {
        status: 'SETTLED',
        gatewayReference: `idemp_cross_${gwReq.paymentId.slice(0, 8)}`,
      }
    }

    const sharedKey = randomUUID()
    const firstPromise = request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionB))
      .set('x-idempotency-key', sharedKey)
      .send({
        fromAccountId: acc1,
        merchantId: zeroFeeMerchantId,
        invoiceReference: 'INV-CROSS-1',
        amount: '50.00',
      })
      .then((r) => r)

    await inGateway

    // Concurrent request from acc2 with the SAME X-Idempotency-Key must reject with 409 WITHOUT calling gateway
    const secondRes = await request(app.getHttpServer())
      .post('/api/v1/payments')
      .set(withCsrf(sessionB))
      .set('x-idempotency-key', sharedKey)
      .send({
        fromAccountId: acc2,
        merchantId: zeroFeeMerchantId,
        invoiceReference: 'INV-CROSS-2',
        amount: '50.00',
      })
      .expect(409)
    expect(secondRes.body.errorCode).toBe(ErrorCode.ERR_CONCURRENT_TX_CONFLICT)

    releaseGateway()
    const firstRes = await firstPromise
    expect(firstRes.status).toBe(201)
    expect(controllableGateway.callCount).toBe(1)

    const leftoverAcc2Holds = await db
      .select()
      .from(paymentHolds)
      .where(eq(paymentHolds.sourceAccountId, acc2))
    expect(leftoverAcc2Holds).toHaveLength(0)
  })
})
