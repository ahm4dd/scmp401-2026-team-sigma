import { Test } from '@nestjs/testing'
import { elNrpSnapshots, trustProfiles } from '@workspace/database/risk'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { RISK_PROFILE_REPOSITORY_TOKEN } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { RiskProfileRepositoryPort } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import type { TestingModule } from '@nestjs/testing'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'

const uuid = (): string => globalThis.crypto.randomUUID()

/**
 * #68: billing-cycle evaluation is idempotent per cycle, counts only adjacent months, and commits
 * the profile and its snapshot rows atomically (SR-2.4, ADR 0007).
 *
 * Every row uses fresh random UUIDs, so runs never collide and nothing is deleted afterwards
 * (snapshot and evaluation rows are append-only evidence).
 */
describe('risk billing-cycle evaluation against postgresql (SR-2.4, #68)', () => {
  let moduleRef: TestingModule
  let riskPort: RiskEvaluationPort
  let repository: RiskProfileRepositoryPort
  let db: NodePgDatabase<Record<string, unknown>>

  /** MEDIUM tier (T = 65, PD 0.10): balance -200 -> EAD 200 -> EL 15.0000. */
  async function seedMediumProfile(): Promise<{ profileId: string; userId: string }> {
    const profileId = uuid()
    const userId = uuid()
    await repository.save(
      RiskProfileAggregate.create({
        id: profileId,
        userId,
        trustScore: TrustScore.calculate({ kycScore: 35, creditScore: 20, tenureScore: 10 }),
        evaluatedAt: new Date('2026-08-01T00:00:00.000Z'),
      }),
    )
    return { profileId, userId }
  }

  const negativeCycle = (userId: string, billingCycle: string, accountId: string) =>
    riskPort.evaluateBillingCycle({
      userId,
      billingCycle,
      accounts: [
        {
          accountId,
          balance: Money.fromDb('-200.0000'),
          pendingUnsettledDebits: Money.zero(),
          grossProfit: Money.fromDb('5.0000'),
        },
      ],
      evaluatedAt: new Date(`${billingCycle}-28T23:59:59.000Z`),
    })

  async function loadProfileRow(profileId: string) {
    const [row] = await db
      .select()
      .from(trustProfiles)
      .where(eq(trustProfiles.riskProfileId, profileId))
    return row
  }

  async function countSnapshots(profileId: string): Promise<number> {
    const rows = await db
      .select({ id: elNrpSnapshots.snapshotId })
      .from(elNrpSnapshots)
      .where(eq(elNrpSnapshots.riskProfileId, profileId))
    return rows.length
  }

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
    await moduleRef.init()

    riskPort = moduleRef.get<RiskEvaluationPort>(RISK_EVALUATION_PORT_TOKEN)
    repository = moduleRef.get<RiskProfileRepositoryPort>(RISK_PROFILE_REPOSITORY_TOKEN)
    const client = moduleRef.get<NodePgDatabase<Record<string, unknown>> | null>(DB_TOKEN)
    if (client === null) {
      throw new Error(`[${globalThis.e2ePrefix}] DATABASE_URL is required for this suite.`)
    }
    db = client
  })

  afterAll(async () => {
    await moduleRef?.close()
  })

  it('does not advance the counter when the same cycle is evaluated again', async () => {
    const { profileId, userId } = await seedMediumProfile()
    const accountId = uuid()

    const first = await negativeCycle(userId, '2026-10', accountId)
    const again = await negativeCycle(userId, '2026-10', accountId)

    expect(first).toMatchObject({ consecutiveNegativeCycles: 1, replayed: false })
    expect(again).toMatchObject({
      consecutiveNegativeCycles: 1,
      overdraftSuspended: false,
      replayed: true,
    })
    expect(again.netRiskAdjustedProfit.toDb()).toBe(first.netRiskAdjustedProfit.toDb())
    expect(await countSnapshots(profileId)).toBe(1)
    expect(await loadProfileRow(profileId)).toMatchObject({
      consecutiveNegativeCycles: 1,
      overdraftSuspended: false,
      lastEvaluatedCycle: '2026-10',
      version: 2,
    })
  })

  it('does not suspend after two non-adjacent negative cycles', async () => {
    const { profileId, userId } = await seedMediumProfile()
    const accountId = uuid()

    await negativeCycle(userId, '2026-09', accountId)
    const afterGap = await negativeCycle(userId, '2026-11', accountId)

    expect(afterGap).toMatchObject({ consecutiveNegativeCycles: 1, overdraftSuspended: false })
    expect(await loadProfileRow(profileId)).toMatchObject({
      overdraftSuspended: false,
      lastEvaluatedCycle: '2026-11',
    })
  })

  it('suspends after two adjacent negative cycles', async () => {
    const { profileId, userId } = await seedMediumProfile()
    const accountId = uuid()

    await negativeCycle(userId, '2026-11', accountId)
    const second = await negativeCycle(userId, '2026-12', accountId)

    expect(second).toMatchObject({
      consecutiveNegativeCycles: 2,
      overdraftSuspended: true,
      newlySuspended: true,
    })
    expect(await loadProfileRow(profileId)).toMatchObject({
      consecutiveNegativeCycles: 2,
      overdraftSuspended: true,
      lastEvaluatedCycle: '2026-12',
      version: 3,
    })
  })

  it('leaves the profile unchanged when the snapshot write fails inside the transaction', async () => {
    const { profileId, userId } = await seedMediumProfile()
    const accountId = uuid()
    await negativeCycle(userId, '2026-11', accountId)
    const before = await loadProfileRow(profileId)

    // Another customer's snapshot already occupies (accountId, 2026-12): our INSERT hits
    // uq_el_nrp_snapshots_account_cycle after the profile UPDATE has run in the same transaction.
    const other = await seedMediumProfile()
    await db.insert(elNrpSnapshots).values({
      riskProfileId: other.profileId,
      userId: other.userId,
      accountId,
      billingCycle: '2026-12',
      probabilityOfDefault: '0.1000',
      exposureAtDefault: '0.0000',
      lossGivenDefault: '0.7500',
      expectedLoss: '0.0000',
      grossProfit: '0.0000',
      netRiskAdjustedProfit: '0.0000',
    })

    await expect(negativeCycle(userId, '2026-12', accountId)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }),
    )

    const after = await loadProfileRow(profileId)
    expect(after).toEqual(before)
    expect(after).toMatchObject({
      consecutiveNegativeCycles: 1,
      overdraftSuspended: false,
      lastEvaluatedCycle: '2026-11',
      version: 2,
    })
    expect(await countSnapshots(profileId)).toBe(1)
  })

  it('serializes two concurrent evaluations of one cycle: one evaluates, the other replays', async () => {
    const { profileId, userId } = await seedMediumProfile()
    const accountId = uuid()

    const results = await Promise.all([
      negativeCycle(userId, '2026-10', accountId),
      negativeCycle(userId, '2026-10', accountId),
    ])

    expect(results.map((r) => r.replayed).toSorted()).toEqual([false, true])
    expect(results.every((r) => r.consecutiveNegativeCycles === 1)).toBe(true)
    expect(await countSnapshots(profileId)).toBe(1)
    expect(await loadProfileRow(profileId)).toMatchObject({ version: 2 })
  })
})
