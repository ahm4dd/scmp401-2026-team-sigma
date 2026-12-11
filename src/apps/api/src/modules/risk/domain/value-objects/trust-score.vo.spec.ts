import { describe, expect, it } from 'vitest'

import {
  RiskTier,
  deriveRiskTier,
  probabilityOfDefaultForTier,
  currentOverdraftLimitForTier,
} from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'

import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'

describe('trust score and risk tier value objects (SR-2.1)', () => {
  describe('tier thresholds and mappings', () => {
    it('classifies exact tier boundary scores (75 vs 74, 50 vs 49, 30 vs 29)', () => {
      expect(deriveRiskTier(100)).toBe(RiskTier.LOW)
      expect(deriveRiskTier(75)).toBe(RiskTier.LOW)
      expect(deriveRiskTier(74)).toBe(RiskTier.MEDIUM)
      expect(deriveRiskTier(50)).toBe(RiskTier.MEDIUM)
      expect(deriveRiskTier(49)).toBe(RiskTier.HIGH)
      expect(deriveRiskTier(30)).toBe(RiskTier.HIGH)
      expect(deriveRiskTier(29)).toBe(RiskTier.CRITICAL)
      expect(deriveRiskTier(0)).toBe(RiskTier.CRITICAL)
    })

    it('rejects out-of-range or non-integer scores when deriving tier', () => {
      expect(() => deriveRiskTier(-1)).toThrowError(RangeError)
      expect(() => deriveRiskTier(101)).toThrowError(RangeError)
      expect(() => deriveRiskTier(74.5)).toThrowError(RangeError)
      expect(() => deriveRiskTier(Number.NaN)).toThrowError(RangeError)
    })

    it('maps each risk tier to exact decimal-string PD and overdraft limits', () => {
      expect(probabilityOfDefaultForTier(RiskTier.LOW)).toBe('0.0200')
      expect(probabilityOfDefaultForTier(RiskTier.MEDIUM)).toBe('0.1000')
      expect(probabilityOfDefaultForTier(RiskTier.HIGH)).toBe('0.2500')
      expect(probabilityOfDefaultForTier(RiskTier.CRITICAL)).toBe('0.5000')

      expect(currentOverdraftLimitForTier(RiskTier.LOW).toDb()).toBe('500.0000')
      expect(currentOverdraftLimitForTier(RiskTier.MEDIUM).toDb()).toBe('200.0000')
      expect(currentOverdraftLimitForTier(RiskTier.HIGH).toDb()).toBe('0.0000')
      expect(currentOverdraftLimitForTier(RiskTier.CRITICAL).toDb()).toBe('0.0000')
    })
  })

  describe('trust score calculation and clamping', () => {
    it('computes T = clamp(K_KYC + H_credit + B_tenure - F_flags, 0, 100) with raw penaltyFlags', () => {
      const lowRisk = TrustScore.calculate({
        kycScore: 38,
        creditScore: 30,
        tenureScore: 20,
        penaltyFlags: 0,
      })

      expect(lowRisk.score).toBe(88)
      expect(lowRisk.tier).toBe(RiskTier.LOW)
      expect(lowRisk.kycScore).toBe(38)
      expect(lowRisk.creditScore).toBe(30)
      expect(lowRisk.tenureScore).toBe(20)
      expect(lowRisk.penaltyFlags).toBe(0)
      expect(lowRisk.probabilityOfDefault).toBe('0.0200')
      expect(lowRisk.currentOverdraftLimit.toDb()).toBe('500.0000')
    })

    it('computes penalty deductions of 15 per default/chargeback and 10 per suspicious lockout', () => {
      // 35 + 30 + 20 = 85; penalties = 2 * 15 + 1 * 10 = 40; T = 45 (HIGH)
      const penalized = TrustScore.calculate({
        kycScore: 35,
        creditScore: 30,
        tenureScore: 20,
        defaultOrChargebackCount: 2,
        suspiciousLockoutCount: 1,
      })

      expect(penalized.penaltyFlags).toBe(40)
      expect(penalized.score).toBe(45)
      expect(penalized.tier).toBe(RiskTier.HIGH)
      expect(penalized.probabilityOfDefault).toBe('0.2500')
      expect(penalized.currentOverdraftLimit.toDb()).toBe('0.0000')
    })

    it('clamps negative raw scores to 0 (CRITICAL) and maximum components to 100 (LOW)', () => {
      const floored = TrustScore.calculate({
        kycScore: 10,
        creditScore: 5,
        tenureScore: 0,
        defaultOrChargebackCount: 3,
      })
      expect(floored.penaltyFlags).toBe(45)
      expect(floored.score).toBe(0)
      expect(floored.tier).toBe(RiskTier.CRITICAL)

      const capped = TrustScore.calculate({
        kycScore: 40,
        creditScore: 35,
        tenureScore: 25,
      })
      expect(capped.penaltyFlags).toBe(0)
      expect(capped.score).toBe(100)
      expect(capped.tier).toBe(RiskTier.LOW)
    })

    it('preserves exact tier transitions at 75/74, 50/49, and 30/29', () => {
      expect(TrustScore.calculate({ kycScore: 40, creditScore: 35, tenureScore: 0 }).tier).toBe(
        RiskTier.LOW,
      )
      expect(TrustScore.calculate({ kycScore: 40, creditScore: 34, tenureScore: 0 }).tier).toBe(
        RiskTier.MEDIUM,
      )
      expect(TrustScore.calculate({ kycScore: 30, creditScore: 20, tenureScore: 0 }).tier).toBe(
        RiskTier.MEDIUM,
      )
      expect(TrustScore.calculate({ kycScore: 30, creditScore: 19, tenureScore: 0 }).tier).toBe(
        RiskTier.HIGH,
      )
      expect(TrustScore.calculate({ kycScore: 20, creditScore: 10, tenureScore: 0 }).tier).toBe(
        RiskTier.HIGH,
      )
      expect(TrustScore.calculate({ kycScore: 20, creditScore: 9, tenureScore: 0 }).tier).toBe(
        RiskTier.CRITICAL,
      )
    })

    it('rejects out-of-range, non-integer, or conflicting penalty component inputs', () => {
      expect(() =>
        TrustScore.calculate({ kycScore: -1, creditScore: 10, tenureScore: 10 }),
      ).toThrowError(RangeError)
      expect(() =>
        TrustScore.calculate({ kycScore: 41, creditScore: 10, tenureScore: 10 }),
      ).toThrowError(RangeError)
      expect(() =>
        TrustScore.calculate({ kycScore: 20.5, creditScore: 10, tenureScore: 10 }),
      ).toThrowError(RangeError)
      expect(() =>
        TrustScore.calculate({ kycScore: 20, creditScore: -1, tenureScore: 10 }),
      ).toThrowError(RangeError)
      expect(() =>
        TrustScore.calculate({ kycScore: 20, creditScore: 36, tenureScore: 10 }),
      ).toThrowError(RangeError)
      expect(() =>
        TrustScore.calculate({ kycScore: 20, creditScore: 10, tenureScore: -1 }),
      ).toThrowError(RangeError)
      expect(() =>
        TrustScore.calculate({ kycScore: 20, creditScore: 10, tenureScore: 26 }),
      ).toThrowError(RangeError)
      expect(() =>
        TrustScore.calculate({ kycScore: 20, creditScore: 10, tenureScore: 10, penaltyFlags: -1 }),
      ).toThrowError(RangeError)
      expect(() =>
        TrustScore.calculate({
          kycScore: 20,
          creditScore: 10,
          tenureScore: 10,
          defaultOrChargebackCount: -1,
        }),
      ).toThrowError(RangeError)
      expect(() =>
        TrustScore.calculate({
          kycScore: 20,
          creditScore: 10,
          tenureScore: 10,
          suspiciousLockoutCount: 1.5,
        }),
      ).toThrowError(RangeError)
      expect(() =>
        TrustScore.calculate({
          kycScore: 20,
          creditScore: 10,
          tenureScore: 10,
          penaltyFlags: 10,
          defaultOrChargebackCount: 1,
        }),
      ).toThrowError(RangeError)
    })
  })

  describe('persisted trust score reconstitution (M3)', () => {
    it('hydrates stored score, tier, and probabilityOfDefault verbatim without recalculating', () => {
      // Components (38 + 30 + 20 - 0 = 88) would calculate to LOW / 0.0200, but stored
      // regulatory snapshot columns must be preserved verbatim on read.
      const hydrated = TrustScore.reconstitute({
        kycScore: 38,
        creditScore: 30,
        tenureScore: 20,
        penaltyFlags: 0,
        score: 70,
        tier: RiskTier.MEDIUM,
        probabilityOfDefault: '0.1500',
      })

      expect(hydrated.kycScore).toBe(38)
      expect(hydrated.creditScore).toBe(30)
      expect(hydrated.tenureScore).toBe(20)
      expect(hydrated.penaltyFlags).toBe(0)
      expect(hydrated.score).toBe(70)
      expect(hydrated.tier).toBe(RiskTier.MEDIUM)
      expect(hydrated.probabilityOfDefault).toBe('0.1500')
      expect(hydrated.currentOverdraftLimit.toDb()).toBe('200.0000')
    })

    it('rejects out-of-range fields, invalid tier, or malformed PD with RangeError', () => {
      expect(() =>
        TrustScore.reconstitute({
          kycScore: 38,
          creditScore: 30,
          tenureScore: 20,
          penaltyFlags: 0,
          score: 101,
          tier: RiskTier.LOW,
          probabilityOfDefault: '0.0200',
        }),
      ).toThrowError(RangeError)

      expect(() =>
        TrustScore.reconstitute({
          kycScore: 38,
          creditScore: 30,
          tenureScore: 20,
          penaltyFlags: 0,
          score: 70,
          tier: 'INVALID' as RiskTierValue,
          probabilityOfDefault: '0.1000',
        }),
      ).toThrowError('tier must be a valid RiskTier.')

      for (const badPd of ['', '-0.0200', '1.5000', '0.02005', 'NaN']) {
        expect(() =>
          TrustScore.reconstitute({
            kycScore: 38,
            creditScore: 30,
            tenureScore: 20,
            penaltyFlags: 0,
            score: 88,
            tier: RiskTier.LOW,
            probabilityOfDefault: badPd,
          }),
        ).toThrowError(RangeError)
      }
    })
  })
})
