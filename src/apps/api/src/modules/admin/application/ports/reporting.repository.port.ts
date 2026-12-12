export const REPORTING_REPOSITORY_PORT_TOKEN = Symbol('REPORTING_REPOSITORY_PORT_TOKEN')

export type ReportTransactionTypeValue =
  | 'DEPOSIT'
  | 'WITHDRAWAL'
  | 'TRANSFER'
  | 'PAYMENT'
  | 'INTEREST'
export type ReportTransactionStatusValue =
  | 'PENDING_SETTLEMENT'
  | 'COMPLETED'
  | 'FAILED'
  | 'REVERSED'
export type ReportRiskTierValue = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'
export type ReportRoleValue = 'CUSTOMER' | 'BANK_STAFF' | 'ADMIN_AUDITOR'
export type ReportAuditOutcomeValue = 'SUCCESS' | 'FAILURE'

export interface FinancialSummaryViewRow {
  readonly reportDate: string
  readonly transactionType: ReportTransactionTypeValue
  readonly status: ReportTransactionStatusValue
  readonly currency: string
  readonly txCount: number
  readonly totalAmount: string
  readonly totalFeeAmount: string
  readonly amlFlaggedCount: number
}

export interface SecurityAuditQueryFilter {
  readonly from: Date
  readonly to: Date
  readonly action?: string
  readonly outcome?: ReportAuditOutcomeValue
  readonly amlOnly: boolean
  readonly cursor?: {
    readonly occurredAt: Date
    readonly auditId: string
  }
  readonly pageSize: number
}

export interface SecurityAuditViewRow {
  readonly auditId: string
  readonly eventId: string
  readonly occurredAt: Date
  readonly actorId: string | null
  readonly role: ReportRoleValue | null
  readonly accountId: string | null
  readonly action: string
  readonly resourceType: string | null
  readonly resourceId: string | null
  readonly amount: string | null
  readonly outcome: ReportAuditOutcomeValue
  readonly reasonCode: string | null
  readonly requestId: string
  readonly prevHash: string
  readonly entryHash: string
}

export interface SecurityAuditSummaryRow {
  readonly totalEvents: number
  readonly lockoutCount: number
  readonly recoveryResetCount: number
  readonly amlFlagCount: number
  readonly unauthorizedAccessCount: number
}

export interface SecurityAuditQueryResult {
  readonly summary: SecurityAuditSummaryRow
  readonly rows: readonly SecurityAuditViewRow[]
  readonly hasMore: boolean
}

export interface RiskExposureQueryFilter {
  readonly tier?: ReportRiskTierValue
  readonly negativeNrpOnly: boolean
}

export interface RiskExposureViewRow {
  readonly riskProfileId: string
  readonly userId: string
  readonly trustScore: number
  readonly riskTier: ReportRiskTierValue
  readonly kycScore: number
  readonly creditScore: number
  readonly tenureScore: number
  readonly penaltyFlags: number
  readonly probabilityOfDefault: string
  readonly lossGivenDefault: string
  readonly consecutiveNegativeCycles: number
  readonly overdraftSuspended: boolean
  readonly lastEvaluatedCycle: string | null
  readonly evaluatedAt: Date
  readonly billingCycle: string | null
  readonly totalExposureAtDefault: string
  readonly totalExpectedLoss: string
  readonly totalGrossProfit: string
  readonly totalNetRiskAdjustedProfit: string
}

/**
 * Read-only administrative reporting repository backed exclusively by `sigma_reporting`
 * views (`v_financial_summary`, `v_security_audit`, `v_risk_exposure`, ADR 0003 & ADR 0013).
 */
export interface ReportingRepositoryPort {
  queryFinancialSummary(from: Date, to: Date): Promise<readonly FinancialSummaryViewRow[]>
  querySecurityAudit(filter: SecurityAuditQueryFilter): Promise<SecurityAuditQueryResult>
  queryRiskExposure(filter: RiskExposureQueryFilter): Promise<readonly RiskExposureViewRow[]>
}
