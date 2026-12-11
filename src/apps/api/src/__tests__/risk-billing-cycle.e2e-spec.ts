import { Test } from '@nestjs/testing'
import { outboxEvents } from '@workspace/database/audit'
import { elNrpSnapshots, trustProfiles } from '@workspace/database/risk'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { DrizzleOutboxWriter } from '@/modules/outbox/infrastructure/adapters/drizzle-outbox-writer.adapter.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { RISK_PROFILE_REPOSITORY_TOKEN } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type {
  OutboxMessage,
  OutboxWriterPort,
} from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { RiskProfileRepositoryPort } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { TestingModule } from '@nestjs/testing'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'

const uuid = (): string => globalThis.crypto.randomUUID()
const REQUEST_ID = `${globalThis.e2ePrefix}_risk_billing`.slice(0, 64)

interface Harness {
  readonly moduleRef: TestingModule
  readonly riskPort: RiskEvaluationPort
  readonly repository: RiskProfileRepositoryPort
  readonly db: NodePgDatabase<Record<string, unknown>>
}

async function createHarness(outboxOverride?: OutboxWriterPort): Promise<Harness> {
  const builder = Test.createTestingModule({ imports: [AppModule] })
  if (outboxOverride !== undefined) {
    builder.overrideProvider(OUTBOX_WRITER_PORT_TOKEN).useValue(outboxOverride)
  }
  const moduleRef = await builder.compile()
  await moduleRef.init()

  const db = moduleRef.get<NodePgDatabase<Record<string, unknown>> | null>(DB_TOKEN)
  if (db === null) {
    throw new Error(`[${globalThis.e2ePrefix}] DATABASE_URL is required for this suite.`)
  }
  return {
    moduleRef,
    riskPort: moduleRef.get<RiskEvaluationPort>(RISK_EVALUATION_PORT_TOKEN),
    repository: moduleRef.get<RiskProfileRepositoryPort>(RISK_PROFILE_REPOSITORY_TOKEN),
    db,
  }
}

/** MEDIUM tier (T = 65, PD 0.10): balance -200 -> EAD 200 -> EL 15.0000; GP 5 -> NRP -10. */
async function seedMediumProfile(h: Harness): Promise<{ profileId: string; userId: string }> {
  const profileId = uuid()
  const userId = uuid()
  await h.repository.save(
    RiskProfileAggregate.create({
      id: profileId,
      userId,
      trustScore: TrustScore.calculate({ kycScore: 35, creditScore: 20, tenureScore: 10 }),
      evaluatedAt: new Date('2026-08-01T00:00:00.000Z'),
      eventId: uuid(),
    }),
  )
  return { profileId, userId }
}

