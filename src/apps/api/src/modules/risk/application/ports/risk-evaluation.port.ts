import type { RiskAccountType } from '@/modules/risk/domain/aggregates/risk-profile.aggregate.js'
import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const RISK_EVALUATION_PORT_TOKEN = Symbol('RISK_EVALUATION_PORT_TOKEN')

export interface EvaluateAccountOpeningCommand {
  readonly userId: string
  readonly accountType: RiskAccountType
  readonly kycVerified: boolean
  readonly openingDeposit?: Money
  readonly accountId?: string
  readonly triggerReason?: string
  readonly evaluatedAt?: Date
}

export interface AccountEligibilityDecision {
  readonly eligible: true
  readonly trustScore: number
  readonly riskTier: RiskTierValue
  readonly overdraftLimit: Money
  readonly minBalanceFloor: Money
  readonly interestRate: string
  readonly overdraftSuspended: boolean
}

export interface EvaluateBillingCycleCommand {
  readonly userId: string
  readonly accountId: string
  readonly billingCycle?: string
  readonly balance: Money
  readonly pendingUnsettledDebits: Money
  readonly grossProfit: Money
  readonly evaluatedAt?: Date
}

export interface BillingCycleRiskResult {
  readonly riskProfileId: string
  readonly userId: string
  readonly accountId: string
  readonly billingCycle: string
  readonly trustScore: number
  readonly riskTier: RiskTierValue
  readonly probabilityOfDefault: string
  readonly exposureAtDefault: Money
  readonly lossGivenDefault: string
  readonly expectedLoss: Money
  readonly grossProfit: Money
  readonly netRiskAdjustedProfit: Money
  readonly consecutiveNegativeCycles: number
  readonly overdraftSuspended: boolean
  readonly newlySuspended: boolean
  readonly evaluatedAt: Date
}

export interface RiskProfileSnapshot {
  readonly riskProfileId: string
  readonly userId: string
  readonly trustScore: number
  readonly riskTier: RiskTierValue
  readonly kycScore: number
  readonly creditScore: number
  readonly tenureScore: number
  readonly penaltyFlags: number
  readonly probabilityOfDefault: string
  readonly lossGivenDefault: string
  readonly consecutiveNegativeCycles: number
  readonly overdraftSuspended: boolean
  readonly version: number
  readonly evaluatedAt: Date
  readonly updatedAt: Date
}

/**
 * Cross-context port exported by RiskModule for accounts/ (#35) and admin/ (#36) (Rule 01).
 */
export interface RiskEvaluationPort {
  evaluateAccountOpening(
    command: EvaluateAccountOpeningCommand,
  ): Promise<AccountEligibilityDecision>
  evaluateBillingCycle(command: EvaluateBillingCycleCommand): Promise<BillingCycleRiskResult>
  getRiskProfileByUserId(userId: string): Promise<RiskProfileSnapshot | null>
  checkAmlThreshold(amount: Money): boolean
}
