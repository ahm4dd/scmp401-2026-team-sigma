import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import type { TrustScoreComponentsInput } from '@/modules/risk/domain/value-objects/trust-score.vo.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { AccountTypeValue } from '@/shared-kernel/domain/enums/account-type.enum.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const RISK_EVALUATION_PORT_TOKEN = Symbol('RISK_EVALUATION_PORT_TOKEN')

export type RiskAccountType = AccountTypeValue

export type { TrustScoreComponentsInput }

export interface OnboardCustomerProfileCommand {
  readonly userId: string
  /** SR-2.1 Trust Score components used to compute the customer's initial profile. */
  readonly trustScoreComponents: TrustScoreComponentsInput
  /**
   * Correlation ID written to the audit trail with the outbox event (`X-Request-Id`);
   * 1..64 characters (`audit_logs.request_id`).
   */
  readonly requestId: string
  readonly actorId?: string | null
  readonly actorRole?: RoleValue | null
  readonly triggerReason?: string
  readonly evaluatedAt?: Date
}

export interface EvaluateAccountOpeningCommand {
  readonly userId: string
  readonly accountType: RiskAccountType
  readonly kycVerified: boolean
  /**
   * Correlation ID written to the audit trail with any outbox event (`X-Request-Id`);
   * 1..64 characters (`audit_logs.request_id`).
   */
  readonly requestId: string
  /**
   * Optional SR-2.1 Trust Score components evaluated during account creation.
   * When no `trust_profiles` row exists yet for `userId`, supplying these computes `T`,
   * persists the initial profile, and evaluates account eligibility in one atomic unit of work.
   * When a profile already exists and components are supplied, the score is recalculated first.
   * When omitted and no profile exists, opening fails closed with
   * `ERR_KYC_MANUAL_REVIEW_REQUIRED` (audited and routed to staff).
   */
  readonly trustScoreComponents?: TrustScoreComponentsInput
  readonly openingDeposit?: Money
  readonly accountId?: string
  readonly actorId?: string | null
  readonly actorRole?: RoleValue | null
  readonly triggerReason?: string
  readonly evaluatedAt?: Date
}

/**
 * Pure risk-tier eligibility decision returned to callers (e.g. `accounts` #35).
 * Product terms (interest rates and ongoing minimum-balance floors) belong to `accounts`
 * per Rule 01 and are intentionally omitted here.
 */
export interface AccountEligibilityDecision {
  readonly eligible: true
  readonly trustScore: number
  readonly riskTier: RiskTierValue
  readonly overdraftLimit: Money
  readonly overdraftSuspended: boolean
}

/**
 * One of the customer's accounts at the close of the billing cycle. Supplied by the caller
 * because the risk context never reads `accounts_schema` or `ledger_schema` (ADR 0003).
 */
export interface BillingCycleAccountExposure {
  readonly accountId: string
  /** Ledger balance at cycle close (negative = utilized overdraft). */
  readonly balance: Money
  /** Sum of `PENDING_SETTLEMENT` holds on the account at cycle close (>= 0). */
  readonly pendingUnsettledDebits: Money
  /** GP the account generated over the cycle: overdraft interest/fees + payment fees + spread. */
  readonly grossProfit: Money
}

/**
 * Per-customer billing-cycle evaluation (SR-2.4). The caller (the month-end accounts/admin job,
 * #35/#36) gathers every account of `userId` from its own schema and passes them here; the risk
 * context sums EAD and GP across them.
 */
export interface EvaluateBillingCycleCommand {
  readonly userId: string
  /**
   * UTC calendar month being closed, `YYYY-MM` (frozen policy #7). Required: never derived from
   * the wall clock. Re-sending a cycle that is not after the last evaluated one is a no-op.
   */
  readonly billingCycle: string
  /** All of the customer's accounts, at least one, with distinct IDs. */
  readonly accounts: readonly BillingCycleAccountExposure[]
  /**
   * Correlation ID written to the audit trail with any outbox event (`X-Request-Id` of the
   * triggering request, or the job run ID); 1..64 characters (`audit_logs.request_id`).
   */
  readonly requestId: string
  readonly evaluatedAt?: Date
}

export interface BillingCycleAccountResult {
  readonly accountId: string
  readonly exposureAtDefault: Money
  readonly expectedLoss: Money
  readonly grossProfit: Money
  readonly netRiskAdjustedProfit: Money
}

export interface BillingCycleRiskResult {
  readonly riskProfileId: string
  readonly userId: string
  readonly billingCycle: string
  readonly trustScore: number
  readonly riskTier: RiskTierValue
  readonly probabilityOfDefault: string
  /** Per-customer totals (SR-2.4). */
  readonly exposureAtDefault: Money
  readonly lossGivenDefault: string
  readonly expectedLoss: Money
  readonly grossProfit: Money
  readonly netRiskAdjustedProfit: Money
  /** Per-account breakdown, as persisted in `el_nrp_snapshots`. */
  readonly accounts: readonly BillingCycleAccountResult[]
  readonly consecutiveNegativeCycles: number
  readonly overdraftSuspended: boolean
  /** True only on the evaluation that activated the suspension (never on a replay). */
  readonly newlySuspended: boolean
  /**
   * True when the cycle had already been evaluated: nothing was written and the entire result
   * (including trustScore, riskTier, PD, LGD, EL/NRP, consecutiveNegativeCycles, and
   * overdraftSuspended) is rebuilt strictly from the point-in-time snapshot rows stored for that
   * cycle.
   */
  readonly replayed: boolean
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
  /**
   * Effective Current Account L_max for this customer: the tier limit, or $0.00 while the
   * overdraft is suspended (SR-2.1, SR-2.4). `accounts` (#35) SHOULD enforce
   * min(account.overdraft_limit, currentOverdraftLimit) on debits until it has applied the
   * `risk.overdraft_suspended` outbox event to its own rows.
   */
  readonly currentOverdraftLimit: Money
  readonly version: number
  readonly evaluatedAt: Date
  readonly updatedAt: Date
  readonly lastEvaluatedCycle: string | null
}

/**
 * Cross-context port exported by RiskModule for accounts/ (#35) and admin/ (#36) (Rule 01).
 */
export interface RiskEvaluationPort {
  onboardCustomerProfile(command: OnboardCustomerProfileCommand): Promise<RiskProfileSnapshot>
  evaluateAccountOpening(
    command: EvaluateAccountOpeningCommand,
    tx?: TransactionContext,
  ): Promise<AccountEligibilityDecision>
  evaluateBillingCycle(command: EvaluateBillingCycleCommand): Promise<BillingCycleRiskResult>
  getRiskProfileByUserId(userId: string): Promise<RiskProfileSnapshot | null>
}
