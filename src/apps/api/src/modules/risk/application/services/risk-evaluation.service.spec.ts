import { createMock } from '@golevelup/ts-vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import { RiskEvaluationService } from '@/modules/risk/application/services/risk-evaluation.service.js'
import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { TrustScore } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { RiskProfileRepositoryPort } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import type { DeepMocked } from '@golevelup/ts-vitest'

const PROFILE_ID = 'a1111111-1111-4111-8111-111111111111'
const USER_ID = '11111111-1111-4111-8111-111111111111'
const ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const BASE_DATE = new Date('2026-12-01T00:00:00.000Z')

function makeProfile(overrides?: {
  kycScore?: number
  creditScore?: number
  tenureScore?: number
  penaltyFlags?: number
  consecutiveNegativeCycles?: number
  overdraftSuspended?: boolean
  version?: number
}): RiskProfileAggregate {
  return RiskProfileAggregate.reconstitute({
    id: PROFILE_ID,
    userId: USER_ID,
    trustScore: TrustScore.calculate({
      kycScore: overrides?.kycScore ?? 38,
      creditScore: overrides?.creditScore ?? 30,
      tenureScore: overrides?.tenureScore ?? 20,
      penaltyFlags: overrides?.penaltyFlags ?? 0,
    }),
    consecutiveNegativeCycles: overrides?.consecutiveNegativeCycles ?? 0,
    overdraftSuspended: overrides?.overdraftSuspended ?? false,
    version: overrides?.version ?? 1,
    evaluatedAt: BASE_DATE,
    updatedAt: BASE_DATE,
  })
}

