import { randomUUID } from 'node:crypto'

import { Test } from '@nestjs/testing'
import { accounts } from '@workspace/database/accounts'
import { outboxEvents } from '@workspace/database/audit'
import { journalEntries, ledgerTransactions } from '@workspace/database/ledger'
import { eq } from 'drizzle-orm'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { configureApp } from '@/create-app.js'
import { ACCOUNT_KYC_STATUS_PORT_TOKEN } from '@/modules/accounts/application/ports/account-kyc-status.port.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { RECOVERY_COOLDOWN_PORT_TOKEN } from '@/modules/transfers/application/ports/recovery-cooldown.port.js'
import { STEP_UP_MFA_PORT_TOKEN } from '@/modules/transfers/application/ports/step-up-mfa.port.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { connectTestDatabase } from './support/database.js'

import type { AccountKycStatusPort } from '@/modules/accounts/application/ports/account-kyc-status.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { RecoveryCooldownPort } from '@/modules/transfers/application/ports/recovery-cooldown.port.js'
import type { StepUpMfaPort } from '@/modules/transfers/application/ports/step-up-mfa.port.js'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { NextFunction, Request, Response } from 'express'
import type { Client } from 'pg'

const TEST_VALID_STEP_UP_TOKEN = 'valid-step-up-proof'

async function insertUserRow(client: Client, role: 'CUSTOMER' | 'BANK_STAFF'): Promise<string> {
  const userId = randomUUID()
  await client.query(
    `INSERT INTO auth_schema.users
       (user_id, email, full_name, phone_number, password_hash, role, kyc_verified)
     VALUES ($1, $2, $3, $4, $5, $6, true)`,
    [
      userId,
      `${globalThis.e2ePrefix}-${userId.slice(0, 8)}@sigma.local`.toLowerCase(),
      'E2E Test User',
      'v1:5da57dd52cf57263ff7a1287:22bbdbecd64d4342b94ea2ba87e54311:438e6b60d7e0e18e39ecfc',
      '$2b$12$Sa6AQPslRnRYAVgkQ.6Lau/lAUdbhRDZ4CzTdpiSxjmmWOO66MAqC',
      role,
    ],
  )
  return userId
}

const asUser = (userId: string, role: string = Role.CUSTOMER) => ({
  'x-test-user-id': userId,
  'x-test-user-role': role,
})