function negativeCycle(h: Harness, userId: string, billingCycle: string, accountId: string) {
  return h.riskPort.evaluateBillingCycle({
    userId,
    requestId: REQUEST_ID,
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
}

async function loadProfileRow(h: Harness, profileId: string) {
  const [row] = await h.db
    .select()
    .from(trustProfiles)
    .where(eq(trustProfiles.riskProfileId, profileId))
  return row
}

async function countSnapshots(h: Harness, profileId: string): Promise<number> {
  const rows = await h.db
    .select({ id: elNrpSnapshots.snapshotId })
    .from(elNrpSnapshots)
    .where(eq(elNrpSnapshots.riskProfileId, profileId))
  return rows.length
}

function loadOutboxRows(h: Harness, profileId: string) {
  return h.db.select().from(outboxEvents).where(eq(outboxEvents.aggregateId, profileId))
}

/**
 * #68 / #69: billing-cycle evaluation is idempotent per cycle, counts only adjacent months, and
 * commits the profile, its snapshot rows and its outbox event atomically (SR-2.4, DR-4,
 * ADR 0005, ADR 0007).
 *
 * Every row uses fresh random UUIDs (request IDs carry globalThis.e2ePrefix), so runs never
 * collide and nothing is deleted afterwards: snapshot, evaluation and outbox rows are
 * append-only evidence.
 */
describe('risk billing-cycle evaluation against postgresql (SR-2.4, DR-4, #68, #69)', () => {
  let h: Harness

  beforeAll(async () => {
    h = await createHarness()
  })

  afterAll(async () => {
    await h?.moduleRef.close()
  })

  it('does not advance the counter when the same cycle is evaluated again', async () => {
    const { profileId, userId } = await seedMediumProfile(h)
    const accountId = uuid()

    const first = await negativeCycle(h, userId, '2026-10', accountId)
    const again = await negativeCycle(h, userId, '2026-10', accountId)

    expect(first).toMatchObject({ consecutiveNegativeCycles: 1, replayed: false })
    expect(again).toMatchObject({
      consecutiveNegativeCycles: 1,
      overdraftSuspended: false,
      replayed: true,
    })
    expect(again.netRiskAdjustedProfit.toDb()).toBe(first.netRiskAdjustedProfit.toDb())
    expect(await countSnapshots(h, profileId)).toBe(1)
    expect(await loadProfileRow(h, profileId)).toMatchObject({
      consecutiveNegativeCycles: 1,
      overdraftSuspended: false,
      lastEvaluatedCycle: '2026-10',
      version: 2,
    })
    expect(await loadOutboxRows(h, profileId)).toHaveLength(0)
  })

  it('does not suspend after two non-adjacent negative cycles', async () => {
    const { profileId, userId } = await seedMediumProfile(h)
    const accountId = uuid()

    await negativeCycle(h, userId, '2026-09', accountId)
    const afterGap = await negativeCycle(h, userId, '2026-11', accountId)

    expect(afterGap).toMatchObject({ consecutiveNegativeCycles: 1, overdraftSuspended: false })
    expect(await loadProfileRow(h, profileId)).toMatchObject({
      overdraftSuspended: false,
      lastEvaluatedCycle: '2026-11',
    })
    expect(await loadOutboxRows(h, profileId)).toHaveLength(0)
  })

  it('suspends after two adjacent negative cycles and commits exactly one outbox row with it', async () => {
    const { profileId, userId } = await seedMediumProfile(h)
    const accountId = uuid()

    await negativeCycle(h, userId, '2026-11', accountId)
    const beforeSuspension = await h.riskPort.getRiskProfileByUserId(userId)
    expect(beforeSuspension?.currentOverdraftLimit.toDb()).toBe('200.0000')
    expect(beforeSuspension?.overdraftSuspended).toBe(false)

    const second = await negativeCycle(h, userId, '2026-12', accountId)
    await negativeCycle(h, userId, '2026-12', accountId) // replay: no second outbox row

    expect(second).toMatchObject({
      consecutiveNegativeCycles: 2,
      overdraftSuspended: true,
      newlySuspended: true,
    })
    expect(await loadProfileRow(h, profileId)).toMatchObject({
      consecutiveNegativeCycles: 2,
      overdraftSuspended: true,
      lastEvaluatedCycle: '2026-12',
      version: 3,
    })

    const outboxRows = await loadOutboxRows(h, profileId)
    expect(outboxRows).toHaveLength(1)
    expect(outboxRows[0]).toMatchObject({
      aggregateType: 'risk_profile',
      aggregateId: profileId,
      eventType: 'risk.overdraft_suspended',
      status: 'PENDING',
      payload: {
        schemaVersion: 1,
        audit: {
          actorId: null,
          role: null,
          accountId: null,
          action: 'risk.overdraft_suspended',
          resourceType: 'risk_profile',
          resourceId: profileId,
          amount: null,
          outcome: 'SUCCESS',
          reasonCode: 'NEGATIVE_NRP_CONSECUTIVE_CYCLES',
          requestId: REQUEST_ID,
        },
        data: {
          userId,
          riskProfileId: profileId,
          billingCycle: '2026-12',
          consecutiveNegativeCycles: 2,
          overdraftLimit: '0.0000',
          exposureAtDefault: '200.0000',
          expectedLoss: '15.0000',
          grossProfit: '5.0000',
          netRiskAdjustedProfit: '-10.0000',
        },
      },
    })

    // The suspension lowers the customer's effective Current Account L_max to $0.00 (SR-2.4).
    const snapshot = await h.riskPort.getRiskProfileByUserId(userId)
    expect(snapshot?.currentOverdraftLimit.toDb()).toBe('0.0000')
    expect(snapshot?.riskTier).toBe('MEDIUM')
  })

  it('leaves profile and outbox unchanged when the snapshot write fails inside the transaction', async () => {
    const { profileId, userId } = await seedMediumProfile(h)
    const accountId = uuid()
    await negativeCycle(h, userId, '2026-11', accountId)
    const before = await loadProfileRow(h, profileId)

    // Another customer's snapshot already occupies (accountId, 2026-12): our INSERT hits
    // uq_el_nrp_snapshots_account_cycle after the profile UPDATE has run in the same transaction.
    const other = await seedMediumProfile(h)
    await h.db.insert(elNrpSnapshots).values({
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
      trustScore: 65,
      riskTier: RiskTier.MEDIUM,
      consecutiveNegativeCycles: 0,
    })

    await expect(negativeCycle(h, userId, '2026-12', accountId)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }),
    )

    const after = await loadProfileRow(h, profileId)
    expect(after).toEqual(before)
    expect(after).toMatchObject({
      consecutiveNegativeCycles: 1,
      overdraftSuspended: false,
      lastEvaluatedCycle: '2026-11',
      version: 2,
    })
    expect(await countSnapshots(h, profileId)).toBe(1)
    expect(await loadOutboxRows(h, profileId)).toHaveLength(0)
  })

  it('serializes two concurrent evaluations of one cycle: one evaluates, the other replays', async () => {
    const { profileId, userId } = await seedMediumProfile(h)
    const accountId = uuid()

    const results = await Promise.all([
      negativeCycle(h, userId, '2026-10', accountId),
      negativeCycle(h, userId, '2026-10', accountId),
    ])

    expect(results.map((r) => r.replayed).toSorted()).toEqual([false, true])
    expect(results.every((r) => r.consecutiveNegativeCycles === 1)).toBe(true)
    expect(await countSnapshots(h, profileId)).toBe(1)
    expect(await loadProfileRow(h, profileId)).toMatchObject({ version: 2 })
  })

  it('replays historical snapshots with exact point-in-time trustScore, riskTier, PD, streak, and suspension after later profile mutations (M1)', async () => {
    const { profileId, userId } = await seedMediumProfile(h)
    const accountId = uuid()

    // Cycle 1 (2026-10): MEDIUM (65, PD 0.1000), streak 1, not suspended
    const cycle1 = await negativeCycle(h, userId, '2026-10', accountId)
    expect(cycle1).toMatchObject({
      trustScore: 65,
      riskTier: RiskTier.MEDIUM,
      probabilityOfDefault: '0.1000',
      lossGivenDefault: '0.7500',
      consecutiveNegativeCycles: 1,
      overdraftSuspended: false,
      replayed: false,
    })

    // Cycle 2 (2026-11): MEDIUM (65, PD 0.1000), streak 2 -> overdraft suspended
    const cycle2 = await negativeCycle(h, userId, '2026-11', accountId)
    expect(cycle2).toMatchObject({
      trustScore: 65,
      riskTier: RiskTier.MEDIUM,
      probabilityOfDefault: '0.1000',
      consecutiveNegativeCycles: 2,
      overdraftSuspended: true,
      newlySuspended: true,
      replayed: false,
    })

    // Later re-score customer to LOW (95, PD 0.0200) via account opening evaluation
    await h.riskPort.evaluateAccountOpening({
      userId,
      accountType: 'CURRENT',
      kycVerified: true,
      requestId: REQUEST_ID,
      actorRole: Role.CUSTOMER,
      trustScoreComponents: { kycScore: 40, creditScore: 35, tenureScore: 20 },
      evaluatedAt: new Date('2026-12-01T00:00:00.000Z'),
    })

    // Current profile now reflects trustScore 95, riskTier LOW, consecutiveNegativeCycles 2, overdraftSuspended true
    expect(await loadProfileRow(h, profileId)).toMatchObject({
      trustScore: 95,
      riskTier: RiskTier.LOW,
      probabilityOfDefault: '0.0200',
      consecutiveNegativeCycles: 2,
      overdraftSuspended: true,
    })

    // Replaying 2026-10 must return 2026-10's exact point-in-time snapshot state
    const replayedCycle1 = await negativeCycle(h, userId, '2026-10', accountId)
    expect(replayedCycle1).toMatchObject({
      billingCycle: '2026-10',
      trustScore: 65,
      riskTier: RiskTier.MEDIUM,
      probabilityOfDefault: '0.1000',
      lossGivenDefault: '0.7500',
      consecutiveNegativeCycles: 1,
      overdraftSuspended: false,
      newlySuspended: false,
      replayed: true,
    })
    expect(replayedCycle1.expectedLoss.toDb()).toBe('15.0000')
    expect(replayedCycle1.netRiskAdjustedProfit.toDb()).toBe('-10.0000')

    // Replaying 2026-11 must return 2026-11's exact point-in-time snapshot state
    const replayedCycle2 = await negativeCycle(h, userId, '2026-11', accountId)
    expect(replayedCycle2).toMatchObject({
      billingCycle: '2026-11',
      trustScore: 65,
      riskTier: RiskTier.MEDIUM,
      probabilityOfDefault: '0.1000',
      lossGivenDefault: '0.7500',
      consecutiveNegativeCycles: 2,
      overdraftSuspended: true,
      newlySuspended: false,
      replayed: true,
    })
  })
})