describe('risk evaluation service (application layer)', () => {
  let repository: DeepMocked<RiskProfileRepositoryPort>
  let service: RiskEvaluationService

  beforeEach(() => {
    repository = createMock<RiskProfileRepositoryPort>()
    repository.save.mockResolvedValue(undefined)
    repository.recordEvaluation.mockResolvedValue(undefined)
    repository.recordElNrpSnapshot.mockResolvedValue(undefined)
    service = new RiskEvaluationService(repository)
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  describe('evaluateAccountOpening', () => {
    it('fails closed with ERR_KYC_MANUAL_REVIEW_REQUIRED when no trust profile exists', async () => {
      repository.findByUserId.mockResolvedValue(null)

      await expect(
        service.evaluateAccountOpening({
          userId: USER_ID,
          accountType: 'CURRENT',
          kycVerified: true,
        }),
      ).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED }),
      )
      expect(repository.recordEvaluation).not.toHaveBeenCalled()
    })

    it('approves eligible Current account and records immutable evaluation history', async () => {
      const profile = makeProfile()
      repository.findByUserId.mockResolvedValue(profile)
      const evaluatedAt = new Date('2026-12-10T10:00:00.000Z')

      const decision = await service.evaluateAccountOpening({
        userId: USER_ID,
        accountId: ACCOUNT_ID,
        accountType: 'CURRENT',
        kycVerified: true,
        triggerReason: 'ACCOUNT_OPENING',
        evaluatedAt,
      })

      expect(decision.eligible).toBe(true)
      expect(decision.trustScore).toBe(88)
      expect(decision.riskTier).toBe(RiskTier.LOW)
      expect(decision.overdraftLimit.toDb()).toBe('500.0000')
      expect(repository.recordEvaluation).toHaveBeenCalledWith({
        riskProfileId: PROFILE_ID,
        userId: USER_ID,
        accountId: ACCOUNT_ID,
        triggerReason: 'ACCOUNT_OPENING',
        kycScore: 38,
        creditScore: 30,
        tenureScore: 20,
        penaltyFlags: 0,
        trustScore: 88,
        riskTier: RiskTier.LOW,
        assignedOverdraftLimit: Money.fromDb('500.0000'),
        evaluatedAt,
      })
    })

    it('uses default triggerReason and current timestamp when optional opening fields are omitted', async () => {
      repository.findByUserId.mockResolvedValue(makeProfile())

      const decision = await service.evaluateAccountOpening({
        userId: USER_ID,
        accountType: 'SAVINGS',
        kycVerified: false,
        openingDeposit: Money.fromDb('100.0000'),
      })

      expect(decision.eligible).toBe(true)
      expect(decision.minBalanceFloor.toDb()).toBe('100.0000')
      expect(repository.recordEvaluation).toHaveBeenCalledWith(
        expect.objectContaining({
          triggerReason: 'ACCOUNT_OPENING',
          evaluatedAt: expect.any(Date),
        }),
      )
    })

    it('propagates DomainError without recording approval when HIGH risk requests Current account', async () => {
      repository.findByUserId.mockResolvedValue(
        makeProfile({ kycScore: 25, creditScore: 15, tenureScore: 12, penaltyFlags: 10 }),
      )

      await expect(
        service.evaluateAccountOpening({
          userId: USER_ID,
          accountType: 'CURRENT',
          kycVerified: true,
        }),
      ).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED }),
      )
      expect(repository.recordEvaluation).not.toHaveBeenCalled()
    })
  })

  describe('evaluateBillingCycle', () => {
    it('throws ERR_NOT_FOUND when no trust profile exists for user', async () => {
      repository.findByUserId.mockResolvedValue(null)

      await expect(
        service.evaluateBillingCycle({
          userId: USER_ID,
          accountId: ACCOUNT_ID,
          balance: Money.fromDb('-200.0000'),
          pendingUnsettledDebits: Money.zero(),
          grossProfit: Money.fromDb('5.0000'),
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))
    })

    it('persists updated profile with optimistic version and records EL/NRP snapshot', async () => {
      const profile = makeProfile({
        kycScore: 35,
        creditScore: 20,
        tenureScore: 10,
        consecutiveNegativeCycles: 1,
        version: 4,
      })
      repository.findByUserId.mockResolvedValue(profile)
      const evaluatedAt = new Date('2026-12-31T23:59:59.000Z')

      const result = await service.evaluateBillingCycle({
        userId: USER_ID,
        accountId: ACCOUNT_ID,
        balance: Money.fromDb('-200.0000'),
        pendingUnsettledDebits: Money.zero(),
        grossProfit: Money.fromDb('10.0000'),
        evaluatedAt,
      })

      expect(result.billingCycle).toBe('2026-12')
      expect(result.expectedLoss.toDb()).toBe('15.0000')
      expect(result.netRiskAdjustedProfit.toDb()).toBe('-5.0000')
      expect(result.consecutiveNegativeCycles).toBe(2)
      expect(result.overdraftSuspended).toBe(true)
      expect(result.newlySuspended).toBe(true)

      expect(repository.save).toHaveBeenCalledWith(profile, 4)
      expect(profile.version).toBe(5)
      expect(repository.recordElNrpSnapshot).toHaveBeenCalledWith({
        riskProfileId: PROFILE_ID,
        userId: USER_ID,
        accountId: ACCOUNT_ID,
        billingCycle: '2026-12',
        probabilityOfDefault: '0.1000',
        exposureAtDefault: Money.fromDb('200.0000'),
        lossGivenDefault: '0.7500',
        expectedLoss: Money.fromDb('15.0000'),
        grossProfit: Money.fromDb('10.0000'),
        netRiskAdjustedProfit: Money.fromDb('-5.0000'),
        overdraftSuspended: true,
        evaluatedAt,
      })
      expect(profile.getDomainEvents()).toHaveLength(0)
    })

    it('honors an explicit valid billingCycle and defaults evaluatedAt when omitted', async () => {
      repository.findByUserId.mockResolvedValue(makeProfile())

      const result = await service.evaluateBillingCycle({
        userId: USER_ID,
        accountId: ACCOUNT_ID,
        billingCycle: '2026-11',
        balance: Money.fromDb('500.0000'),
        pendingUnsettledDebits: Money.zero(),
        grossProfit: Money.fromDb('18.5000'),
      })

      expect(result.billingCycle).toBe('2026-11')
      expect(result.netRiskAdjustedProfit.toDb()).toBe('18.5000')
      expect(result.evaluatedAt).toBeInstanceOf(Date)
    })

    it('rejects malformed explicit billingCycle format', async () => {
      repository.findByUserId.mockResolvedValue(makeProfile())

      await expect(
        service.evaluateBillingCycle({
          userId: USER_ID,
          accountId: ACCOUNT_ID,
          billingCycle: '2026-13',
          balance: Money.zero(),
          pendingUnsettledDebits: Money.zero(),
          grossProfit: Money.zero(),
        }),
      ).rejects.toThrowError(DomainError)
    })
  })

  describe('getRiskProfileByUserId and checkAmlThreshold', () => {
    it('exports a dedicated Symbol token for cross-context DI', () => {
      expect(typeof RISK_EVALUATION_PORT_TOKEN).toBe('symbol')
    })

    it('returns null when no profile exists and a full snapshot when found', async () => {
      repository.findByUserId.mockResolvedValueOnce(null)
      expect(await service.getRiskProfileByUserId(USER_ID)).toBeNull()

      repository.findByUserId.mockResolvedValueOnce(makeProfile())
      const snapshot = await service.getRiskProfileByUserId(USER_ID)
      expect(snapshot).toEqual({
        riskProfileId: PROFILE_ID,
        userId: USER_ID,
        trustScore: 88,
        riskTier: RiskTier.LOW,
        kycScore: 38,
        creditScore: 30,
        tenureScore: 20,
        penaltyFlags: 0,
        probabilityOfDefault: '0.0200',
        lossGivenDefault: '0.7500',
        consecutiveNegativeCycles: 0,
        overdraftSuspended: false,
        version: 1,
        evaluatedAt: BASE_DATE,
        updatedAt: BASE_DATE,
      })
    })

    it('evaluates DR-3 AML reporting threshold at $10,000.00 without hitting persistence', () => {
      expect(service.checkAmlThreshold(Money.fromDb('9999.9900'))).toBe(false)
      expect(service.checkAmlThreshold(Money.fromDb('10000.0000'))).toBe(true)
      expect(service.checkAmlThreshold(Money.fromDb('10000.0100'))).toBe(true)
      expect(repository.findByUserId).not.toHaveBeenCalled()
    })
  })
})
