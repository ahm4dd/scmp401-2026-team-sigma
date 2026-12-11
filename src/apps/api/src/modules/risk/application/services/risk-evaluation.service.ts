import { Inject, Injectable } from '@nestjs/common'

import { RISK_PROFILE_REPOSITORY_TOKEN } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import { RiskProfileAggregate } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type {
  AccountEligibilityDecision,
  BillingCycleRiskResult,
  EvaluateAccountOpeningCommand,
  EvaluateBillingCycleCommand,
  RiskEvaluationPort,
  RiskProfileSnapshot,
} from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { RiskProfileRepositoryPort } from '@/modules/risk/application/ports/risk-profile.repository.port.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

const BILLING_CYCLE_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/u
const DEFAULT_OPENING_TRIGGER_REASON = 'ACCOUNT_OPENING'

function resolveUtcBillingCycle(evaluatedAt: Date, explicitCycle?: string): string {
  if (explicitCycle !== undefined) {
    if (!BILLING_CYCLE_REGEX.test(explicitCycle)) {
      throw new DomainError(
        ErrorCode.ERR_VALIDATION_FAILED,
        'Billing cycle must be a valid UTC calendar month in YYYY-MM format.',
      )
    }
    return explicitCycle
  }

  const year = evaluatedAt.getUTCFullYear()
  const month = String(evaluatedAt.getUTCMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

@Injectable()
export class RiskEvaluationService implements RiskEvaluationPort {
  constructor(
    @Inject(RISK_PROFILE_REPOSITORY_TOKEN)
    private readonly repository: RiskProfileRepositoryPort,
  ) {}

  async evaluateAccountOpening(
    command: EvaluateAccountOpeningCommand,
  ): Promise<AccountEligibilityDecision> {
    const profile = await this.repository.findByUserId(command.userId)
    if (!profile) {
      // Fail closed when no verified risk profile exists (SR-2.1, DR-3).
      throw new DomainError(ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED)
    }

    const decision = profile.evaluateAccountEligibility({
      accountType: command.accountType,
      kycVerified: command.kycVerified,
      openingDeposit: command.openingDeposit,
    })

    const evaluatedAt = command.evaluatedAt ?? new Date()
    await this.repository.recordEvaluation({
      riskProfileId: profile.id,
      userId: profile.userId,
      accountId: command.accountId,
      triggerReason: command.triggerReason ?? DEFAULT_OPENING_TRIGGER_REASON,
      kycScore: profile.trustScore.kycScore,
      creditScore: profile.trustScore.creditScore,
      tenureScore: profile.trustScore.tenureScore,
      penaltyFlags: profile.trustScore.penaltyFlags,
      trustScore: decision.trustScore,
      riskTier: decision.riskTier,
      assignedOverdraftLimit: decision.overdraftLimit,
      evaluatedAt,
    })

    return decision
  }

  async evaluateBillingCycle(
    command: EvaluateBillingCycleCommand,
  ): Promise<BillingCycleRiskResult> {
    const evaluatedAt = command.evaluatedAt ?? new Date()
    const billingCycle = resolveUtcBillingCycle(evaluatedAt, command.billingCycle)

    const profile = await this.repository.findByUserId(command.userId)
    if (!profile) {
      throw new DomainError(ErrorCode.ERR_NOT_FOUND)
    }

    const expectedVersion = profile.version
    const outcome = profile.evaluateBillingCycle({
      accountId: command.accountId,
      billingCycle,
      balance: command.balance,
      pendingUnsettledDebits: command.pendingUnsettledDebits,
      grossProfit: command.grossProfit,
      evaluatedAt,
    })

    await this.repository.save(profile, expectedVersion)
    await this.repository.recordElNrpSnapshot({
      riskProfileId: profile.id,
      userId: profile.userId,
      accountId: command.accountId,
      billingCycle,
      probabilityOfDefault: outcome.metrics.pd,
      exposureAtDefault: outcome.metrics.ead,
      lossGivenDefault: outcome.metrics.lgd,
      expectedLoss: outcome.metrics.expectedLoss,
      grossProfit: outcome.metrics.grossProfit,
      netRiskAdjustedProfit: outcome.metrics.netRiskAdjustedProfit,
      overdraftSuspended: outcome.overdraftSuspended,
      evaluatedAt,
    })

    profile.clearDomainEvents()

    return {
      riskProfileId: profile.id,
      userId: profile.userId,
      accountId: command.accountId,
      billingCycle,
      trustScore: profile.trustScore.score,
      riskTier: profile.riskTier,
      probabilityOfDefault: outcome.metrics.pd,
      exposureAtDefault: outcome.metrics.ead,
      lossGivenDefault: outcome.metrics.lgd,
      expectedLoss: outcome.metrics.expectedLoss,
      grossProfit: outcome.metrics.grossProfit,
      netRiskAdjustedProfit: outcome.metrics.netRiskAdjustedProfit,
      consecutiveNegativeCycles: outcome.consecutiveNegativeCycles,
      overdraftSuspended: outcome.overdraftSuspended,
      newlySuspended: outcome.newlySuspended,
      evaluatedAt,
    }
  }

  async getRiskProfileByUserId(userId: string): Promise<RiskProfileSnapshot | null> {
    const profile = await this.repository.findByUserId(userId)
    if (!profile) {
      return null
    }

    return {
      riskProfileId: profile.id,
      userId: profile.userId,
      trustScore: profile.trustScore.score,
      riskTier: profile.riskTier,
      kycScore: profile.trustScore.kycScore,
      creditScore: profile.trustScore.creditScore,
      tenureScore: profile.trustScore.tenureScore,
      penaltyFlags: profile.trustScore.penaltyFlags,
      probabilityOfDefault: profile.probabilityOfDefault,
      lossGivenDefault: profile.lossGivenDefault,
      consecutiveNegativeCycles: profile.consecutiveNegativeCycles,
      overdraftSuspended: profile.overdraftSuspended,
      version: profile.version,
      evaluatedAt: profile.evaluatedAt,
      updatedAt: profile.updatedAt,
    }
  }

  checkAmlThreshold(amount: Money): boolean {
    return RiskProfileAggregate.evaluateAmlThreshold(amount).amlFlagged
  }
}
