import { describe, expect, it } from 'vitest'

import { RiskMetrics } from '@/modules/risk/domain/value-objects/risk-metrics.vo.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

describe('risk metrics value object (SR-2.4, DR-1, ADR 0006)', () => {
  it('computes EAD = 0 + pendingUnsettledDebits when balance is positive or zero', () => {
    const positiveBalance = RiskMetrics.calculate({
      riskTier: RiskTier.LOW,
      balance: Money.fromDb('1250.0000'),
      pendingUnsettledDebits: Money.fromDb('100.0000'),
      grossProfit: Money.fromDb('25.0000'),
    })

    expect(positiveBalance.ead.toDb()).toBe('100.0000')
    expect(positiveBalance.pd).toBe('0.0200')
    expect(positiveBalance.lgd).toBe('0.7500')
    // EL = 0.02 * 100 * 0.75 = 1.5000
    expect(positiveBalance.expectedLoss.toDb()).toBe('1.5000')
    expect(positiveBalance.grossProfit.toDb()).toBe('25.0000')
    expect(positiveBalance.netRiskAdjustedProfit.toDb()).toBe('23.5000')
    expect(positiveBalance.isNegativeNrp()).toBe(false)

    const zeroBalance = RiskMetrics.calculate({
      riskTier: RiskTier.LOW,
      balance: Money.zero(),
      pendingUnsettledDebits: Money.zero(),
      grossProfit: Money.zero(),
    })
    expect(zeroBalance.ead.toDb()).toBe('0.0000')
    expect(zeroBalance.expectedLoss.toDb()).toBe('0.0000')
    expect(zeroBalance.netRiskAdjustedProfit.toDb()).toBe('0.0000')
    expect(zeroBalance.isNegativeNrp()).toBe(false)
  })

  it('computes EAD = |balance| + pendingUnsettledDebits when balance is negative (overdraft)', () => {
    const metrics = RiskMetrics.calculate({
      riskTier: RiskTier.MEDIUM,
      balance: Money.fromDb('-200.0000'),
      pendingUnsettledDebits: Money.fromDb('50.0000'),
      grossProfit: Money.fromDb('10.0000'),
    })

    // EAD = 200 + 50 = 250.0000
    // EL = 0.10 * 250 * 0.75 = 18.7500
    // NRP = 10.0000 - 18.7500 = -8.7500
    expect(metrics.ead.toDb()).toBe('250.0000')
    expect(metrics.pd).toBe('0.1000')
    expect(metrics.lgd).toBe('0.7500')
    expect(metrics.expectedLoss.toDb()).toBe('18.7500')
    expect(metrics.netRiskAdjustedProfit.toDb()).toBe('-8.7500')
    expect(metrics.isNegativeNrp()).toBe(true)
  })

  it('computes EL = PD * EAD * LGD accurately across all four risk tiers', () => {
    const eadBalance = Money.fromDb('-400.0000')
    const zeroPending = Money.zero()
    const gp = Money.fromDb('50.0000')

    const low = RiskMetrics.calculate({
      riskTier: RiskTier.LOW,
      balance: eadBalance,
      pendingUnsettledDebits: zeroPending,
      grossProfit: gp,
    })
    // 0.02 * 400 * 0.75 = 6.0000
    expect(low.expectedLoss.toDb()).toBe('6.0000')
    expect(low.netRiskAdjustedProfit.toDb()).toBe('44.0000')

    const medium = RiskMetrics.calculate({
      riskTier: RiskTier.MEDIUM,
      balance: eadBalance,
      pendingUnsettledDebits: zeroPending,
      grossProfit: gp,
    })
    // 0.10 * 400 * 0.75 = 30.0000
    expect(medium.expectedLoss.toDb()).toBe('30.0000')
    expect(medium.netRiskAdjustedProfit.toDb()).toBe('20.0000')

    const high = RiskMetrics.calculate({
      riskTier: RiskTier.HIGH,
      balance: eadBalance,
      pendingUnsettledDebits: zeroPending,
      grossProfit: gp,
    })
    // 0.25 * 400 * 0.75 = 75.0000
    expect(high.expectedLoss.toDb()).toBe('75.0000')
    expect(high.netRiskAdjustedProfit.toDb()).toBe('-25.0000')
    expect(high.isNegativeNrp()).toBe(true)

    const critical = RiskMetrics.calculate({
      riskTier: RiskTier.CRITICAL,
      balance: eadBalance,
      pendingUnsettledDebits: zeroPending,
      grossProfit: gp,
    })
    // 0.50 * 400 * 0.75 = 150.0000
    expect(critical.expectedLoss.toDb()).toBe('150.0000')
    expect(critical.netRiskAdjustedProfit.toDb()).toBe('-100.0000')
    expect(critical.isNegativeNrp()).toBe(true)
  })

  it('applies banker rounding (ROUND_HALF_EVEN) once at 4 decimal places', () => {
    // LOW tier: PD = 0.0200, LGD = 0.7500 -> PD * LGD = 0.015
    // EAD = 0.0100 -> EL = 0.00015 -> rounds to even 0.0002
    const halfToEvenUp = RiskMetrics.calculate({
      riskTier: RiskTier.LOW,
      balance: Money.fromDb('-0.0100'),
      pendingUnsettledDebits: Money.zero(),
      grossProfit: Money.fromDb('0.0002'),
    })
    expect(halfToEvenUp.expectedLoss.toDb()).toBe('0.0002')
    expect(halfToEvenUp.netRiskAdjustedProfit.toDb()).toBe('0.0000')
    expect(halfToEvenUp.isNegativeNrp()).toBe(false)

    // EAD = 0.0300 -> EL = 0.00045 -> rounds to even 0.0004
    const halfToEvenDown = RiskMetrics.calculate({
      riskTier: RiskTier.LOW,
      balance: Money.fromDb('-0.0300'),
      pendingUnsettledDebits: Money.zero(),
      grossProfit: Money.fromDb('0.0004'),
    })
    expect(halfToEvenDown.expectedLoss.toDb()).toBe('0.0004')
    expect(halfToEvenDown.netRiskAdjustedProfit.toDb()).toBe('0.0000')
  })

  it('rejects negative pendingUnsettledDebits', () => {
    expect(() =>
      RiskMetrics.calculate({
        riskTier: RiskTier.LOW,
        balance: Money.zero(),
        pendingUnsettledDebits: Money.fromDb('-0.0100'),
        grossProfit: Money.zero(),
      }),
    ).toThrowError(RangeError)
  })

  describe('per-customer aggregation (SR-2.4: EL/NRP per customer, not per account)', () => {
    it('sums EAD and GP across accounts without netting positive balances against overdrafts', () => {
      // MEDIUM PD 0.10: current -300 (EAD 300, GP 4), savings +1000 (EAD 0, GP 2), pending 20
      const current = RiskMetrics.calculate({
        riskTier: RiskTier.MEDIUM,
        balance: Money.fromDb('-300.0000'),
        pendingUnsettledDebits: Money.zero(),
        grossProfit: Money.fromDb('4.0000'),
      })
      const savings = RiskMetrics.calculate({
        riskTier: RiskTier.MEDIUM,
        balance: Money.fromDb('1000.0000'),
        pendingUnsettledDebits: Money.zero(),
        grossProfit: Money.fromDb('2.0000'),
      })
      const pending = RiskMetrics.calculate({
        riskTier: RiskTier.MEDIUM,
        balance: Money.fromDb('50.0000'),
        pendingUnsettledDebits: Money.fromDb('20.0000'),
        grossProfit: Money.zero(),
      })

      const customer = RiskMetrics.forCustomer(RiskTier.MEDIUM, [current, savings, pending])

      // EAD = 300 + 0 + 20 = 320; EL = 0.10 * 320 * 0.75 = 24; GP = 6; NRP = -18
      expect(customer.ead.toDb()).toBe('320.0000')
      expect(customer.pd).toBe('0.1000')
      expect(customer.lgd).toBe('0.7500')
      expect(customer.expectedLoss.toDb()).toBe('24.0000')
      expect(customer.grossProfit.toDb()).toBe('6.0000')
      expect(customer.netRiskAdjustedProfit.toDb()).toBe('-18.0000')
      expect(customer.isNegativeNrp()).toBe(true)
    })

    it('rounds customer EL once on the summed EAD (banker rounding, ADR 0006)', () => {
      // LOW PD 0.02: two accounts with EAD 0.0100 each. Per-account EL 0.00015 -> 0.0002 each
      // (sum 0.0004), but customer EL = 0.02 * 0.0200 * 0.75 = 0.0003 exactly.
      const part = RiskMetrics.calculate({
        riskTier: RiskTier.LOW,
        balance: Money.fromDb('-0.0100'),
        pendingUnsettledDebits: Money.zero(),
        grossProfit: Money.zero(),
      })
      expect(part.expectedLoss.toDb()).toBe('0.0002')

      const customer = RiskMetrics.forCustomer(RiskTier.LOW, [part, part])
      expect(customer.expectedLoss.toDb()).toBe('0.0003')
      expect(customer.netRiskAdjustedProfit.toDb()).toBe('-0.0003')
    })

    it('rebuilds identical customer metrics from stored per-account exposures', () => {
      const original = RiskMetrics.forCustomer(RiskTier.HIGH, [
        RiskMetrics.calculate({
          riskTier: RiskTier.HIGH,
          balance: Money.fromDb('-80.0000'),
          pendingUnsettledDebits: Money.fromDb('20.0000'),
          grossProfit: Money.fromDb('3.0000'),
        }),
      ])

      const rebuilt = RiskMetrics.fromExposure({
        probabilityOfDefault: '0.2500',
        exposureAtDefault: Money.fromDb('100.0000'),
        grossProfit: Money.fromDb('3.0000'),
      })

      expect(rebuilt.ead.toDb()).toBe(original.ead.toDb())
      expect(rebuilt.expectedLoss.toDb()).toBe('18.7500')
      expect(rebuilt.expectedLoss.toDb()).toBe(original.expectedLoss.toDb())
      expect(rebuilt.netRiskAdjustedProfit.toDb()).toBe('-15.7500')
      expect(rebuilt.lgd).toBe('0.7500')
    })

    it('preserves a historical lossGivenDefault on fromExposure and defaults to 0.7500 when omitted', () => {
      const historical = RiskMetrics.fromExposure({
        probabilityOfDefault: '0.2500',
        lossGivenDefault: '0.8000',
        exposureAtDefault: Money.fromDb('100.0000'),
        grossProfit: Money.fromDb('30.0000'),
      })

      // EL = 0.25 * 100 * 0.80 = 20.0000; NRP = 30.0000 - 20.0000 = 10.0000
      expect(historical.lgd).toBe('0.8000')
      expect(historical.expectedLoss.toDb()).toBe('20.0000')
      expect(historical.netRiskAdjustedProfit.toDb()).toBe('10.0000')
    })

    it('rejects malformed probabilityOfDefault or lossGivenDefault with RangeError without echoing raw values', () => {
      expect(() =>
        RiskMetrics.fromExposure({
          probabilityOfDefault: 'bad-pd-secret',
          exposureAtDefault: Money.fromDb('100.0000'),
          grossProfit: Money.zero(),
        }),
      ).toThrowError(
        'probabilityOfDefault must be a decimal string between 0 and 1 with up to 4 decimal places.',
      )

      expect(() =>
        RiskMetrics.fromExposure({
          probabilityOfDefault: '0.1000',
          lossGivenDefault: '1.2500',
          exposureAtDefault: Money.fromDb('100.0000'),
          grossProfit: Money.zero(),
        }),
      ).toThrowError(
        'lossGivenDefault must be a decimal string between 0 and 1 with up to 4 decimal places.',
      )
    })

    it('rejects a negative stored exposure', () => {
      expect(() =>
        RiskMetrics.fromExposure({
          probabilityOfDefault: '0.0200',
          exposureAtDefault: Money.fromDb('-1.0000'),
          grossProfit: Money.zero(),
        }),
      ).toThrowError(RangeError)
    })
  })
})