describe('risk billing-cycle rollback when the outbox write fails (DR-4, ADR 0005, #69)', () => {
  let h: Harness

  beforeAll(async () => {
    // Writes the real outbox row on the caller's transaction, then fails: proves the already
    // inserted outbox row, the snapshot rows and the profile update all roll back together.
    const realWriter = new DrizzleOutboxWriter()
    h = await createHarness({
      async append(tx: TransactionContext, messages: readonly OutboxMessage[]): Promise<void> {
        await realWriter.append(tx, messages)
        if (messages.length > 0) {
          throw Object.assign(new Error('forced outbox failure'), { code: '57014' })
        }
      },
    })
  })

  afterAll(async () => {
    await h?.moduleRef.close()
  })

  it('keeps the profile, snapshots and outbox untouched when the suspension cannot be published', async () => {
    const { profileId, userId } = await seedMediumProfile(h)
    const accountId = uuid()
    await negativeCycle(h, userId, '2026-11', accountId) // no event -> append([]) succeeds
    const before = await loadProfileRow(h, profileId)

    await expect(negativeCycle(h, userId, '2026-12', accountId)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }),
    )

    expect(await loadProfileRow(h, profileId)).toEqual(before)
    expect(before).toMatchObject({ overdraftSuspended: false, lastEvaluatedCycle: '2026-11' })
    expect(await countSnapshots(h, profileId)).toBe(1)
    expect(await loadOutboxRows(h, profileId)).toHaveLength(0)
  })
})
