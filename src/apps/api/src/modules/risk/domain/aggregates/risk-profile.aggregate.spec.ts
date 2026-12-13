import { describe, expect, it } from 'vitest'

import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { OverdraftSuspendedEvent } from '@/modules/risk/domain/events/overdraft-suspended.event.js'
import { RiskEvaluatedEvent } from '@/modules/risk/domain/events/risk-evaluated.event.js'
import { BillingCycle } from '@/modules/risk/domain/value-objects/billing-cycle.vo.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type {
  BillingCycleEvaluated,
  BillingCycleEvaluationOutcome,
} from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import type { IdGenerator } from '@/shared-kernel/domain/id-generator.js'

const PROFILE_ID = 'a1111111-1111-4111-8111-111111111111'
const USER_ID = '11111111-1111-4111-8111-111111111111'
const ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const SAVINGS_ACCOUNT_ID = '660e8400-e29b-41d4-a716-446655440001'
const EVENT_ID_1 = 'e1111111-1111-4111-8111-111111111111'
const EVENT_ID_2 = 'e2222222-2222-4222-8222-222222222222'
const BASE_DATE = new Date('2026-12-01T00:00:00.000Z')

const fixedIdGenerator = (eventId = EVENT_ID_2): IdGenerator => ({
  nextId: () => eventId,
})

function buildProfile(scoreInput: {
  kycScore: number
  creditScore: number
  tenureScore: number
  penaltyFlags?: number
  consecutiveNegativeCycles?: number
  overdraftSuspended?: boolean
  version?: number
  lastEvaluatedCycle?: string
}): RiskProfileAggregate {
  return RiskProfileAggregate.reconstitute({
    id: PROFILE_ID,
    userId: USER_ID,
    trustScore: TrustScore.calculate({
      kycScore: scoreInput.kycScore,
      creditScore: scoreInput.creditScore,
      tenureScore: scoreInput.tenureScore,
      penaltyFlags: scoreInput.penaltyFlags ?? 0,
    }),
    consecutiveNegativeCycles: scoreInput.consecutiveNegativeCycles ?? 0,
    overdraftSuspended: scoreInput.overdraftSuspended ?? false,
    version: scoreInput.version ?? 1,
    evaluatedAt: BASE_DATE,
    updatedAt: BASE_DATE,
    lastEvaluatedCycle:
      scoreInput.lastEvaluatedCycle === undefined
        ? null
        : BillingCycle.parse(scoreInput.lastEvaluatedCycle),
  })
}

// MEDIUM tier (T = 65, PD 0.10): EAD 200 -> EL = 0.10 * 200 * 0.75 = 15.0000
const mediumProfile = (overrides?: {
  consecutiveNegativeCycles?: number
  overdraftSuspended?: boolean
  lastEvaluatedCycle?: string
}): RiskProfileAggregate =>
  buildProfile({ kycScore: 35, creditScore: 20, tenureScore: 10, ...overrides })

const overdrawn = (grossProfit: string, accountId = ACCOUNT_ID) => ({
  accountId,
  balance: Money.fromDb('-200.0000'),
  pendingUnsettledDebits: Money.zero(),
  grossProfit: Money.fromDb(grossProfit),
})

const evaluate = (
  profile: RiskProfileAggregate,
  cycle: string,
  accounts: ReturnType<typeof overdrawn>[],
  idGenerator: IdGenerator = fixedIdGenerator(),
) =>
  profile.evaluateBillingCycle({
    billingCycle: BillingCycle.parse(cycle),
    accounts,
    evaluatedAt: new Date(`${cycle}-28T23:59:59.000Z`),
    idGenerator,
  })

const expectEvaluated = (outcome: BillingCycleEvaluationOutcome): BillingCycleEvaluated => {
  if (outcome.status !== 'EVALUATED') {
    throw new Error(`expected EVALUATED, got ${outcome.status}`)
  }
  return outcome
}