describe('accounts & transfers HTTP + PostgreSQL 18 E2E (UR-2..6, SR-2.1..2.3, SR-3.1..3.4, DR-1..3)', () => {
  let app: NestExpressApplication
  let pgClient: Client
  let db: NodePgDatabase<Record<string, unknown>>
  let riskPort: RiskEvaluationPort

  const cooldownUsers = new Set<string>()
  const unverifiedUsers = new Set<string>()

  let lowRiskUserA: string
  let lowRiskUserB: string
  let highRiskUser: string
  let criticalRiskUser: string
  let staffUser: string

  beforeAll(async () => {
    pgClient = await connectTestDatabase()

    lowRiskUserA = await insertUserRow(pgClient, 'CUSTOMER')
    lowRiskUserB = await insertUserRow(pgClient, 'CUSTOMER')
    highRiskUser = await insertUserRow(pgClient, 'CUSTOMER')
    criticalRiskUser = await insertUserRow(pgClient, 'CUSTOMER')
    staffUser = await insertUserRow(pgClient, 'BANK_STAFF')

    const kycMock: AccountKycStatusPort = {
      getOwnerKycStatus: (userId) => Promise.resolve({ kycVerified: !unverifiedUsers.has(userId) }),
    }
    const stepUpMock: StepUpMfaPort = {
      verifyStepUpToken: (input) => Promise.resolve(input.token === TEST_VALID_STEP_UP_TOKEN),
    }
    const cooldownMock: RecoveryCooldownPort = {
      isInRecoveryCooldown: (userId) => Promise.resolve(cooldownUsers.has(userId)),
    }

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ACCOUNT_KYC_STATUS_PORT_TOKEN)
      .useValue(kycMock)
      .overrideProvider(STEP_UP_MFA_PORT_TOKEN)
      .useValue(stepUpMock)
      .overrideProvider(RECOVERY_COOLDOWN_PORT_TOKEN)
      .useValue(cooldownMock)
      .compile()

    app = moduleRef.createNestApplication<NestExpressApplication>()

    // Test-only user context injector before S3-14 lands (never placed in AppModule).
    app.use(
      (
        req: Request & { user?: { userId: string; role: string } },
        _res: Response,
        next: NextFunction,
      ) => {
        const userId = req.headers['x-test-user-id']
        const role = req.headers['x-test-user-role']
        if (typeof userId === 'string' && typeof role === 'string') {
          req.user = { userId, role }
        }
        next()
      },
    )

    configureApp(app)
    await app.init()

    db = app.get<NodePgDatabase<Record<string, unknown>>>(DB_TOKEN)
    riskPort = app.get<RiskEvaluationPort>(RISK_EVALUATION_PORT_TOKEN)

    await riskPort.onboardCustomerProfile({
      userId: lowRiskUserA,
      requestId: `${globalThis.e2ePrefix}_onb_a`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 38, creditScore: 30, tenureScore: 20 },
    })
    await riskPort.onboardCustomerProfile({
      userId: lowRiskUserB,
      requestId: `${globalThis.e2ePrefix}_onb_b`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 38, creditScore: 30, tenureScore: 20 },
    })
    await riskPort.onboardCustomerProfile({
      userId: highRiskUser,
      requestId: `${globalThis.e2ePrefix}_onb_hi`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 25, creditScore: 15, tenureScore: 0 },
    })
    await riskPort.onboardCustomerProfile({
      userId: criticalRiskUser,
      requestId: `${globalThis.e2ePrefix}_onb_cr`.slice(0, 64),
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 10, creditScore: 10, tenureScore: 5 },
    })
  })

  afterAll(async () => {
    if (app) {
      await app.close()
    }
    if (pgClient) {
      await pgClient.end()
    }
  })

  it('rejects unauthenticated requests with 401 ERR_UNAUTHORIZED_ACCESS', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/accounts/me').expect(401)
    expect(res.body.errorCode).toBe(ErrorCode.ERR_UNAUTHORIZED_ACCESS)
  })

  it('correlates outbox_events requestId with canonical X-Request-Id when header is missing or invalid', async () => {
    const missingHeaderRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(lowRiskUserA))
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
      .set(asUser(lowRiskUserA))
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
      .set(asUser(lowRiskUserA))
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
      .set(asUser(lowRiskUserA))
      .set('if-none-match', '"v1"')
      .expect(304)

    // Non-owner read -> 403 ERR_FORBIDDEN_RESOURCE + outbox audit
    const forbRes = await request(app.getHttpServer())
      .get(`/api/v1/accounts/${curRes.body.accountId}`)
      .set(asUser(lowRiskUserB))
      .expect(403)
    expect(forbRes.body.errorCode).toBe(ErrorCode.ERR_FORBIDDEN_RESOURCE)

    // Staff read succeeds
    await request(app.getHttpServer())
      .get(`/api/v1/accounts/${curRes.body.accountId}`)
      .set(asUser(staffUser, Role.BANK_STAFF))
      .expect(200)

    // SAVINGS $99.99 rejected with ERR_MIN_BALANCE_FLOOR and zero rows persisted
    const badSavRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(highRiskUser))
      .send({ accountType: 'SAVINGS', openingDeposit: '99.99' })
      .expect(422)
    expect(badSavRes.body.errorCode).toBe(ErrorCode.ERR_MIN_BALANCE_FLOOR)

    const highAccountsBefore = await db
      .select()
      .from(accounts)
      .where(eq(accounts.userId, highRiskUser))
    expect(highAccountsBefore).toHaveLength(0)

    // High-risk CURRENT rejected with ERR_RISK_THRESHOLD_EXCEEDED
    const highCurRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(highRiskUser))
      .send({ accountType: 'CURRENT' })
      .expect(422)
    expect(highCurRes.body.errorCode).toBe(ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED)

    // Critical-risk rejected with ERR_KYC_MANUAL_REVIEW_REQUIRED
    const critRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(criticalRiskUser))
      .send({ accountType: 'SAVINGS', openingDeposit: '100.00' })
      .expect(422)
    expect(critRes.body.errorCode).toBe(ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED)

    // Unverified KYC on CURRENT rejected with ERR_KYC_MANUAL_REVIEW_REQUIRED (DR-3)
    unverifiedUsers.add(lowRiskUserB)
    const unverifiedRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(lowRiskUserB))
      .send({ accountType: 'CURRENT' })
      .expect(422)
    expect(unverifiedRes.body.errorCode).toBe(ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED)
    unverifiedUsers.delete(lowRiskUserB)
  })

  it('executes deposits (AML flag, >$50k ceiling rollback, idempotency replay/mismatch) and history', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(lowRiskUserA))
      .send({ accountType: 'CURRENT' })
      .expect(201)
    const accountId = createRes.body.accountId as string

    // Deposit $10,000.00 -> AML flagged
    const depKey = randomUUID()
    const depRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/deposits`)
      .set(asUser(lowRiskUserA))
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
      .set(asUser(lowRiskUserA))
      .set('x-idempotency-key', depKey)
      .send({ referenceNote: 'Wire deposit', amount: '10000.00' })
      .expect(201)
    expect(replayRes.headers['idempotent-replayed']).toBe('true')
    expect(replayRes.body.transactionId).toBe(depRes.body.transactionId)

    // Reuse key with different payload -> 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH
    const mismatchRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/deposits`)
      .set(asUser(lowRiskUserA))
      .set('x-idempotency-key', depKey)
      .send({ amount: '500.00' })
      .expect(409)
    expect(mismatchRes.body.errorCode).toBe(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)

    // Deposit > $50,000.00 -> 422 ERR_DEPOSIT_CEILING_EXCEEDED + rollback + separate AML audit
    const ceilRes = await request(app.getHttpServer())
      .post(`/api/v1/accounts/${accountId}/deposits`)
      .set(asUser(lowRiskUserA))
      .set('x-idempotency-key', randomUUID())
      .send({ amount: '50000.01' })
      .expect(422)
    expect(ceilRes.body.errorCode).toBe(ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED)

    const acctAfter = await request(app.getHttpServer())
      .get(`/api/v1/accounts/${accountId}`)
      .set(asUser(lowRiskUserA))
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
      .set(asUser(lowRiskUserA))
      .expect(422)
    expect(badDateRes.body.errorCode).toBe(ErrorCode.ERR_INVALID_DATE_RANGE)
  })

  it('proves concurrent $400 withdrawals against $200 + $500 overdraft yield one 201, one 422, and final balance -200.0000', async () => {
    const createRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(lowRiskUserA))
      .send({ accountType: 'CURRENT', openingDeposit: '200.00' })
      .expect(201)
    const accountId = createRes.body.accountId as string

    const [r1, r2] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/accounts/${accountId}/withdrawals`)
        .set(asUser(lowRiskUserA))
        .set('x-idempotency-key', randomUUID())
        .send({ amount: '400.00' }),
      request(app.getHttpServer())
        .post(`/api/v1/accounts/${accountId}/withdrawals`)
        .set(asUser(lowRiskUserA))
        .set('x-idempotency-key', randomUUID())
        .send({ amount: '400.00' }),
    ])

    const statuses = [r1.status, r2.status].toSorted()
    expect(statuses).toEqual([201, 422])
    const failedResponse = [r1, r2].find((res) => res.status === 422)
    expect(failedResponse?.body.errorCode).toBe(ErrorCode.ERR_INSUFFICIENT_FUNDS)

    const finalAcct = await request(app.getHttpServer())
      .get(`/api/v1/accounts/${accountId}`)
      .set(asUser(lowRiskUserA))
      .expect(200)
    expect(finalAcct.body.balance).toBe('-200.0000')
  })

  it('rejects CURRENT account openingDeposit > $50,000.00 with 422 ERR_DEPOSIT_CEILING_EXCEEDED and standalone aml.flagged outbox event', async () => {
    const accountsBefore = await db.select().from(accounts).where(eq(accounts.userId, lowRiskUserA))

    const res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(lowRiskUserA))
      .send({ accountType: 'CURRENT', openingDeposit: '50000.01' })
      .expect(422)

    expect(res.body.errorCode).toBe(ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED)

    const accountsAfter = await db.select().from(accounts).where(eq(accounts.userId, lowRiskUserA))
    expect(accountsAfter).toHaveLength(accountsBefore.length)

    const amlOutbox = await db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, lowRiskUserA))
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
      .set(asUser(lowRiskUserA))
      .send({ accountType: 'CURRENT', openingDeposit: '500.00' })
      .expect(201)
    const acc2Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(lowRiskUserA))
      .send({ accountType: 'CURRENT', openingDeposit: '500.00' })
      .expect(201)
    const dest1Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(lowRiskUserB))
      .send({ accountType: 'CURRENT', openingDeposit: '10.00' })
      .expect(201)
    const dest2Res = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(lowRiskUserB))
      .send({ accountType: 'CURRENT', openingDeposit: '10.00' })
      .expect(201)

    cooldownUsers.add(lowRiskUserA)
    const [r1, r2] = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/transfers')
        .set(asUser(lowRiskUserA))
        .set('x-idempotency-key', randomUUID())
        .send({
          fromAccountId: acc1Res.body.accountId as string,
          toAccountId: dest1Res.body.accountId as string,
          amount: '150.00',
        }),
      request(app.getHttpServer())
        .post('/api/v1/transfers')
        .set(asUser(lowRiskUserA))
        .set('x-idempotency-key', randomUUID())
        .send({
          fromAccountId: acc2Res.body.accountId as string,
          toAccountId: dest2Res.body.accountId as string,
          amount: '150.00',
        }),
    ])
    cooldownUsers.delete(lowRiskUserA)

    expect([r1.status, r2.status].toSorted()).toEqual([201, 422])
    const failedResponse = [r1, r2].find((res) => res.status === 422)
    expect(failedResponse?.body.errorCode).toBe(ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT)
  })

  it('executes deadlock-free ACID transfers, enforces step-up MFA > $2,500 and 24h recovery cooldown, and conserves double-entry sums', async () => {
    const accARes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(lowRiskUserA))
      .send({ accountType: 'CURRENT', openingDeposit: '4000.00' })
      .expect(201)
    const accBRes = await request(app.getHttpServer())
      .post('/api/v1/accounts')
      .set(asUser(lowRiskUserB))
      .send({ accountType: 'CURRENT', openingDeposit: '1000.00' })
      .expect(201)
    const accountA = accARes.body.accountId as string
    const accountB = accBRes.body.accountId as string

    // Self-transfer -> 422 ERR_SELF_TRANSFER_NOT_ALLOWED
    const selfRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(asUser(lowRiskUserA))
      .set('x-idempotency-key', randomUUID())
      .send({ fromAccountId: accountA, toAccountId: accountA, amount: '10.00' })
      .expect(422)
    expect(selfRes.body.errorCode).toBe(ErrorCode.ERR_SELF_TRANSFER_NOT_ALLOWED)

    // > $2,500 without step-up MFA -> 403 ERR_STEP_UP_MFA_REQUIRED
    const noStepUpRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(asUser(lowRiskUserA))
      .set('x-idempotency-key', randomUUID())
      .send({ fromAccountId: accountA, toAccountId: accountB, amount: '2500.01' })
      .expect(403)
    expect(noStepUpRes.body.errorCode).toBe(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)

    // > $2,500 with valid X-Step-Up-Token -> 201 + zero-sum double-entry legs
    const stepUpRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(asUser(lowRiskUserA))
      .set('x-idempotency-key', randomUUID())
      .set('x-step-up-token', TEST_VALID_STEP_UP_TOKEN)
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
      .set(asUser(lowRiskUserB))
      .expect(200)
    expect(destReceipt.body.balanceAfter).toBe('3500.0100')

    const staffTransferReceipt = await request(app.getHttpServer())
      .get(`/api/v1/transfers/${transferId}`)
      .set(asUser(staffUser, Role.BANK_STAFF))
      .expect(200)
    expect(staffTransferReceipt.body.balanceAfter).toBeNull()

    const staffHistoryRes = await request(app.getHttpServer())
      .get(`/api/v1/transactions/history?accountId=${accountA}`)
      .set(asUser(staffUser, Role.BANK_STAFF))
      .expect(200)
    expect(staffHistoryRes.body.data.length).toBeGreaterThan(0)
    expect(staffHistoryRes.body.data[0].balanceAfter).toBeNull()

    await request(app.getHttpServer())
      .get(`/api/v1/transfers/${transferId}`)
      .set(asUser(highRiskUser))
      .expect(403)

    // Concurrent opposing transfers A -> B and B -> A (deadlock-free sorted locks)
    const [opp1, opp2] = await Promise.all([
      request(app.getHttpServer())
        .post('/api/v1/transfers')
        .set(asUser(lowRiskUserA))
        .set('x-idempotency-key', randomUUID())
        .send({ fromAccountId: accountA, toAccountId: accountB, amount: '100.00' }),
      request(app.getHttpServer())
        .post('/api/v1/transfers')
        .set(asUser(lowRiskUserB))
        .set('x-idempotency-key', randomUUID())
        .send({ fromAccountId: accountB, toAccountId: accountA, amount: '50.00' }),
    ])
    expect(opp1.status).toBe(201)
    expect(opp2.status).toBe(201)

    // Recovery cooldown $200/day cap enforced
    cooldownUsers.add(lowRiskUserB)
    const cooldownRes = await request(app.getHttpServer())
      .post('/api/v1/transfers')
      .set(asUser(lowRiskUserB))
      .set('x-idempotency-key', randomUUID())
      .send({ fromAccountId: accountB, toAccountId: accountA, amount: '150.01' })
      .expect(422)
    expect(cooldownRes.body.errorCode).toBe(ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT)
    cooldownUsers.delete(lowRiskUserB)

    // Verify ledger_transactions count and final conserved balances
    const aFinal = await request(app.getHttpServer())
      .get(`/api/v1/accounts/${accountA}`)
      .set(asUser(lowRiskUserA))
      .expect(200)
    const bFinal = await request(app.getHttpServer())
      .get(`/api/v1/accounts/${accountB}`)
      .set(asUser(lowRiskUserB))
      .expect(200)
    expect(aFinal.body.balance).toBe('1449.9900')
    expect(bFinal.body.balance).toBe('3550.0100')

    const ledgerRow = await db
      .select()
      .from(ledgerTransactions)
      .where(eq(ledgerTransactions.transactionId, transferId))
    expect(ledgerRow).toHaveLength(1)
  })
})
