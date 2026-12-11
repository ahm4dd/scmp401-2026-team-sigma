import { describe, expect, it, vi } from 'vitest'

import { runInDrizzleTransaction } from '@/app/database/drizzle-transaction.js'
import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import { DrizzleRiskProfileRepository } from '@/modules/risk/infrastructure/repositories/drizzle-risk-profile.repository.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'

const PROFILE_ID = 'a1111111-1111-4111-8111-111111111111'
const USER_ID = '11111111-1111-4111-8111-111111111111'
const ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const EVENT_ID = 'e1111111-1111-4111-8111-111111111111'
const BASE_DATE = new Date('2026-12-01T00:00:00.000Z')

function makeProfile(): RiskProfileAggregate {
  return RiskProfileAggregate.create({
    id: PROFILE_ID,
    userId: USER_ID,
    trustScore: TrustScore.calculate({ kycScore: 35, creditScore: 25, tenureScore: 15 }),
    evaluatedAt: BASE_DATE,
    eventId: EVENT_ID,
  })
}

function makeTxExecutor(overrides: Record<string, unknown>): DrizzleExecutor {
  return {
    execute: vi.fn().mockResolvedValue(undefined),
    transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(overrides)),
    ...overrides,
  } as unknown as DrizzleExecutor
}

describe('drizzle risk profile repository (ADR 0007 SQLSTATE mapping)', () => {
  it('fails closed with ERR_INTERNAL when DB_TOKEN is null', async () => {
    const repo = new DrizzleRiskProfileRepository(null)

    await expect(repo.findByUserId(USER_ID)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })

  it('maps PostgreSQL SQLSTATE 23505 (unique violation on trust_profiles) to ERR_TX_ROLLBACK, never ERR_CONCURRENT_TX_CONFLICT', async () => {
    const values = vi.fn().mockRejectedValue(
      Object.assign(new Error('duplicate key value violates unique constraint'), {
        code: '23505',
        constraint: 'uq_trust_profiles_user_id',
      }),
    )
    const db = makeTxExecutor({ insert: vi.fn().mockReturnValue({ values }) })
    const repo = new DrizzleRiskProfileRepository(db)

    await expect(repo.save(makeProfile())).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }),
    )
  })

  it('maps PostgreSQL SQLSTATE 23505 on el_nrp_snapshots to ERR_TX_ROLLBACK inside a transaction', async () => {
    const values = vi.fn().mockRejectedValue(
      Object.assign(new Error('duplicate key'), {
        cause: { code: '23505', constraint: 'uq_el_nrp_snapshots_account_cycle' },
      }),
    )
    const txExec = {
      execute: vi.fn().mockResolvedValue(undefined),
      insert: vi.fn().mockReturnValue({ values }),
    }
    const db = makeTxExecutor(txExec)
    const repo = new DrizzleRiskProfileRepository(db)

    await expect(
      runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
        await repo.recordElNrpSnapshots(tx, [
          {
            riskProfileId: PROFILE_ID,
            userId: USER_ID,
            accountId: ACCOUNT_ID,
            billingCycle: '2026-12',
            probabilityOfDefault: '0.0200',
            exposureAtDefault: Money.zero(),
            lossGivenDefault: '0.7500',
            expectedLoss: Money.zero(),
            grossProfit: Money.zero(),
            netRiskAdjustedProfit: Money.zero(),
            overdraftSuspended: false,
            evaluatedAt: BASE_DATE,
          },
        ])
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }))
  })

  it.each(['55P03', '40P01', '40001'])(
    'maps concurrency SQLSTATE %s to ERR_CONCURRENT_TX_CONFLICT',
    async (code) => {
      const limit = vi.fn().mockRejectedValue({ code })
      const where = vi.fn().mockReturnValue({ limit })
      const from = vi.fn().mockReturnValue({ where })
      const db = makeTxExecutor({ select: vi.fn().mockReturnValue({ from }) })
      const repo = new DrizzleRiskProfileRepository(db)

      await expect(repo.findByUserId(USER_ID)).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT }),
      )
    },
  )

  it('maps stale expectedVersion update (0 rows returned) to ERR_CONCURRENT_TX_CONFLICT', async () => {
    const returning = vi.fn().mockResolvedValue([])
    const where = vi.fn().mockReturnValue({ returning })
    const set = vi.fn().mockReturnValue({ where })
    const db = makeTxExecutor({ update: vi.fn().mockReturnValue({ set }) })
    const repo = new DrizzleRiskProfileRepository(db)

    await expect(repo.save(makeProfile(), 1)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT }),
    )
  })

  it('executes recordEvaluation on the caller transaction when tx is passed', async () => {
    const values = vi.fn().mockResolvedValue(undefined)
    const txInsert = vi.fn().mockReturnValue({ values })
    const txExec = {
      execute: vi.fn().mockResolvedValue(undefined),
      insert: txInsert,
    }
    const db = makeTxExecutor(txExec)
    const repo = new DrizzleRiskProfileRepository(db)

    await runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
      await repo.recordEvaluation(
        {
          riskProfileId: PROFILE_ID,
          userId: USER_ID,
          triggerReason: 'ACCOUNT_OPENING',
          kycScore: 35,
          creditScore: 25,
          tenureScore: 15,
          penaltyFlags: 0,
          trustScore: 75,
          riskTier: RiskTier.LOW,
          assignedOverdraftLimit: Money.fromDb('500.0000'),
          evaluatedAt: BASE_DATE,
        },
        tx,
      )
    })

    expect(txInsert).toHaveBeenCalledTimes(1)
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        riskProfileId: PROFILE_ID,
        userId: USER_ID,
        assignedOverdraftLimit: '500.0000',
      }),
    )
  })
})
