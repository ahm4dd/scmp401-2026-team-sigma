import { Inject, Injectable } from '@nestjs/common'

import { REPORTING_DB_POOL_TOKEN } from '@/app/database/database.tokens.js'
import { toPersistenceError } from '@/app/database/drizzle-transaction.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type {
  FinancialSummaryViewRow,
  ReportAuditOutcomeValue,
  ReportRiskTierValue,
  ReportRoleValue,
  ReportTransactionStatusValue,
  ReportTransactionTypeValue,
  ReportingRepositoryPort,
  RiskExposureQueryFilter,
  RiskExposureViewRow,
  SecurityAuditQueryFilter,
  SecurityAuditQueryResult,
  SecurityAuditSummaryRow,
  SecurityAuditViewRow,
} from '@/modules/admin/application/ports/reporting.repository.port.js'
import type { Pool } from 'pg'

interface RawFinancialRow {
  readonly reportDate: string
  readonly transactionType: ReportTransactionTypeValue
  readonly status: ReportTransactionStatusValue
  readonly currency: string
  readonly txCount: string
  readonly totalAmount: string
  readonly totalFeeAmount: string
  readonly amlFlaggedCount: string
}

interface RawSecuritySummaryRow {
  readonly totalEvents: number
  readonly lockoutCount: number
  readonly recoveryResetCount: number
  readonly amlFlagCount: number
  readonly unauthorizedAccessCount: number
}

interface RawSecurityAuditRow {
  readonly auditId: string
  readonly eventId: string
  readonly occurredAt: Date | string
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

interface RawRiskExposureRow {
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
  readonly evaluatedAt: Date | string
  readonly billingCycle: string | null
  readonly totalExposureAtDefault: string
  readonly totalExpectedLoss: string
  readonly totalGrossProfit: string
  readonly totalNetRiskAdjustedProfit: string
}

/**
 * PostgreSQL reporting repository executing strictly parameterized `SELECT` queries against the
 * dedicated read-only `sigma_reporting` connection pool (ADR 0003, ADR 0013).
 */
@Injectable()
export class PgReportingRepository implements ReportingRepositoryPort {
  constructor(
    @Inject(REPORTING_DB_POOL_TOKEN)
    private readonly reportingPool: Pool | null,
  ) {}

  #requirePool(): Pool {
    if (!this.reportingPool) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    return this.reportingPool
  }

