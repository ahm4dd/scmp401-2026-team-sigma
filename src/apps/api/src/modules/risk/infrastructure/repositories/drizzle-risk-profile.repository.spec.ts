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
            trustScore: 75,
            riskTier: RiskTier.LOW,
            consecutiveNegativeCycles: 0,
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

  it('hydrates persisted trustScore, riskTier, probabilityOfDefault, and lossGivenDefault verbatim without recalculating (M3)', async () => {
    const persistedRow = {
      riskProfileId: PROFILE_ID,
      userId: USER_ID,
      // Components sum to 88 (LOW / 0.0200), while persisted columns store 70 / MEDIUM / 0.1500 / 0.8000.
      kycScore: 38,
      creditScore: 30,
      tenureScore: 20,
      penaltyFlags: 0,
      trustScore: 70,
      riskTier: RiskTier.MEDIUM,
      probabilityOfDefault: '0.1500',
      lossGivenDefault: '0.8000',
      consecutiveNegativeCycles: 1,
      overdraftSuspended: false,
      lastEvaluatedCycle: '2026-10',
      version: 4,
      evaluatedAt: BASE_DATE,
      updatedAt: BASE_DATE,
    }
    const limit = vi.fn().mockResolvedValue([persistedRow])
    const where = vi.fn().mockReturnValue({ limit })
    const from = vi.fn().mockReturnValue({ where })
    const db = makeTxExecutor({ select: vi.fn().mockReturnValue({ from }) })
    const repo = new DrizzleRiskProfileRepository(db)

    const hydrated = await repo.findByUserId(USER_ID)
    expect(hydrated).not.toBeNull()
    expect(hydrated?.trustScore.score).toBe(70)
    expect(hydrated?.riskTier).toBe(RiskTier.MEDIUM)
    expect(hydrated?.probabilityOfDefault).toBe('0.1500')
    expect(hydrated?.lossGivenDefault).toBe('0.8000')
    expect(hydrated?.currentOverdraftLimit.toDb()).toBe('200.0000')
    expect(hydrated?.lastEvaluatedCycle?.value).toBe('2026-10')
    expect(hydrated?.version).toBe(4)
  })

  it('acquires pg_advisory_xact_lock before SELECT FOR UPDATE and before tx insert (M2)', async () => {
    const callOrder: string[] = []
    const forUpdate = vi.fn().mockImplementation(async () => {
      callOrder.push('selectForUpdate')
      return []
    })
    const limit = vi.fn().mockReturnValue({ for: forUpdate })
    const where = vi.fn().mockReturnValue({ limit })
    const from = vi.fn().mockReturnValue({ where })
    const txValues = vi.fn().mockImplementation(async () => {
      callOrder.push('insert')
    })
    const txExecute = vi.fn().mockImplementation(async () => {
      callOrder.push('advisoryLock')
    })
    const txExec = {
      execute: txExecute,
      select: vi.fn().mockReturnValue({ from }),
      insert: vi.fn().mockReturnValue({ values: txValues }),
    }
    const db = makeTxExecutor(txExec)
    const repo = new DrizzleRiskProfileRepository(db)

    await runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, async (tx) => {
      const existing = await repo.findByUserIdForUpdate(tx, USER_ID)
      expect(existing).toBeNull()
      await repo.save(makeProfile(), undefined, tx)
    })

    // First execute is set_config('lock_timeout', ...), then advisoryLock -> selectForUpdate -> advisoryLock -> insert
    expect(callOrder).toEqual([
      'advisoryLock',
      'advisoryLock',
      'selectForUpdate',
      'advisoryLock',
      'insert',
    ])
  })

  it('maps SQLSTATE 55P03 on advisory lock wait inside findByUserIdForUpdate to ERR_CONCURRENT_TX_CONFLICT (M2)', async () => {
    const txExecute = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce({ code: '55P03' })
    const db = makeTxExecutor({ execute: txExecute })
    const repo = new DrizzleRiskProfileRepository(db)

    await expect(
      runInDrizzleTransaction(db, { lockTimeoutMs: 2000 }, (tx) =>
        repo.findByUserIdForUpdate(tx, USER_ID),
      ),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT }))
  })
})