describe('risk profile aggregate (SR-2.1, SR-2.2, SR-2.3, SR-2.4, DR-3)', () => {
  describe('creation and reconstitution invariants', () => {
    it('creates a new profile with version 1 and emits RiskEvaluatedEvent', () => {
      const trustScore = TrustScore.calculate({
        kycScore: 38,
        creditScore: 30,
        tenureScore: 20,
      })

      const profile = RiskProfileAggregate.create({
        id: PROFILE_ID,
        userId: USER_ID,
        trustScore,
        evaluatedAt: BASE_DATE,
        eventId: EVENT_ID_1,
      })

      expect(profile.id).toBe(PROFILE_ID)
      expect(profile.userId).toBe(USER_ID)
      expect(profile.trustScore.score).toBe(88)
      expect(profile.riskTier).toBe(RiskTier.LOW)
      expect(profile.consecutiveNegativeCycles).toBe(0)
      expect(profile.overdraftSuspended).toBe(false)
      expect(profile.version).toBe(1)
      expect(profile.evaluatedAt).toBe(BASE_DATE)
      expect(profile.updatedAt).toBe(BASE_DATE)

      const events = profile.getDomainEvents()
      expect(events).toHaveLength(1)
      expect(events[0]).toBeInstanceOf(RiskEvaluatedEvent)
      const evaluated = events[0] as RiskEvaluatedEvent
      expect(evaluated.eventId).toBe(EVENT_ID_1)
      expect(evaluated.occurredAt).toBe(BASE_DATE)
      expect(evaluated.riskProfileId).toBe(PROFILE_ID)
      expect(evaluated.trustScore).toBe(88)
      expect(evaluated.riskTier).toBe(RiskTier.LOW)
      expect(evaluated.probabilityOfDefault).toBe('0.0200')
    })

    it('reconstitutes without emitting domain events and rejects invalid ids/counters', () => {
      const profile = buildProfile({ kycScore: 38, creditScore: 30, tenureScore: 20 })
      expect(profile.getDomainEvents()).toHaveLength(0)

      const validScore = TrustScore.calculate({ kycScore: 30, creditScore: 20, tenureScore: 10 })
      expect(() =>
        RiskProfileAggregate.reconstitute({
          id: '',
          userId: USER_ID,
          trustScore: validScore,
          consecutiveNegativeCycles: 0,
          overdraftSuspended: false,
          version: 1,
          evaluatedAt: BASE_DATE,
          updatedAt: BASE_DATE,
        }),
      ).toThrowError(RangeError)
      expect(() =>
        RiskProfileAggregate.reconstitute({
          id: PROFILE_ID,
          userId: '   ',
          trustScore: validScore,
          consecutiveNegativeCycles: 0,
          overdraftSuspended: false,
          version: 1,
          evaluatedAt: BASE_DATE,
          updatedAt: BASE_DATE,
        }),
      ).toThrowError(RangeError)
      expect(() =>
        RiskProfileAggregate.reconstitute({
          id: PROFILE_ID,
          userId: USER_ID,
          trustScore: validScore,
          consecutiveNegativeCycles: -1,
          overdraftSuspended: false,
          version: 1,
          evaluatedAt: BASE_DATE,
          updatedAt: BASE_DATE,
        }),
      ).toThrowError(RangeError)
      expect(() =>
        RiskProfileAggregate.reconstitute({
          id: PROFILE_ID,
          userId: USER_ID,
          trustScore: validScore,
          consecutiveNegativeCycles: 0,
          overdraftSuspended: false,
          version: 0,
          evaluatedAt: BASE_DATE,
          updatedAt: BASE_DATE,
        }),
      ).toThrowError(RangeError)
      expect(() =>
        RiskProfileAggregate.reconstitute({
          id: PROFILE_ID,
          userId: USER_ID,
          trustScore: validScore,
          lossGivenDefault: '1.5000',
          consecutiveNegativeCycles: 0,
          overdraftSuspended: false,
          version: 1,
          evaluatedAt: BASE_DATE,
          updatedAt: BASE_DATE,
        }),
      ).toThrowError(RangeError)
    })

    it('hydrates stored trustScore, riskTier, probabilityOfDefault, and lossGivenDefault faithfully into billing evaluations (M3)', () => {
      const hydratedScore = TrustScore.reconstitute({
        kycScore: 38,
        creditScore: 30,
        tenureScore: 20,
        penaltyFlags: 0,
        score: 70,
        tier: RiskTier.MEDIUM,
        probabilityOfDefault: '0.1500',
      })
      const profile = RiskProfileAggregate.reconstitute({
        id: PROFILE_ID,
        userId: USER_ID,
        trustScore: hydratedScore,
        lossGivenDefault: '0.8000',
        consecutiveNegativeCycles: 0,
        overdraftSuspended: false,
        version: 2,
        evaluatedAt: BASE_DATE,
        updatedAt: BASE_DATE,
      })

      expect(profile.trustScore.score).toBe(70)
      expect(profile.riskTier).toBe(RiskTier.MEDIUM)
      expect(profile.probabilityOfDefault).toBe('0.1500')
      expect(profile.lossGivenDefault).toBe('0.8000')

      // EAD 200 * PD 0.15 * LGD 0.80 = EL 24.0000; GP 10 -> NRP -14.0000
      const outcome = expectEvaluated(evaluate(profile, '2026-10', [overdrawn('10.0000')]))
      expect(outcome.customerMetrics.pd).toBe('0.1500')
      expect(outcome.customerMetrics.lgd).toBe('0.8000')
      expect(outcome.customerMetrics.expectedLoss.toDb()).toBe('24.0000')
      expect(outcome.customerMetrics.netRiskAdjustedProfit.toDb()).toBe('-14.0000')
    })
  })

  describe('account opening eligibility (UC-02, SR-2.1, SR-2.3, DR-3)', () => {
    it('assigns $500 overdraft for LOW tier (T >= 75) verified Current account', () => {
      const profile = buildProfile({ kycScore: 40, creditScore: 35, tenureScore: 0 }) // T = 75
      const result = profile.evaluateAccountEligibility({
        accountType: 'CURRENT',
        kycVerified: true,
      })

      expect(result.eligible).toBe(true)
      expect(result.trustScore).toBe(75)
      expect(result.riskTier).toBe(RiskTier.LOW)
      expect(result.overdraftLimit.toDb()).toBe('500.0000')
      expect(result.overdraftSuspended).toBe(false)
      expect(Object.keys(result).toSorted()).toEqual([
        'eligible',
        'overdraftLimit',
        'overdraftSuspended',
        'riskTier',
        'trustScore',
      ])
    })

    it('assigns $200 overdraft for MEDIUM tier (50 <= T < 75) verified Current account', () => {
      const upperMedium = buildProfile({ kycScore: 40, creditScore: 34, tenureScore: 0 }) // T = 74
      const lowerMedium = buildProfile({ kycScore: 30, creditScore: 20, tenureScore: 0 }) // T = 50

      expect(
        upperMedium
          .evaluateAccountEligibility({ accountType: 'CURRENT', kycVerified: true })
          .overdraftLimit.toDb(),
      ).toBe('200.0000')
      expect(
        lowerMedium
          .evaluateAccountEligibility({ accountType: 'CURRENT', kycVerified: true })
          .overdraftLimit.toDb(),
      ).toBe('200.0000')
    })

    it('rejects Current account for HIGH tier (30 <= T < 50) with ERR_RISK_THRESHOLD_EXCEEDED', () => {
      const highUpper = buildProfile({ kycScore: 30, creditScore: 19, tenureScore: 0 }) // T = 49
      const highLower = buildProfile({ kycScore: 20, creditScore: 10, tenureScore: 0 }) // T = 30

      expect(() =>
        highUpper.evaluateAccountEligibility({ accountType: 'CURRENT', kycVerified: true }),
      ).toThrowError(DomainError)
      expect(() =>
        highUpper.evaluateAccountEligibility({ accountType: 'CURRENT', kycVerified: true }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED }))
      expect(() =>
        highLower.evaluateAccountEligibility({ accountType: 'CURRENT', kycVerified: true }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED }))
    })

    it('blocks all automated account creation for CRITICAL tier (T < 30) with ERR_KYC_MANUAL_REVIEW_REQUIRED', () => {
      const critical = buildProfile({ kycScore: 20, creditScore: 9, tenureScore: 0 }) // T = 29

      expect(() =>
        critical.evaluateAccountEligibility({ accountType: 'CURRENT', kycVerified: true }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED }))

      expect(() =>
        critical.evaluateAccountEligibility({
          accountType: 'SAVINGS',
          kycVerified: true,
          openingDeposit: Money.fromDb('500.0000'),
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED }))
    })

    it('rejects Current account without verified KYC (DR-3) with ERR_KYC_MANUAL_REVIEW_REQUIRED', () => {
      const lowRisk = buildProfile({ kycScore: 38, creditScore: 30, tenureScore: 20 })

      expect(() =>
        lowRisk.evaluateAccountEligibility({ accountType: 'CURRENT', kycVerified: false }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED }))
    })

    it('enforces Savings $100.00 minimum opening deposit floor and requires openingDeposit (UC-02 4a, SR-2.3)', () => {
      const highRisk = buildProfile({
        kycScore: 25,
        creditScore: 15,
        tenureScore: 12,
        penaltyFlags: 10,
      }) // T = 42

      expect(() =>
        highRisk.evaluateAccountEligibility({
          accountType: 'SAVINGS',
          kycVerified: false,
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_MIN_BALANCE_FLOOR }))

      expect(() =>
        highRisk.evaluateAccountEligibility({
          accountType: 'SAVINGS',
          kycVerified: false,
          openingDeposit: Money.fromDb('99.9900'),
        }),
      ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_MIN_BALANCE_FLOOR }))

      const exactFloor = highRisk.evaluateAccountEligibility({
        accountType: 'SAVINGS',
        kycVerified: false,
        openingDeposit: Money.fromDb('100.0000'),
      })
      expect(exactFloor.eligible).toBe(true)
      expect(exactFloor.overdraftLimit.toDb()).toBe('0.0000')
      expect(exactFloor.overdraftSuspended).toBe(false)
    })

    it('caps Current overdraft limit at $0.0000 when overdraftSuspended is true', () => {
      const suspended = buildProfile({
        kycScore: 38,
        creditScore: 30,
        tenureScore: 20,
        consecutiveNegativeCycles: 2,
        overdraftSuspended: true,
      })

      const decision = suspended.evaluateAccountEligibility({
        accountType: 'CURRENT',
        kycVerified: true,
      })
      expect(decision.eligible).toBe(true)
      expect(decision.overdraftLimit.toDb()).toBe('0.0000')
      expect(decision.overdraftSuspended).toBe(true)
    })
  })

  describe('billing cycle EL/NRP evaluation & two-cycle overdraft suspension (SR-2.4)', () => {
    it('suspends overdraft on the 2nd adjacent negative NRP cycle and emits OverdraftSuspendedEvent once', () => {
      const profile = mediumProfile()

      // Cycle 1: GP 5 -> NRP = -10.0000; first evaluation ever starts the streak at 1
      const first = expectEvaluated(evaluate(profile, '2026-10', [overdrawn('5.0000')]))
      expect(first.customerMetrics.netRiskAdjustedProfit.toDb()).toBe('-10.0000')
      expect(first.consecutiveNegativeCycles).toBe(1)
      expect(first.overdraftSuspended).toBe(false)
      expect(first.newlySuspended).toBe(false)
      expect(profile.version).toBe(2)
      expect(profile.lastEvaluatedCycle?.value).toBe('2026-10')
      // A routine evaluation raises no event: its figures live in the snapshot rows
      expect(profile.getDomainEvents()).toHaveLength(0)

      // Cycle 2 (adjacent): GP 10 -> NRP = -5.0000 -> suspends L_max to $0
      const second = expectEvaluated(evaluate(profile, '2026-11', [overdrawn('10.0000')]))
      expect(second.customerMetrics.netRiskAdjustedProfit.toDb()).toBe('-5.0000')
      expect(second.consecutiveNegativeCycles).toBe(2)
      expect(second.overdraftSuspended).toBe(true)
      expect(second.newlySuspended).toBe(true)
      expect(profile.version).toBe(3)

      const cycle2Events = profile.getDomainEvents()
      expect(cycle2Events).toHaveLength(1)
      expect(cycle2Events[0]).toBeInstanceOf(OverdraftSuspendedEvent)
      const suspendedEvent = cycle2Events[0] as OverdraftSuspendedEvent
      expect(suspendedEvent.eventId).toBe(EVENT_ID_2)
      expect(suspendedEvent.occurredAt).toEqual(new Date('2026-11-28T23:59:59.000Z'))
      expect(suspendedEvent.riskProfileId).toBe(PROFILE_ID)
      expect(suspendedEvent.userId).toBe(USER_ID)
      expect(suspendedEvent.billingCycle).toBe('2026-11')
      expect(suspendedEvent.consecutiveNegativeCycles).toBe(2)
      expect(suspendedEvent.netRiskAdjustedProfit.toDb()).toBe('-5.0000')
      expect(suspendedEvent.exposureAtDefault.toDb()).toBe('200.0000')
      expect(suspendedEvent.expectedLoss.toDb()).toBe('15.0000')
      expect(suspendedEvent.grossProfit.toDb()).toBe('10.0000')
      expect(suspendedEvent.evaluatedAt).toEqual(new Date('2026-11-28T23:59:59.000Z'))

      // Subsequent Current account opening gets L_max = $0.0000
      const afterSuspension = profile.evaluateAccountEligibility({
        accountType: 'CURRENT',
        kycVerified: true,
      })
      expect(afterSuspension.overdraftLimit.toDb()).toBe('0.0000')
      profile.clearDomainEvents()

      // Cycle 3: still negative, stays suspended, does NOT duplicate OverdraftSuspendedEvent
      const third = expectEvaluated(evaluate(profile, '2026-12', [overdrawn('1.0000')]))
      expect(third.consecutiveNegativeCycles).toBe(3)
      expect(third.overdraftSuspended).toBe(true)
      expect(third.newlySuspended).toBe(false)
      expect(profile.getDomainEvents()).toHaveLength(0)
    })

    it('treats re-evaluation of the same or an earlier cycle as a no-op (#68)', () => {
      const profile = mediumProfile()
      evaluate(profile, '2026-10', [overdrawn('5.0000')])
      profile.clearDomainEvents()

      const sameCycle = evaluate(profile, '2026-10', [overdrawn('5.0000')])
      expect(sameCycle.status).toBe('ALREADY_EVALUATED')
      expect(sameCycle).toMatchObject({ lastEvaluatedCycle: BillingCycle.parse('2026-10') })

      const earlierCycle = evaluate(profile, '2026-09', [overdrawn('5.0000')])
      expect(earlierCycle.status).toBe('ALREADY_EVALUATED')

      expect(profile.consecutiveNegativeCycles).toBe(1)
      expect(profile.overdraftSuspended).toBe(false)
      expect(profile.version).toBe(2)
      expect(profile.lastEvaluatedCycle?.value).toBe('2026-10')
      expect(profile.getDomainEvents()).toHaveLength(0)
    })

    it('restarts the streak at 1 when negative cycles are not adjacent, so a gap never suspends', () => {
      const profile = mediumProfile()

      evaluate(profile, '2026-09', [overdrawn('5.0000')])
      const afterGap = expectEvaluated(evaluate(profile, '2026-11', [overdrawn('5.0000')]))

      expect(afterGap.consecutiveNegativeCycles).toBe(1)
      expect(afterGap.overdraftSuspended).toBe(false)
      expect(afterGap.newlySuspended).toBe(false)

      // The month after the gap is adjacent again: 2026-11 -> 2026-12 suspends
      const adjacent = expectEvaluated(evaluate(profile, '2026-12', [overdrawn('5.0000')]))
      expect(adjacent.consecutiveNegativeCycles).toBe(2)
      expect(adjacent.newlySuspended).toBe(true)
    })

    it('restarts a legacy streak at 1 when the profile has never recorded an evaluated cycle', () => {
      const legacy = mediumProfile({ consecutiveNegativeCycles: 1 })

      const outcome = expectEvaluated(evaluate(legacy, '2026-12', [overdrawn('5.0000')]))

      expect(outcome.consecutiveNegativeCycles).toBe(1)
      expect(outcome.overdraftSuspended).toBe(false)
    })

    it('continues a stored streak across the December to January boundary', () => {
      const profile = mediumProfile({ consecutiveNegativeCycles: 1, lastEvaluatedCycle: '2026-12' })

      const outcome = expectEvaluated(evaluate(profile, '2027-01', [overdrawn('5.0000')]))

      expect(outcome.consecutiveNegativeCycles).toBe(2)
      expect(outcome.newlySuspended).toBe(true)
    })

    it('resets the streak to 0 on non-negative NRP, including the $0.00 boundary', () => {
      const profile = mediumProfile({ consecutiveNegativeCycles: 1, lastEvaluatedCycle: '2026-11' })

      // GP 15 == EL 15 -> NRP = 0.0000 (not < 0)
      const breakEven = expectEvaluated(evaluate(profile, '2026-12', [overdrawn('15.0000')]))
      expect(breakEven.customerMetrics.netRiskAdjustedProfit.toDb()).toBe('0.0000')
      expect(breakEven.consecutiveNegativeCycles).toBe(0)

      // The next negative month starts a fresh streak of 1, so no suspension
      const next = expectEvaluated(evaluate(profile, '2027-01', [overdrawn('14.9900')]))
      expect(next.customerMetrics.netRiskAdjustedProfit.toDb()).toBe('-0.0100')
      expect(next.consecutiveNegativeCycles).toBe(1)
      expect(next.overdraftSuspended).toBe(false)
    })

    it('keeps an existing suspension when NRP recovers (staff review lifts it, not automation)', () => {
      const alreadySuspended = mediumProfile({
        consecutiveNegativeCycles: 2,
        overdraftSuspended: true,
        lastEvaluatedCycle: '2026-11',
      })

      const recovered = expectEvaluated(
        evaluate(alreadySuspended, '2026-12', [overdrawn('25.0000')]),
      )

      expect(recovered.consecutiveNegativeCycles).toBe(0)
      expect(recovered.overdraftSuspended).toBe(true)
      expect(recovered.newlySuspended).toBe(false)
    })

    it('decides on per-customer NRP summed across accounts, not on any single account', () => {
      const profile = mediumProfile({ consecutiveNegativeCycles: 1, lastEvaluatedCycle: '2026-11' })

      // Current: EAD 200, EL 15, GP 5 -> account NRP -10; Savings: EAD 0, GP 12 -> account NRP 12
      const outcome = expectEvaluated(
        evaluate(profile, '2026-12', [
          overdrawn('5.0000'),
          {
            accountId: SAVINGS_ACCOUNT_ID,
            balance: Money.fromDb('900.0000'),
            pendingUnsettledDebits: Money.zero(),
            grossProfit: Money.fromDb('12.0000'),
          },
        ]),
      )

      expect(outcome.accountMetrics.map((a) => a.accountId)).toEqual([
        ACCOUNT_ID,
        SAVINGS_ACCOUNT_ID,
      ])
      expect(outcome.accountMetrics[0]?.metrics.netRiskAdjustedProfit.toDb()).toBe('-10.0000')
      expect(outcome.accountMetrics[1]?.metrics.netRiskAdjustedProfit.toDb()).toBe('12.0000')
      expect(outcome.customerMetrics.ead.toDb()).toBe('200.0000')
      expect(outcome.customerMetrics.grossProfit.toDb()).toBe('17.0000')
      expect(outcome.customerMetrics.netRiskAdjustedProfit.toDb()).toBe('2.0000')
      expect(outcome.consecutiveNegativeCycles).toBe(0)
      expect(outcome.overdraftSuspended).toBe(false)
    })

    it('rejects an empty or duplicated account list with RangeError before any change', () => {
      const profile = mediumProfile()

      expect(() => evaluate(profile, '2026-12', [])).toThrowError(RangeError)
      expect(() =>
        evaluate(profile, '2026-12', [overdrawn('1.0000'), overdrawn('2.0000')]),
      ).toThrowError(RangeError)
      expect(() => evaluate(profile, '2026-12', [overdrawn('1.0000', '  ')])).toThrowError(
        RangeError,
      )
      expect(profile.version).toBe(1)
      expect(profile.lastEvaluatedCycle).toBeNull()
    })
  })

  describe('trust score recalculation (SR-2.1)', () => {
    it('recalculates trust score, increments version, and emits RiskEvaluatedEvent', () => {
      const profile = buildProfile({ kycScore: 38, creditScore: 30, tenureScore: 20 })
      const nextDate = new Date('2026-12-15T12:00:00.000Z')

      profile.recalculateTrustScore(
        { kycScore: 30, creditScore: 20, tenureScore: 10, suspiciousLockoutCount: 2 },
        nextDate,
        EVENT_ID_2,
      )

      expect(profile.trustScore.score).toBe(40)
      expect(profile.riskTier).toBe(RiskTier.HIGH)
      expect(profile.version).toBe(2)
      expect(profile.evaluatedAt).toBe(nextDate)
      expect(profile.getDomainEvents()).toHaveLength(1)
      expect(profile.getDomainEvents()[0]).toBeInstanceOf(RiskEvaluatedEvent)
      const recalculatedEvent = profile.getDomainEvents()[0] as RiskEvaluatedEvent
      expect(recalculatedEvent.eventId).toBe(EVENT_ID_2)
      expect(recalculatedEvent.occurredAt).toBe(nextDate)
    })
  })
})