  async queryFinancialSummary(from: Date, to: Date): Promise<readonly FinancialSummaryViewRow[]> {
    const pool = this.#requirePool()
    try {
      const { rows } = await pool.query<RawFinancialRow>(
        `
        SELECT
          report_date::text AS "reportDate",
          transaction_type AS "transactionType",
          status,
          currency,
          tx_count::text AS "txCount",
          total_amount::text AS "totalAmount",
          total_fee_amount::text AS "totalFeeAmount",
          aml_flagged_count::text AS "amlFlaggedCount"
        FROM ledger_schema.v_financial_summary
        WHERE report_date >= ($1::timestamptz AT TIME ZONE 'UTC')::date
          AND report_date <= ($2::timestamptz AT TIME ZONE 'UTC')::date
        ORDER BY report_date ASC, transaction_type ASC, status ASC
      `,
        [from.toISOString(), to.toISOString()],
      )

      return rows.map((row) => ({
        reportDate: row.reportDate,
        transactionType: row.transactionType,
        status: row.status,
        currency: row.currency,
        txCount: Math.trunc(Number(row.txCount)),
        totalAmount: row.totalAmount,
        totalFeeAmount: row.totalFeeAmount,
        amlFlaggedCount: Math.trunc(Number(row.amlFlaggedCount)),
      }))
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async querySecurityAudit(filter: SecurityAuditQueryFilter): Promise<SecurityAuditQueryResult> {
    const pool = this.#requirePool()
    const baseClauses: string[] = [
      'occurred_at >= $1::timestamptz',
      'occurred_at <= $2::timestamptz',
    ]
    const baseParams: unknown[] = [filter.from.toISOString(), filter.to.toISOString()]

    if (filter.action !== undefined) {
      baseParams.push(filter.action)
      baseClauses.push(`action = $${baseParams.length}`)
    }
    if (filter.outcome !== undefined) {
      baseParams.push(filter.outcome)
      baseClauses.push(`outcome = $${baseParams.length}`)
    }
    if (filter.amlOnly) {
      baseClauses.push('is_aml_flag = true')
    }

    const baseWhere = baseClauses.join(' AND ')

    try {
      const summaryResult = await pool.query<RawSecuritySummaryRow>(
        `
        SELECT
          COUNT(*)::int AS "totalEvents",
          COALESCE(SUM(CASE WHEN is_lockout OR action = 'auth.account_locked' THEN 1 ELSE 0 END), 0)::int AS "lockoutCount",
          COALESCE(
            SUM(
              CASE
                WHEN is_recovery_reset
                  OR action IN ('auth.password_reset_completed', 'auth.mfa_recovery_completed')
                THEN 1
                ELSE 0
              END
            ),
            0
          )::int AS "recoveryResetCount",
          COALESCE(SUM(CASE WHEN is_aml_flag THEN 1 ELSE 0 END), 0)::int AS "amlFlagCount",
          COALESCE(SUM(CASE WHEN is_unauthorized_access THEN 1 ELSE 0 END), 0)::int AS "unauthorizedAccessCount"
        FROM audit_schema.v_security_audit
        WHERE ${baseWhere}
      `,
        baseParams,
      )

      const summary: SecurityAuditSummaryRow = summaryResult.rows[0] ?? {
        totalEvents: 0,
        lockoutCount: 0,
        recoveryResetCount: 0,
        amlFlagCount: 0,
        unauthorizedAccessCount: 0,
      }

      const pageClauses = [...baseClauses]
      const pageParams = [...baseParams]

      if (filter.cursor !== undefined) {
        pageParams.push(filter.cursor.occurredAt.toISOString())
        const occurredAtIdx = pageParams.length
        pageParams.push(filter.cursor.auditId)
        const auditIdIdx = pageParams.length
        pageClauses.push(
          `(occurred_at < $${occurredAtIdx}::timestamptz OR (occurred_at = $${occurredAtIdx}::timestamptz AND audit_id < $${auditIdIdx}::uuid))`,
        )
      }

      pageParams.push(filter.pageSize + 1)
      const limitIdx = pageParams.length

      const pageResult = await pool.query<RawSecurityAuditRow>(
        `
        SELECT
          audit_id AS "auditId",
          event_id AS "eventId",
          occurred_at AS "occurredAt",
          actor_id AS "actorId",
          role,
          account_id AS "accountId",
          action,
          resource_type AS "resourceType",
          resource_id AS "resourceId",
          amount::text AS "amount",
          outcome,
          reason_code AS "reasonCode",
          request_id AS "requestId",
          prev_hash AS "prevHash",
          entry_hash AS "entryHash"
        FROM audit_schema.v_security_audit
        WHERE ${pageClauses.join(' AND ')}
        ORDER BY occurred_at DESC, audit_id DESC
        LIMIT $${limitIdx}
      `,
        pageParams,
      )

      const hasMore = pageResult.rows.length > filter.pageSize
      const slice = hasMore ? pageResult.rows.slice(0, filter.pageSize) : pageResult.rows

      const rows: SecurityAuditViewRow[] = slice.map((row) => ({
        auditId: row.auditId,
        eventId: row.eventId,
        occurredAt: row.occurredAt instanceof Date ? row.occurredAt : new Date(row.occurredAt),
        actorId: row.actorId,
        role: row.role,
        accountId: row.accountId,
        action: row.action,
        resourceType: row.resourceType,
        resourceId: row.resourceId,
        amount: row.amount,
        outcome: row.outcome,
        reasonCode: row.reasonCode,
        requestId: row.requestId,
        prevHash: row.prevHash,
        entryHash: row.entryHash,
      }))

      return { summary, rows, hasMore }
    } catch (error) {
      throw toPersistenceError(error)
    }
  }

  async queryRiskExposure(
    filter: RiskExposureQueryFilter,
  ): Promise<readonly RiskExposureViewRow[]> {
    const pool = this.#requirePool()
    const clauses: string[] = []
    const params: unknown[] = []

    if (filter.tier !== undefined) {
      params.push(filter.tier)
      clauses.push(`risk_tier = $${params.length}`)
    }
    if (filter.negativeNrpOnly) {
      clauses.push('total_net_risk_adjusted_profit < 0')
    }

    const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    try {
      const { rows } = await pool.query<RawRiskExposureRow>(
        `
        SELECT
          risk_profile_id AS "riskProfileId",
          user_id AS "userId",
          trust_score AS "trustScore",
          risk_tier AS "riskTier",
          kyc_score AS "kycScore",
          credit_score AS "creditScore",
          tenure_score AS "tenureScore",
          penalty_flags AS "penaltyFlags",
          probability_of_default::text AS "probabilityOfDefault",
          loss_given_default::text AS "lossGivenDefault",
          consecutive_negative_cycles AS "consecutiveNegativeCycles",
          overdraft_suspended AS "overdraftSuspended",
          last_evaluated_cycle AS "lastEvaluatedCycle",
          evaluated_at AS "evaluatedAt",
          billing_cycle AS "billingCycle",
          total_exposure_at_default::text AS "totalExposureAtDefault",
          total_expected_loss::text AS "totalExpectedLoss",
          total_gross_profit::text AS "totalGrossProfit",
          total_net_risk_adjusted_profit::text AS "totalNetRiskAdjustedProfit"
        FROM risk_schema.v_risk_exposure
        ${whereClause}
        ORDER BY
          CASE risk_tier
            WHEN 'CRITICAL' THEN 1
            WHEN 'HIGH' THEN 2
            WHEN 'MEDIUM' THEN 3
            ELSE 4
          END ASC,
          total_net_risk_adjusted_profit ASC,
          user_id ASC
      `,
        params,
      )

      return rows.map((row) => ({
        riskProfileId: row.riskProfileId,
        userId: row.userId,
        trustScore: row.trustScore,
        riskTier: row.riskTier,
        kycScore: row.kycScore,
        creditScore: row.creditScore,
        tenureScore: row.tenureScore,
        penaltyFlags: row.penaltyFlags,
        probabilityOfDefault: row.probabilityOfDefault,
        lossGivenDefault: row.lossGivenDefault,
        consecutiveNegativeCycles: row.consecutiveNegativeCycles,
        overdraftSuspended: row.overdraftSuspended,
        lastEvaluatedCycle: row.lastEvaluatedCycle,
        evaluatedAt: row.evaluatedAt instanceof Date ? row.evaluatedAt : new Date(row.evaluatedAt),
        billingCycle: row.billingCycle,
        totalExposureAtDefault: row.totalExposureAtDefault,
        totalExpectedLoss: row.totalExpectedLoss,
        totalGrossProfit: row.totalGrossProfit,
        totalNetRiskAdjustedProfit: row.totalNetRiskAdjustedProfit,
      }))
    } catch (error) {
      throw toPersistenceError(error)
    }
  }
}
