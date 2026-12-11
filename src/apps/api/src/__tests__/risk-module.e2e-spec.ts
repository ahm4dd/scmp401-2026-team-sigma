import { Test } from '@nestjs/testing'
import { elNrpSnapshots, riskEvaluations } from '@workspace/database/risk'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { RISK_PROFILE_REPOSITORY_TOKEN } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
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

  it('exports RISK_EVALUATION_PORT_TOKEN globally and evaluates AML thresholds', () => {
    expect(riskPort).toBeDefined()
    expect(riskPort.checkAmlThreshold(Money.fromDb('9999.9900'))).toBe(false)
    expect(riskPort.checkAmlThreshold(Money.fromDb('10000.0000'))).toBe(true)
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

    // 2. Evaluate Current account opening and verify append-only risk_evaluations row
    const openingDecision = await riskPort.evaluateAccountOpening({
      userId: testUserId,
      accountId: testAccountId,
      accountType: 'CURRENT',
      kycVerified: true,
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
})
