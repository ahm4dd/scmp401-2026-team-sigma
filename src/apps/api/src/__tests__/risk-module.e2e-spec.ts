import { Test } from '@nestjs/testing'
import { outboxEvents } from '@workspace/database/audit'
import { elNrpSnapshots, riskEvaluations, trustProfiles } from '@workspace/database/risk'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { runInDrizzleTransaction } from '@/app/database/drizzle-transaction.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { RISK_PROFILE_REPOSITORY_TOKEN } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import { RISK_OUTBOX_EVENT_TYPE } from '@/modules/risk/application/services/risk-outbox.mapper.js'
import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { RiskProfileRepositoryPort } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import type { TestingModule } from '@nestjs/testing'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'

describe('risk module persistence and global port wiring (SR-2.1..2.4, DR-3)', () => {
  let moduleRef: TestingModule
  let riskPort: RiskEvaluationPort
  let repository: RiskProfileRepositoryPort
  let db: NodePgDatabase<Record<string, unknown>> | null

  const testProfileId = globalThis.crypto.randomUUID()
  const testUserId = globalThis.crypto.randomUUID()
  const testAccountId = globalThis.crypto.randomUUID()
  const triggerReason = `${globalThis.e2ePrefix}_OPENING`.slice(0, 64)
  const requestId = `${globalThis.e2ePrefix}_risk_open`.slice(0, 64)

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile()

    await moduleRef.init()

    riskPort = moduleRef.get<RiskEvaluationPort>(RISK_EVALUATION_PORT_TOKEN)
    repository = moduleRef.get<RiskProfileRepositoryPort>(RISK_PROFILE_REPOSITORY_TOKEN)
    db = moduleRef.get<NodePgDatabase<Record<string, unknown>> | null>(DB_TOKEN)
  })

  // No row cleanup: the suite runs as sigma_app (ADR 0003), which cannot DELETE
  // risk rows, and risk_evaluations is append-only (DR-4). Rows are isolated by
  // per-run random UUIDs and the globalThis.e2ePrefix trigger reason instead.
  afterAll(async () => {
    if (moduleRef) {
      await moduleRef.close()
    }
  })

  it('exports RISK_EVALUATION_PORT_TOKEN globally', () => {
    expect(riskPort).toBeDefined()
  })

  it('persists trust profiles, append-only evaluations, EL/NRP snapshots, two-cycle suspension, and optimistic lock conflicts in PostgreSQL 18', async () => {
    expect(db).not.toBeNull()
    const activeDb = db as NodePgDatabase<Record<string, unknown>>

    // 1. Seed isolated MEDIUM-risk profile (T = 65 -> L_max = $200, PD = 0.1000)
    const initialProfile = RiskProfileAggregate.create({
      id: testProfileId,
      userId: testUserId,
      trustScore: TrustScore.calculate({
        kycScore: 35,
        creditScore: 20,
        tenureScore: 10,
      }),
      evaluatedAt: new Date('2026-10-01T00:00:00.000Z'),
      eventId: globalThis.crypto.randomUUID(),
    })
    await repository.save(initialProfile)

    const loadedSnapshot = await riskPort.getRiskProfileByUserId(testUserId)
    expect(loadedSnapshot).toMatchObject({
      riskProfileId: testProfileId,
      userId: testUserId,
      trustScore: 65,
      riskTier: RiskTier.MEDIUM,
      probabilityOfDefault: '0.1000',
      lossGivenDefault: '0.7500',
      consecutiveNegativeCycles: 0,
      overdraftSuspended: false,
      version: 1,
    })

    // 2. Evaluate Current account opening and verify append-only risk_evaluations + outbox row
    const openingDecision = await riskPort.evaluateAccountOpening({
      userId: testUserId,
      accountId: testAccountId,
      accountType: 'CURRENT',
      kycVerified: true,
      requestId,
      actorRole: Role.CUSTOMER,
      triggerReason,
      evaluatedAt: new Date('2026-10-02T00:00:00.000Z'),
    })
    expect(openingDecision.overdraftLimit.toDb()).toBe('200.0000')
    expect(openingDecision.riskTier).toBe(RiskTier.MEDIUM)

    const evaluationRows = await activeDb
      .select()
      .from(riskEvaluations)
      .where(eq(riskEvaluations.riskProfileId, testProfileId))
    expect(evaluationRows).toHaveLength(1)
    expect(evaluationRows[0]?.triggerReason).toBe(triggerReason)
    expect(evaluationRows[0]?.assignedOverdraftLimit).toBe('200.0000')

    // 3. Cycle 1 negative NRP: EAD = 200, PD = 0.10, LGD = 0.75 -> EL = 15.0000, GP = 5.0000 -> NRP = -10.0000
    const cycle1 = await riskPort.evaluateBillingCycle({
      userId: testUserId,
      requestId: `${globalThis.e2ePrefix}_billing`.slice(0, 64),
      billingCycle: '2026-10',
      accounts: [
        {
          accountId: testAccountId,
          balance: Money.fromDb('-200.0000'),
          pendingUnsettledDebits: Money.zero(),
          grossProfit: Money.fromDb('5.0000'),
        },
      ],
      evaluatedAt: new Date('2026-10-31T23:59:59.000Z'),
    })
    expect(cycle1.expectedLoss.toDb()).toBe('15.0000')
    expect(cycle1.netRiskAdjustedProfit.toDb()).toBe('-10.0000')
    expect(cycle1.consecutiveNegativeCycles).toBe(1)
    expect(cycle1.overdraftSuspended).toBe(false)

    // 4. Cycle 2 consecutive negative NRP -> suspends overdraft (L_max -> 0.0000)
    const cycle2 = await riskPort.evaluateBillingCycle({
      userId: testUserId,
      requestId: `${globalThis.e2ePrefix}_billing`.slice(0, 64),
      billingCycle: '2026-11',
      accounts: [
        {
          accountId: testAccountId,
          balance: Money.fromDb('-200.0000'),
          pendingUnsettledDebits: Money.zero(),
          grossProfit: Money.fromDb('10.0000'),
        },
      ],
      evaluatedAt: new Date('2026-11-30T23:59:59.000Z'),
    })
    expect(cycle2.expectedLoss.toDb()).toBe('15.0000')
    expect(cycle2.netRiskAdjustedProfit.toDb()).toBe('-5.0000')
    expect(cycle2.consecutiveNegativeCycles).toBe(2)
    expect(cycle2.overdraftSuspended).toBe(true)
    expect(cycle2.newlySuspended).toBe(true)

    const snapshotRows = await activeDb
      .select()
      .from(elNrpSnapshots)
      .where(eq(elNrpSnapshots.riskProfileId, testProfileId))
    expect(snapshotRows).toHaveLength(2)

    const postSuspension = await riskPort.evaluateAccountOpening({
      userId: testUserId,
      accountType: 'CURRENT',
      kycVerified: true,
      requestId,
      triggerReason,
    })
    expect(postSuspension.overdraftLimit.toDb()).toBe('0.0000')
    expect(postSuspension.overdraftSuspended).toBe(true)

    // 5. Optimistic lock conflict on stale version (current DB version is 3, try expectedVersion = 1)
    const staleProfile = await repository.findByUserId(testUserId)
    expect(staleProfile?.version).toBe(3)
    await expect(repository.save(staleProfile as RiskProfileAggregate, 1)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT }),
    )
  })

  it('onboards a new customer atomically during account opening and audits approval in outbox_events (SR-2.1)', async () => {
    const activeDb = db as NodePgDatabase<Record<string, unknown>>
    const userId = globalThis.crypto.randomUUID()
    const accountId = globalThis.crypto.randomUUID()
    const reqId = `${globalThis.e2ePrefix}_onb_ok`.slice(0, 64)

    const decision = await riskPort.evaluateAccountOpening({
      userId,
      accountId,
      accountType: 'CURRENT',
      kycVerified: true,
      requestId: reqId,
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 40, creditScore: 30, tenureScore: 10 },
    })

    expect(decision).toMatchObject({
      eligible: true,
      trustScore: 80,
      riskTier: RiskTier.LOW,
      overdraftSuspended: false,
    })
    expect(decision.overdraftLimit.toDb()).toBe('500.0000')

    const [profileRow] = await activeDb
      .select()
      .from(trustProfiles)
      .where(eq(trustProfiles.userId, userId))
    expect(profileRow).toMatchObject({
      userId,
      trustScore: 80,
      riskTier: RiskTier.LOW,
      version: 1,
    })

    const evalRows = await activeDb
      .select()
      .from(riskEvaluations)
      .where(eq(riskEvaluations.userId, userId))
    expect(evalRows).toHaveLength(1)
    expect(evalRows[0]?.assignedOverdraftLimit).toBe('500.0000')

    const outboxRows = await activeDb
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, profileRow?.riskProfileId as string))
    expect(outboxRows.map((row) => row.eventType)).toEqual([
      RISK_OUTBOX_EVENT_TYPE.PROFILE_EVALUATED,
      RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_APPROVED,
    ])
    expect(outboxRows[1]?.payload).toMatchObject({
      schemaVersion: 1,
      audit: {
        action: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_APPROVED,
        outcome: 'SUCCESS',
        requestId: reqId,
        actorId: userId,
        role: Role.CUSTOMER,
        accountId,
      },
      data: {
        userId,
        accountType: 'CURRENT',
        trustScore: 80,
        riskTier: RiskTier.LOW,
        overdraftLimit: '500.0000',
      },
    })
  })

  it('commits KYC manual-review rejection (trust_profiles, risk_evaluations, outbox_events) before throwing ERR_KYC_MANUAL_REVIEW_REQUIRED', async () => {
    const activeDb = db as NodePgDatabase<Record<string, unknown>>

    // Case A: Critical trust score (T < 30) computed during onboarding
    const criticalUserId = globalThis.crypto.randomUUID()
    const criticalReqId = `${globalThis.e2ePrefix}_kyc_t25`.slice(0, 64)

    await expect(
      riskPort.evaluateAccountOpening({
        userId: criticalUserId,
        accountType: 'SAVINGS',
        kycVerified: false,
        openingDeposit: Money.fromDb('150.0000'),
        requestId: criticalReqId,
        actorRole: Role.CUSTOMER,
        trustScoreComponents: { kycScore: 10, creditScore: 10, tenureScore: 5 },
      }),
    ).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED }),
    )

    const [profileRow] = await activeDb
      .select()
      .from(trustProfiles)
      .where(eq(trustProfiles.userId, criticalUserId))
    expect(profileRow).toMatchObject({
      userId: criticalUserId,
      trustScore: 25,
      riskTier: RiskTier.CRITICAL,
    })

    const evalRows = await activeDb
      .select()
      .from(riskEvaluations)
      .where(eq(riskEvaluations.userId, criticalUserId))
    expect(evalRows).toHaveLength(1)
    expect(evalRows[0]).toMatchObject({
      triggerReason: 'ACCOUNT_OPENING_KYC_REVIEW',
      trustScore: 25,
      riskTier: RiskTier.CRITICAL,
      assignedOverdraftLimit: '0.0000',
    })

    const outboxRows = await activeDb
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, profileRow?.riskProfileId as string))
    expect(outboxRows.map((row) => row.eventType)).toEqual([
      RISK_OUTBOX_EVENT_TYPE.PROFILE_EVALUATED,
      RISK_OUTBOX_EVENT_TYPE.KYC_MANUAL_REVIEW_REQUIRED,
    ])
    expect(outboxRows[1]?.payload).toMatchObject({
      schemaVersion: 1,
      audit: {
        action: RISK_OUTBOX_EVENT_TYPE.KYC_MANUAL_REVIEW_REQUIRED,
        outcome: 'FAILURE',
        reasonCode: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED,
        requestId: criticalReqId,
      },
      data: {
        userId: criticalUserId,
        trustScore: 25,
        riskTier: RiskTier.CRITICAL,
        manualReviewRequired: true,
        reasonCode: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED,
      },
    })

    // Case B: Missing profile with no trustScoreComponents still commits outbox audit row
    const missingProfileUserId = globalThis.crypto.randomUUID()
    const missingReqId = `${globalThis.e2ePrefix}_kyc_none`.slice(0, 64)

    await expect(
      riskPort.evaluateAccountOpening({
        userId: missingProfileUserId,
        accountType: 'CURRENT',
        kycVerified: true,
        requestId: missingReqId,
      }),
    ).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED }),
    )

    const missingOutbox = await activeDb
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, missingProfileUserId))
    expect(missingOutbox).toHaveLength(1)
    expect(missingOutbox[0]).toMatchObject({
      aggregateType: 'user',
      eventType: RISK_OUTBOX_EVENT_TYPE.KYC_MANUAL_REVIEW_REQUIRED,
      payload: {
        schemaVersion: 1,
        audit: {
          outcome: 'FAILURE',
          reasonCode: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED,
          requestId: missingReqId,
        },
        data: {
          userId: missingProfileUserId,
          riskProfileId: null,
          manualReviewRequired: true,
        },
      },
    })
  })

  it('commits risk-threshold rejection (30 <= T < 50 CURRENT) before throwing ERR_RISK_THRESHOLD_EXCEEDED', async () => {
    const activeDb = db as NodePgDatabase<Record<string, unknown>>
    const userId = globalThis.crypto.randomUUID()
    const reqId = `${globalThis.e2ePrefix}_risk_hi`.slice(0, 64)

    await expect(
      riskPort.evaluateAccountOpening({
        userId,
        accountType: 'CURRENT',
        kycVerified: true,
        requestId: reqId,
        actorRole: Role.CUSTOMER,
        trustScoreComponents: { kycScore: 25, creditScore: 15, tenureScore: 0 },
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED }))

    const [profileRow] = await activeDb
      .select()
      .from(trustProfiles)
      .where(eq(trustProfiles.userId, userId))
    expect(profileRow).toMatchObject({
      userId,
      trustScore: 40,
      riskTier: RiskTier.HIGH,
    })

    const evalRows = await activeDb
      .select()
      .from(riskEvaluations)
      .where(eq(riskEvaluations.userId, userId))
    expect(evalRows).toHaveLength(1)
    expect(evalRows[0]).toMatchObject({
      triggerReason: 'ACCOUNT_OPENING_RISK_REJECTED',
      trustScore: 40,
      riskTier: RiskTier.HIGH,
      assignedOverdraftLimit: '0.0000',
    })

    const outboxRows = await activeDb
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.aggregateId, profileRow?.riskProfileId as string))
    expect(outboxRows.map((row) => row.eventType)).toEqual([
      RISK_OUTBOX_EVENT_TYPE.PROFILE_EVALUATED,
      RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_REJECTED,
    ])
    expect(outboxRows[1]?.payload).toMatchObject({
      schemaVersion: 1,
      audit: {
        action: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_REJECTED,
        outcome: 'FAILURE',
        reasonCode: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED,
        requestId: reqId,
      },
      data: {
        userId,
        trustScore: 40,
        riskTier: RiskTier.HIGH,
        manualReviewRequired: false,
        reasonCode: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED,
      },
    })
  })

  it('rejects SAVINGS with missing or < $100 openingDeposit with ERR_MIN_BALANCE_FLOOR and rolls back cleanly (UC-02 4a)', async () => {
    const activeDb = db as NodePgDatabase<Record<string, unknown>>
    const userId = globalThis.crypto.randomUUID()
    const reqId = `${globalThis.e2ePrefix}_sav_min`.slice(0, 64)

    await expect(
      riskPort.evaluateAccountOpening({
        userId,
        accountType: 'SAVINGS',
        kycVerified: true,
        requestId: reqId,
        trustScoreComponents: { kycScore: 30, creditScore: 20, tenureScore: 10 },
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_MIN_BALANCE_FLOOR }))

    await expect(
      riskPort.evaluateAccountOpening({
        userId,
        accountType: 'SAVINGS',
        kycVerified: true,
        openingDeposit: Money.fromDb('99.9900'),
        requestId: reqId,
        trustScoreComponents: { kycScore: 30, creditScore: 20, tenureScore: 10 },
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_MIN_BALANCE_FLOOR }))

    expect(
      await activeDb.select().from(trustProfiles).where(eq(trustProfiles.userId, userId)),
    ).toEqual([])
    expect(
      await activeDb.select().from(riskEvaluations).where(eq(riskEvaluations.userId, userId)),
    ).toEqual([])
  })

  it('maps duplicate trust_profiles.user_id (SQLSTATE 23505) to ERR_TX_ROLLBACK, never ERR_CONCURRENT_TX_CONFLICT (ADR 0007)', async () => {
    const userId = globalThis.crypto.randomUUID()
    const reqId = `${globalThis.e2ePrefix}_dup_23505`.slice(0, 64)

    const first = await riskPort.onboardCustomerProfile({
      userId,
      requestId: reqId,
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 35, creditScore: 25, tenureScore: 15 },
    })
    expect(first.trustScore).toBe(75)
    expect(first.riskTier).toBe(RiskTier.LOW)

    // Second onboarding insert for the same userId hits uq_trust_profiles_user_id (SQLSTATE 23505).
    await expect(
      riskPort.onboardCustomerProfile({
        userId,
        requestId: reqId,
        trustScoreComponents: { kycScore: 35, creditScore: 25, tenureScore: 15 },
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }))
  })

  it('serializes concurrent first-time evaluateAccountOpening calls for a brand-new userId without 23505 (M2)', async () => {
    const activeDb = db as NodePgDatabase<Record<string, unknown>>
    const raceUserId = globalThis.crypto.randomUUID()
    const accountIdA = globalThis.crypto.randomUUID()
    const accountIdB = globalThis.crypto.randomUUID()

    const [decisionA, decisionB] = await Promise.all([
      riskPort.evaluateAccountOpening({
        userId: raceUserId,
        accountId: accountIdA,
        accountType: 'CURRENT',
        kycVerified: true,
        requestId: `${globalThis.e2ePrefix}_race_a`.slice(0, 64),
        actorRole: Role.CUSTOMER,
        trustScoreComponents: { kycScore: 35, creditScore: 25, tenureScore: 15 },
      }),
      riskPort.evaluateAccountOpening({
        userId: raceUserId,
        accountId: accountIdB,
        accountType: 'CURRENT',
        kycVerified: true,
        requestId: `${globalThis.e2ePrefix}_race_b`.slice(0, 64),
        actorRole: Role.CUSTOMER,
        trustScoreComponents: { kycScore: 35, creditScore: 25, tenureScore: 15 },
      }),
    ])

    expect(decisionA).toMatchObject({
      eligible: true,
      trustScore: 75,
      riskTier: RiskTier.LOW,
    })
    expect(decisionB).toMatchObject({
      eligible: true,
      trustScore: 75,
      riskTier: RiskTier.LOW,
    })

    const profiles = await activeDb
      .select()
      .from(trustProfiles)
      .where(eq(trustProfiles.userId, raceUserId))
    expect(profiles).toHaveLength(1)
    expect(profiles[0]).toMatchObject({ userId: raceUserId, version: 2 })

    const evaluations = await activeDb
      .select()
      .from(riskEvaluations)
      .where(eq(riskEvaluations.userId, raceUserId))
    expect(evaluations).toHaveLength(2)
  })

  it('maps advisory lock_timeout (55P03) to 409 ERR_CONCURRENT_TX_CONFLICT across concurrent sessions (M2)', async () => {
    const activeDb = db as NodePgDatabase<Record<string, unknown>>
    const contendedUserId = globalThis.crypto.randomUUID()

    let signalLocked!: () => void
    const locked = new Promise<void>((resolve) => {
      signalLocked = resolve
    })
    let releaseLock!: () => void
    const holdOpen = new Promise<void>((resolve) => {
      releaseLock = resolve
    })

    const holder = runInDrizzleTransaction(activeDb, { lockTimeoutMs: 2000 }, async (tx) => {
      await repository.findByUserIdForUpdate(tx, contendedUserId)
      signalLocked()
      await holdOpen
    })

    try {
      await locked
      await expect(
        runInDrizzleTransaction(activeDb, { lockTimeoutMs: 100 }, (tx) =>
          repository.findByUserIdForUpdate(tx, contendedUserId),
        ),
      ).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT }),
      )
    } finally {
      releaseLock()
      await holder
    }
  })
})
