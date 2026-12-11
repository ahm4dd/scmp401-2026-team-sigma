import { describe, expect, it } from 'vitest'

import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { AmlThresholdFlaggedEvent } from '@/modules/risk/domain/events/aml-threshold-flagged.event.js'
import { OverdraftSuspendedEvent } from '@/modules/risk/domain/events/overdraft-suspended.event.js'
import { RiskEvaluatedEvent } from '@/modules/risk/domain/events/risk-evaluated.event.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

const PROFILE_ID = 'a1111111-1111-4111-8111-111111111111'
const USER_ID = '11111111-1111-4111-8111-111111111111'
const ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const BASE_DATE = new Date('2026-12-01T00:00:00.000Z')

function buildProfile(scoreInput: {
  kycScore: number
  creditScore: number
  tenureScore: number
  penaltyFlags?: number
  consecutiveNegativeCycles?: number
  overdraftSuspended?: boolean
  version?: number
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
  })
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
      expect(evaluated.riskProfileId).toBe(PROFILE_ID)
      expect(evaluated.trustScore).toBe(88)
      expect(evaluated.riskTier).toBe(RiskTier.LOW)
      expect(evaluated.probabilityOfDefault).toBe('0.0200')

      const withDefaultDate = RiskProfileAggregate.create({
        id: PROFILE_ID,
        userId: USER_ID,
        trustScore,
      })
      expect(withDefaultDate.evaluatedAt).toBeInstanceOf(Date)
      withDefaultDate.recalculateTrustScore({ kycScore: 30, creditScore: 20, tenureScore: 10 })
      expect(withDefaultDate.version).toBe(2)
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
      expect(result.minBalanceFloor.toDb()).toBe('0.0000')
      expect(result.interestRate).toBe('0.0000')
      expect(result.overdraftSuspended).toBe(false)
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

    it('enforces Savings $100.00 minimum opening deposit floor (SR-2.3)', () => {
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
      expect(exactFloor.minBalanceFloor.toDb()).toBe('100.0000')
      expect(exactFloor.interestRate).toBe('0.0250')

      const preCheck = highRisk.evaluateAccountEligibility({
        accountType: 'SAVINGS',
        kycVerified: false,
      })
      expect(preCheck.eligible).toBe(true)
      expect(preCheck.minBalanceFloor.toDb()).toBe('100.0000')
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
    it('suspends overdraft on 2nd consecutive negative NRP cycle and emits OverdraftSuspendedEvent once', () => {
      const profile = buildProfile({ kycScore: 35, creditScore: 20, tenureScore: 10 }) // T = 65 MEDIUM (PD 0.10)
      const cycle1Date = new Date('2026-10-31T23:59:59.000Z')
      const cycle2Date = new Date('2026-11-30T23:59:59.000Z')
      const cycle3Date = new Date('2026-12-31T23:59:59.000Z')

      // Cycle 1: EAD = 200 -> EL = 15.0000, GP = 5.0000 -> NRP = -10.0000 (1 negative cycle, not yet suspended)
      const first = profile.evaluateBillingCycle({
        accountId: ACCOUNT_ID,
        billingCycle: '2026-10',
        balance: Money.fromDb('-200.0000'),
        pendingUnsettledDebits: Money.zero(),
        grossProfit: Money.fromDb('5.0000'),
        evaluatedAt: cycle1Date,
      })
      expect(first.metrics.netRiskAdjustedProfit.toDb()).toBe('-10.0000')
      expect(first.consecutiveNegativeCycles).toBe(1)
      expect(first.overdraftSuspended).toBe(false)
      expect(first.newlySuspended).toBe(false)
      expect(profile.version).toBe(2)
      expect(profile.getDomainEvents().every((e) => e instanceof RiskEvaluatedEvent)).toBe(true)
      profile.clearDomainEvents()

      // Cycle 2: second consecutive negative NRP -> suspends L_max to $0 and emits OverdraftSuspendedEvent
      const second = profile.evaluateBillingCycle({
        accountId: ACCOUNT_ID,
        billingCycle: '2026-11',
        balance: Money.fromDb('-200.0000'),
        pendingUnsettledDebits: Money.zero(),
        grossProfit: Money.fromDb('10.0000'),
        evaluatedAt: cycle2Date,
      })
      expect(second.metrics.netRiskAdjustedProfit.toDb()).toBe('-5.0000')
      expect(second.consecutiveNegativeCycles).toBe(2)
      expect(second.overdraftSuspended).toBe(true)
      expect(second.newlySuspended).toBe(true)
      expect(profile.version).toBe(3)

      const cycle2Events = profile.getDomainEvents()
      expect(cycle2Events).toHaveLength(2)
      expect(cycle2Events[0]).toBeInstanceOf(OverdraftSuspendedEvent)
      const suspendedEvent = cycle2Events[0] as OverdraftSuspendedEvent
      expect(suspendedEvent.riskProfileId).toBe(PROFILE_ID)
      expect(suspendedEvent.userId).toBe(USER_ID)
      expect(suspendedEvent.accountId).toBe(ACCOUNT_ID)
      expect(suspendedEvent.billingCycle).toBe('2026-11')
      expect(suspendedEvent.consecutiveNegativeCycles).toBe(2)
      expect(suspendedEvent.netRiskAdjustedProfit.toDb()).toBe('-5.0000')
      expect(cycle2Events[1]).toBeInstanceOf(RiskEvaluatedEvent)

      // Subsequent Current account opening gets L_max = $0.0000
      const afterSuspension = profile.evaluateAccountEligibility({
        accountType: 'CURRENT',
        kycVerified: true,
      })
      expect(afterSuspension.overdraftLimit.toDb()).toBe('0.0000')
      profile.clearDomainEvents()

      // Cycle 3: still negative, stays suspended, does NOT duplicate OverdraftSuspendedEvent
      const third = profile.evaluateBillingCycle({
        accountId: ACCOUNT_ID,
        billingCycle: '2026-12',
        balance: Money.fromDb('-100.0000'),
        pendingUnsettledDebits: Money.zero(),
        grossProfit: Money.fromDb('1.0000'),
        evaluatedAt: cycle3Date,
      })
      expect(third.consecutiveNegativeCycles).toBe(3)
      expect(third.overdraftSuspended).toBe(true)
      expect(third.newlySuspended).toBe(false)
      expect(profile.getDomainEvents()).toHaveLength(1)
      expect(profile.getDomainEvents()[0]).toBeInstanceOf(RiskEvaluatedEvent)
    })

    it('resets consecutiveNegativeCycles on non-negative NRP without silently unsuspending overdraft', () => {
      const profile = buildProfile({
        kycScore: 38,
        creditScore: 30,
        tenureScore: 20,
        consecutiveNegativeCycles: 1,
        overdraftSuspended: false,
      })
      const recovered = profile.evaluateBillingCycle({
        balance: Money.fromDb('500.0000'),
        pendingUnsettledDebits: Money.zero(),
        grossProfit: Money.zero(),
        evaluatedAt: new Date('2026-12-31T00:00:00.000Z'),
      })
      expect(recovered.consecutiveNegativeCycles).toBe(0)
      expect(recovered.overdraftSuspended).toBe(false)

      const alreadySuspended = buildProfile({
        kycScore: 38,
        creditScore: 30,
        tenureScore: 20,
        consecutiveNegativeCycles: 2,
        overdraftSuspended: true,
      })
      const postSuspensionRecovery = alreadySuspended.evaluateBillingCycle({
        balance: Money.fromDb('1000.0000'),
        pendingUnsettledDebits: Money.zero(),
        grossProfit: Money.fromDb('25.0000'),
        evaluatedAt: new Date('2026-12-31T00:00:00.000Z'),
      })
      expect(postSuspensionRecovery.consecutiveNegativeCycles).toBe(0)
      expect(postSuspensionRecovery.overdraftSuspended).toBe(true)
    })
  })

  describe('trust score recalculation and AML threshold (DR-3)', () => {
    it('recalculates trust score, increments version, and emits RiskEvaluatedEvent', () => {
      const profile = buildProfile({ kycScore: 38, creditScore: 30, tenureScore: 20 })
      const nextDate = new Date('2026-12-15T12:00:00.000Z')

      profile.recalculateTrustScore(
        { kycScore: 30, creditScore: 20, tenureScore: 10, suspiciousLockoutCount: 2 },
        nextDate,
      )

      expect(profile.trustScore.score).toBe(40)
      expect(profile.riskTier).toBe(RiskTier.HIGH)
      expect(profile.version).toBe(2)
      expect(profile.evaluatedAt).toBe(nextDate)
      expect(profile.getDomainEvents()).toHaveLength(1)
      expect(profile.getDomainEvents()[0]).toBeInstanceOf(RiskEvaluatedEvent)
    })

    it('flags single transactions >= $10,000.00 for AML compliance (DR-3)', () => {
      const profile = buildProfile({ kycScore: 38, creditScore: 30, tenureScore: 20 })

      const below = profile.checkAmlThreshold(Money.fromDb('9999.9900'))
      expect(below.amlFlagged).toBe(false)
      expect(below.threshold.toDb()).toBe('10000.0000')

      const exact = profile.checkAmlThreshold(Money.fromDb('10000.0000'))
      expect(exact.amlFlagged).toBe(true)
      expect(exact.threshold.toDb()).toBe('10000.0000')

      const above = RiskProfileAggregate.evaluateAmlThreshold(Money.fromDb('10000.0100'))
      expect(above.amlFlagged).toBe(true)

      const amlEvent = new AmlThresholdFlaggedEvent({
        userId: USER_ID,
        accountId: ACCOUNT_ID,
        amount: Money.fromDb('10000.0000'),
        threshold: exact.threshold,
      })
      expect(amlEvent.eventName).toBe('AmlThresholdFlaggedEvent')
      expect(amlEvent.userId).toBe(USER_ID)
      expect(amlEvent.accountId).toBe(ACCOUNT_ID)
      expect(amlEvent.amount.toDb()).toBe('10000.0000')
      expect(amlEvent.threshold.toDb()).toBe('10000.0000')
    })
  })
})
