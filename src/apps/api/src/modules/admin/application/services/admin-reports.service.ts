import { Inject, Injectable } from '@nestjs/common'

import { exportToCsv } from '@/modules/admin/application/exporters/csv-exporter.js'
import { exportToPdf } from '@/modules/admin/application/exporters/pdf-exporter.js'
import { ADMIN_UNIT_OF_WORK_TOKEN } from '@/modules/admin/application/ports/admin-unit-of-work.port.js'
import { REPORTING_REPOSITORY_PORT_TOKEN } from '@/modules/admin/application/ports/reporting.repository.port.js'
import { toAdminReportOutboxMessage } from '@/modules/admin/application/services/admin-outbox.mapper.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { CLOCK_PORT_TOKEN } from '@/shared-kernel/application/ports/clock.port.js'
import { ID_GENERATOR_PORT_TOKEN } from '@/shared-kernel/application/ports/id-generator.port.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { ExportedDocument } from '@/modules/admin/application/exporters/csv-exporter.js'
import type { AdminUnitOfWorkPort } from '@/modules/admin/application/ports/admin-unit-of-work.port.js'
import type {
  FinancialSummaryViewRow,
  ReportAuditOutcomeValue,
  ReportRiskTierValue,
  ReportRoleValue,
  ReportingRepositoryPort,
  RiskExposureViewRow,
} from '@/modules/admin/application/ports/reporting.repository.port.js'
import type {
  AdminReportActor,
  AdminReportTypeValue,
} from '@/modules/admin/application/services/admin-outbox.mapper.js'
import type {
  OutboxJsonValue,
  OutboxWriterPort,
} from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'

export type ReportFormatValue = 'json' | 'csv' | 'pdf'

export interface FinancialSummaryReportInput {
  readonly from: string
  readonly to: string
  readonly format: ReportFormatValue
}

export interface SecurityAuditReportInput {
  readonly from: string
  readonly to: string
  readonly action?: string
  readonly outcome?: ReportAuditOutcomeValue
  readonly amlOnly: boolean
  readonly cursor?: string
  readonly pageSize: number
  readonly format: ReportFormatValue
}

export interface RiskExposureReportInput {
  readonly tier?: ReportRiskTierValue
  readonly negativeNrpOnly: boolean
  readonly format: ReportFormatValue
}

interface ValidatedDateRange {
  readonly from: Date
  readonly to: Date
}

export interface FinancialSummaryActivityMetric {
  readonly count: number
  readonly volume: string
}

export interface FinancialSummaryReportData {
  readonly reportType: 'FINANCIAL_SUMMARY'
  readonly generatedAt: string
  readonly from: string
  readonly to: string
  readonly currency: 'USD'
  readonly totals: {
    readonly deposits: FinancialSummaryActivityMetric
    readonly withdrawals: FinancialSummaryActivityMetric
    readonly transfers: FinancialSummaryActivityMetric
    readonly payments: FinancialSummaryActivityMetric & { readonly feeVolume: string }
    readonly failedTransactions: FinancialSummaryActivityMetric
    readonly amlFlaggedCount: number
  }
}

export interface SecurityAuditEntryData {
  readonly eventId: string
  readonly timestamp: string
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

export interface SecurityAuditReportData {
  readonly reportType: 'SECURITY_AUDIT'
  readonly generatedAt: string
  readonly from: string
  readonly to: string
  readonly summary: {
    readonly totalEvents: number
    readonly lockoutCount: number
    readonly recoveryResetCount: number
    readonly amlFlagCount: number
    readonly unauthorizedAccessCount: number
  }
  readonly entries: {
    readonly object: 'list'
    readonly data: readonly SecurityAuditEntryData[]
    readonly nextCursor: string | null
    readonly hasMore: boolean
  }
}

export interface RiskTierCohortData {
  readonly riskTier: ReportRiskTierValue
  readonly customerCount: number
  readonly probabilityOfDefault: string
  readonly lossGivenDefault: string
  readonly totalExposureAtDefault: string
  readonly totalExpectedLoss: string
  readonly totalGrossProfit: string
  readonly totalNetRiskAdjustedProfit: string
  readonly negativeNrpAccountCount: number
}

export interface RiskProfileExposureData {
  readonly riskProfileId: string
  readonly userId: string
  readonly trustScore: number
  readonly riskTier: ReportRiskTierValue
  readonly kycScore: number
  readonly creditScore: number
  readonly tenureScore: number
  readonly penaltyFlags: number
  readonly probabilityOfDefault: string
  readonly exposureAtDefault: string
  readonly lossGivenDefault: string
  readonly expectedLoss: string
  readonly grossProfit: string
  readonly netRiskAdjustedProfit: string
  readonly consecutiveNegativeCycles: number
  readonly overdraftSuspended: boolean
  readonly evaluatedAt: string
}

export interface RiskExposureReportData {
  readonly reportType: 'RISK_EXPOSURE'
  readonly generatedAt: string
  readonly billingCycle: string
  readonly currency: 'USD'
  readonly portfolio: {
    readonly totalCustomers: number
    readonly totalExposureAtDefault: string
    readonly totalExpectedLoss: string
    readonly totalGrossProfit: string
    readonly totalNetRiskAdjustedProfit: string
    readonly overdraftSuspendedCount: number
  }
  readonly cohorts: readonly RiskTierCohortData[]
  readonly flaggedProfiles: readonly RiskProfileExposureData[]
}

export type RenderedReportResult<TJson> =
  | { readonly format: 'json'; readonly payload: TJson }
  | {
      readonly format: 'csv'
      readonly contentType: 'text/csv; charset=utf-8'
      readonly filename: string
      readonly document: ExportedDocument
    }
  | {
      readonly format: 'pdf'
      readonly contentType: 'application/pdf'
      readonly filename: string
      readonly document: ExportedDocument
    }

const CANONICAL_RISK_TIERS: readonly ReportRiskTierValue[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']
const TIER_DEFAULT_PD: Readonly<Record<ReportRiskTierValue, string>> = {
  LOW: '0.0200',
  MEDIUM: '0.1000',
  HIGH: '0.2500',
  CRITICAL: '0.5000',
}
const DEFAULT_LGD = '0.7500'
const MAX_EXPORT_AUDIT_ROWS = 5000
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

function toRiskProfileExposureData(
  row: RiskExposureViewRow,
  ead: Money,
  el: Money,
  gp: Money,
  nrp: Money,
): RiskProfileExposureData {
  return {
    riskProfileId: row.riskProfileId,
    userId: row.userId,
    trustScore: row.trustScore,
    riskTier: row.riskTier,
    kycScore: row.kycScore,
    creditScore: row.creditScore,
    tenureScore: row.tenureScore,
    penaltyFlags: row.penaltyFlags,
    probabilityOfDefault: Money.fromDb(row.probabilityOfDefault).roundToStorage().toDb(),
    exposureAtDefault: ead.roundToStorage().toDb(),
    lossGivenDefault: Money.fromDb(row.lossGivenDefault).roundToStorage().toDb(),
    expectedLoss: el.roundToStorage().toDb(),
    grossProfit: gp.roundToStorage().toDb(),
    netRiskAdjustedProfit: nrp.roundToStorage().toDb(),
    consecutiveNegativeCycles: row.consecutiveNegativeCycles,
    overdraftSuspended: row.overdraftSuspended,
    evaluatedAt: row.evaluatedAt.toISOString(),
  }
}

interface MetricAccumulator {
  count: number
  volume: Money
  feeVolume: Money
}

function createAccumulator(): MetricAccumulator {
  return { count: 0, volume: Money.zero(), feeVolume: Money.zero() }
}

function addRowToAccumulator(acc: MetricAccumulator, row: FinancialSummaryViewRow): void {
  acc.count += row.txCount
  acc.volume = acc.volume.plus(Money.fromDb(row.totalAmount))
  acc.feeVolume = acc.feeVolume.plus(Money.fromDb(row.totalFeeAmount))
}

function formatUtcYearMonth(date: Date): string {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  return `${year}-${month}`
}

function encodeSecurityAuditCursor(occurredAt: Date, auditId: string): string {
  return Buffer.from(
    JSON.stringify({ occurredAt: occurredAt.toISOString(), auditId }),
    'utf8',
  ).toString('base64url')
}

function decodeSecurityAuditCursor(rawCursor: string): {
  readonly occurredAt: Date
  readonly auditId: string
} {
  try {
    const decoded = Buffer.from(rawCursor, 'base64url').toString('utf8')
    const parsed = JSON.parse(decoded) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('Invalid cursor object')
    }
    const record = parsed as Readonly<Record<string, unknown>>
    const occurredAtRaw = record['occurredAt']
    const auditIdRaw = record['auditId']
    if (typeof occurredAtRaw !== 'string' || typeof auditIdRaw !== 'string') {
      throw new TypeError('Invalid cursor fields')
    }
    const occurredAt = new Date(occurredAtRaw)
    if (Number.isNaN(occurredAt.getTime()) || !UUID_REGEX.test(auditIdRaw)) {
      throw new Error('Malformed cursor timestamp or auditId')
    }
    return { occurredAt, auditId: auditIdRaw }
  } catch {
    throw new DomainError(ErrorCode.ERR_VALIDATION_FAILED)
  }
}

/**
 * Rows the security-audit query reads: an export with no cursor is capped at
 * `MAX_EXPORT_AUDIT_ROWS`, everything else uses the requested page size. The render path and the
 * audit row both use this, so the audited `pageSize` is always the one actually applied.
 */
function effectiveSecurityAuditPageSize(input: {
  readonly format: ReportFormatValue
  readonly cursor?: string
  readonly pageSize: number
}): number {
  return input.format !== 'json' && input.cursor === undefined
    ? MAX_EXPORT_AUDIT_ROWS
    : input.pageSize
}

function assertValidDateRange(fromRaw: string, toRaw: string): ValidatedDateRange {
  const from = new Date(fromRaw)
  const to = new Date(toRaw)
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from.getTime() > to.getTime()) {
    throw new DomainError(ErrorCode.ERR_INVALID_DATE_RANGE)
  }
  return { from, to }
}

/**
 * Administrative Reporting Service executing read-only queries on `sigma_reporting`
 * views with exact `Money` aggregation and JSON / CSV / PDF rendering (SR-2.4, SR-4.1..4.3, DR-4).
 */
@Injectable()
export class AdminReportsService {
  constructor(
    @Inject(REPORTING_REPOSITORY_PORT_TOKEN)
    private readonly reportingRepository: ReportingRepositoryPort,
    @Inject(CLOCK_PORT_TOKEN)
    private readonly clock: ClockPort,
    @Inject(ADMIN_UNIT_OF_WORK_TOKEN)
    private readonly unitOfWork: AdminUnitOfWorkPort,
    @Inject(OUTBOX_WRITER_PORT_TOKEN)
    private readonly outboxWriter: OutboxWriterPort,
    @Inject(ID_GENERATOR_PORT_TOKEN)
    private readonly idGenerator: IdGeneratorPort,
  ) {}

  async generateFinancialSummary(
    input: FinancialSummaryReportInput & { readonly actor: AdminReportActor },
  ): Promise<RenderedReportResult<FinancialSummaryReportData>> {
    const range = assertValidDateRange(input.from, input.to)
    const rendered = await this.#renderFinancialSummary(input, range)
    await this.#recordReportAccess(
      'FINANCIAL_SUMMARY',
      rendered,
      { from: range.from.toISOString(), to: range.to.toISOString() },
      input.actor,
    )
    return rendered
  }

  async generateSecurityAudit(
    input: SecurityAuditReportInput & { readonly actor: AdminReportActor },
  ): Promise<RenderedReportResult<SecurityAuditReportData>> {
    const range = assertValidDateRange(input.from, input.to)
    const rendered = await this.#renderSecurityAudit(input, range)
    await this.#recordReportAccess(
      'SECURITY_AUDIT',
      rendered,
      {
        from: range.from.toISOString(),
        to: range.to.toISOString(),
        ...(input.action === undefined ? {} : { action: input.action }),
        ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
        amlOnly: input.amlOnly,
        pageSize: effectiveSecurityAuditPageSize(input),
        paged: input.cursor !== undefined,
      },
      input.actor,
    )
    return rendered
  }

  async generateRiskExposure(
    input: RiskExposureReportInput & { readonly actor: AdminReportActor },
  ): Promise<RenderedReportResult<RiskExposureReportData>> {
    const rendered = await this.#renderRiskExposure(input)
    await this.#recordReportAccess(
      'RISK_EXPOSURE',
      rendered,
      {
        ...(input.tier === undefined ? {} : { tier: input.tier }),
        negativeNrpOnly: input.negativeNrpOnly,
      },
      input.actor,
    )
    return rendered
  }

  /**
   * Appends the audit outbox row for one successful view or export (DR-4, SR-4.2, UC-09) and fails
   * closed: it runs after rendering and before the result is released, so a report is never
   * returned without its audit row. Infrastructure maps database failures to `DomainError`.
   */
  async #recordReportAccess<TJson>(
    reportType: AdminReportTypeValue,
    rendered: RenderedReportResult<TJson>,
    filters: Readonly<Record<string, OutboxJsonValue>>,
    actor: AdminReportActor,
  ): Promise<void> {
    const message = toAdminReportOutboxMessage({
      eventId: this.idGenerator.nextId(),
      reportType,
      format: rendered.format,
      filters,
      ...(rendered.format === 'json' ? {} : { contentSha256: rendered.document.sha256Hex }),
      actor,
      occurredAt: this.clock.now(),
    })
    await this.unitOfWork.run((tx) => this.outboxWriter.append(tx, [message]))
  }

  async #renderFinancialSummary(
    input: FinancialSummaryReportInput,
    range: ValidatedDateRange,
  ): Promise<RenderedReportResult<FinancialSummaryReportData>> {
    const { from, to } = range
    const rows = await this.reportingRepository.queryFinancialSummary(from, to)
    const generatedAt = this.clock.now().toISOString()

    const deposits = createAccumulator()
    const withdrawals = createAccumulator()
    const transfers = createAccumulator()
    const payments = createAccumulator()
    const failedTransactions = createAccumulator()
    let amlFlaggedCount = 0

    for (const row of rows) {
      amlFlaggedCount += row.amlFlaggedCount
      if (row.status === 'FAILED' || row.status === 'REVERSED') {
        addRowToAccumulator(failedTransactions, row)
        continue
      }
      if (row.status !== 'COMPLETED') {
        continue
      }
      switch (row.transactionType) {
        case 'DEPOSIT':
          addRowToAccumulator(deposits, row)
          break
        case 'WITHDRAWAL':
          addRowToAccumulator(withdrawals, row)
          break
        case 'TRANSFER':
          addRowToAccumulator(transfers, row)
          break
        case 'PAYMENT':
          addRowToAccumulator(payments, row)
          break
        default:
          break
      }
    }

    const report: FinancialSummaryReportData = {
      reportType: 'FINANCIAL_SUMMARY',
      generatedAt,
      from: from.toISOString(),
      to: to.toISOString(),
      currency: 'USD',
      totals: {
        deposits: { count: deposits.count, volume: deposits.volume.roundToStorage().toDb() },
        withdrawals: {
          count: withdrawals.count,
          volume: withdrawals.volume.roundToStorage().toDb(),
        },
        transfers: { count: transfers.count, volume: transfers.volume.roundToStorage().toDb() },
        payments: {
          count: payments.count,
          volume: payments.volume.roundToStorage().toDb(),
          feeVolume: payments.feeVolume.roundToStorage().toDb(),
        },
        failedTransactions: {
          count: failedTransactions.count,
          volume: failedTransactions.volume.roundToStorage().toDb(),
        },
        amlFlaggedCount,
      },
    }

    if (input.format === 'csv') {
      const csvRows = [
        {
          category: 'DEPOSITS',
          count: report.totals.deposits.count,
          volume: report.totals.deposits.volume,
          feeVolume: '0.0000',
        },
        {
          category: 'WITHDRAWALS',
          count: report.totals.withdrawals.count,
          volume: report.totals.withdrawals.volume,
          feeVolume: '0.0000',
        },
        {
          category: 'TRANSFERS',
          count: report.totals.transfers.count,
          volume: report.totals.transfers.volume,
          feeVolume: '0.0000',
        },
        {
          category: 'PAYMENTS',
          count: report.totals.payments.count,
          volume: report.totals.payments.volume,
          feeVolume: report.totals.payments.feeVolume,
        },
        {
          category: 'FAILED_OR_REVERSED',
          count: report.totals.failedTransactions.count,
          volume: report.totals.failedTransactions.volume,
          feeVolume: '0.0000',
        },
        {
          category: 'AML_FLAGGED',
          count: report.totals.amlFlaggedCount,
          volume: '0.0000',
          feeVolume: '0.0000',
        },
      ]
      return {
        format: 'csv',
        contentType: 'text/csv; charset=utf-8',
        filename: `financial-summary-${report.from.slice(0, 10)}-to-${report.to.slice(0, 10)}.csv`,
        document: exportToCsv(
          [
            { header: 'category', kind: 'text', value: (r) => r.category },
            { header: 'count', kind: 'number', value: (r) => r.count },
            { header: 'volume', kind: 'money', value: (r) => r.volume },
            { header: 'feeVolume', kind: 'money', value: (r) => r.feeVolume },
          ],
          csvRows,
        ),
      }
    }

    if (input.format === 'pdf') {
      return {
        format: 'pdf',
        contentType: 'application/pdf',
        filename: `financial-summary-${report.from.slice(0, 10)}-to-${report.to.slice(0, 10)}.pdf`,
        document: exportToPdf({
          title: 'Team SIGMA Financial Activity Summary',
          metadataLines: [
            `Generated At: ${report.generatedAt}`,
            `Window: ${report.from} .. ${report.to}`,
            `Currency: ${report.currency}`,
          ],
          bodyLines: [
            `Deposits: count=${report.totals.deposits.count}, volume=$${report.totals.deposits.volume}`,
            `Withdrawals: count=${report.totals.withdrawals.count}, volume=$${report.totals.withdrawals.volume}`,
            `Transfers: count=${report.totals.transfers.count}, volume=$${report.totals.transfers.volume}`,
            `Payments: count=${report.totals.payments.count}, volume=$${report.totals.payments.volume}, fees=$${report.totals.payments.feeVolume}`,
            `Failed/Reversed: count=${report.totals.failedTransactions.count}, volume=$${report.totals.failedTransactions.volume}`,
            `AML Flagged Count (>= $10,000.00): ${report.totals.amlFlaggedCount}`,
          ],
        }),
      }
    }

    return { format: 'json', payload: report }
  }

  async #renderSecurityAudit(
    input: SecurityAuditReportInput,
    range: ValidatedDateRange,
  ): Promise<RenderedReportResult<SecurityAuditReportData>> {
    const { from, to } = range
    const decodedCursor =
      input.cursor === undefined ? undefined : decodeSecurityAuditCursor(input.cursor)
    const effectivePageSize = effectiveSecurityAuditPageSize(input)
    const result = await this.reportingRepository.querySecurityAudit({
      from,
      to,
      ...(input.action === undefined ? {} : { action: input.action }),
      ...(input.outcome === undefined ? {} : { outcome: input.outcome }),
      amlOnly: input.amlOnly,
      ...(decodedCursor === undefined ? {} : { cursor: decodedCursor }),
      pageSize: effectivePageSize,
    })

    const generatedAt = this.clock.now().toISOString()
    const entries: SecurityAuditEntryData[] = result.rows.map((row) => ({
      eventId: row.eventId,
      timestamp: row.occurredAt.toISOString(),
      actorId: row.actorId,
      role: row.role,
      accountId: row.accountId,
      action: row.action,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      amount: row.amount === null ? null : Money.fromDb(row.amount).roundToStorage().toDb(),
      outcome: row.outcome,
      reasonCode: row.reasonCode,
      requestId: row.requestId,
      prevHash: row.prevHash,
      entryHash: row.entryHash,
    }))

    const lastRow = result.rows.at(-1)
    const nextCursor =
      result.hasMore && lastRow !== undefined
        ? encodeSecurityAuditCursor(lastRow.occurredAt, lastRow.auditId)
        : null

    const report: SecurityAuditReportData = {
      reportType: 'SECURITY_AUDIT',
      generatedAt,
      from: from.toISOString(),
      to: to.toISOString(),
      summary: result.summary,
      entries: {
        object: 'list',
        data: entries,
        nextCursor,
        hasMore: result.hasMore,
      },
    }

    if (input.format === 'csv') {
      return {
        format: 'csv',
        contentType: 'text/csv; charset=utf-8',
        filename: `security-audit-${report.from.slice(0, 10)}-to-${report.to.slice(0, 10)}.csv`,
        document: exportToCsv(
          [
            { header: 'eventId', kind: 'text', value: (r) => r.eventId },
            { header: 'timestamp', kind: 'text', value: (r) => r.timestamp },
            { header: 'actorId', kind: 'text', value: (r) => r.actorId },
            { header: 'role', kind: 'text', value: (r) => r.role },
            { header: 'accountId', kind: 'text', value: (r) => r.accountId },
            { header: 'action', kind: 'text', value: (r) => r.action },
            { header: 'resourceType', kind: 'text', value: (r) => r.resourceType },
            { header: 'resourceId', kind: 'text', value: (r) => r.resourceId },
            { header: 'amount', kind: 'money', value: (r) => r.amount },
            { header: 'outcome', kind: 'text', value: (r) => r.outcome },
            { header: 'reasonCode', kind: 'text', value: (r) => r.reasonCode },
            { header: 'requestId', kind: 'text', value: (r) => r.requestId },
            { header: 'prevHash', kind: 'text', value: (r) => r.prevHash },
            { header: 'entryHash', kind: 'text', value: (r) => r.entryHash },
          ],
          entries,
        ),
      }
    }

    if (input.format === 'pdf') {
      const metadataLines = [
        `Generated At: ${report.generatedAt}`,
        `Window: ${report.from} .. ${report.to}`,
        `Summary: total=${report.summary.totalEvents}, lockouts=${report.summary.lockoutCount}, resets=${report.summary.recoveryResetCount}, aml=${report.summary.amlFlagCount}, unauthorized=${report.summary.unauthorizedAccessCount}`,
      ]
      if (result.hasMore) {
        metadataLines.push(
          `Export Truncated: Showing first ${MAX_EXPORT_AUDIT_ROWS} of ${report.summary.totalEvents} matching events`,
        )
      }

      return {
        format: 'pdf',
        contentType: 'application/pdf',
        filename: `security-audit-${report.from.slice(0, 10)}-to-${report.to.slice(0, 10)}.pdf`,
        document: exportToPdf({
          title: 'Team SIGMA Security & Recovery Audit Report',
          metadataLines,
          bodyLines: entries.map(
            (e) =>
              `${e.timestamp} | ${e.action} | ${e.outcome} | reason=${e.reasonCode ?? 'NONE'} | req=${e.requestId} | hash=${e.entryHash.slice(0, 16)}`,
          ),
        }),
      }
    }

    return { format: 'json', payload: report }
  }

  async #renderRiskExposure(
    input: RiskExposureReportInput,
  ): Promise<RenderedReportResult<RiskExposureReportData>> {
    const rows = await this.reportingRepository.queryRiskExposure({
      ...(input.tier === undefined ? {} : { tier: input.tier }),
      negativeNrpOnly: input.negativeNrpOnly,
    })

    const now = this.clock.now()
    const generatedAt = now.toISOString()
    const billingCycle = this.#resolveBillingCycle(rows, now)

    let totalEad = Money.zero()
    let totalEl = Money.zero()
    let totalGp = Money.zero()
    let totalNrp = Money.zero()
    let overdraftSuspendedCount = 0

    const byTier = new Map<ReportRiskTierValue, RiskExposureViewRow[]>()
    const allProfiles: RiskProfileExposureData[] = []
    const flaggedProfiles: RiskProfileExposureData[] = []

    for (const row of rows) {
      const ead = Money.fromDb(row.totalExposureAtDefault)
      const el = Money.fromDb(row.totalExpectedLoss)
      const gp = Money.fromDb(row.totalGrossProfit)
      const nrp = Money.fromDb(row.totalNetRiskAdjustedProfit)

      totalEad = totalEad.plus(ead)
      totalEl = totalEl.plus(el)
      totalGp = totalGp.plus(gp)
      totalNrp = totalNrp.plus(nrp)
      if (row.overdraftSuspended) {
        overdraftSuspendedCount += 1
      }

      const list = byTier.get(row.riskTier)
      if (list) {
        list.push(row)
      } else {
        byTier.set(row.riskTier, [row])
      }

      const profileExposure = toRiskProfileExposureData(row, ead, el, gp, nrp)
      allProfiles.push(profileExposure)

      if (nrp.isNegative() || row.overdraftSuspended) {
        flaggedProfiles.push(profileExposure)
      }
    }

    const tiersToEmit = input.tier === undefined ? CANONICAL_RISK_TIERS : [input.tier]
    const cohorts: RiskTierCohortData[] = tiersToEmit.map((tier) => {
      const tierRows = byTier.get(tier) ?? []
      let tierEad = Money.zero()
      let tierEl = Money.zero()
      let tierGp = Money.zero()
      let tierNrp = Money.zero()
      let negativeCount = 0

      for (const r of tierRows) {
        const nrp = Money.fromDb(r.totalNetRiskAdjustedProfit)
        tierEad = tierEad.plus(Money.fromDb(r.totalExposureAtDefault))
        tierEl = tierEl.plus(Money.fromDb(r.totalExpectedLoss))
        tierGp = tierGp.plus(Money.fromDb(r.totalGrossProfit))
        tierNrp = tierNrp.plus(nrp)
        if (nrp.isNegative()) {
          negativeCount += 1
        }
      }

      const firstRow = tierRows[0]
      return {
        riskTier: tier,
        customerCount: tierRows.length,
        probabilityOfDefault: firstRow
          ? Money.fromDb(firstRow.probabilityOfDefault).roundToStorage().toDb()
          : TIER_DEFAULT_PD[tier],
        lossGivenDefault: firstRow
          ? Money.fromDb(firstRow.lossGivenDefault).roundToStorage().toDb()
          : DEFAULT_LGD,
        totalExposureAtDefault: tierEad.roundToStorage().toDb(),
        totalExpectedLoss: tierEl.roundToStorage().toDb(),
        totalGrossProfit: tierGp.roundToStorage().toDb(),
        totalNetRiskAdjustedProfit: tierNrp.roundToStorage().toDb(),
        negativeNrpAccountCount: negativeCount,
      }
    })

    const report: RiskExposureReportData = {
      reportType: 'RISK_EXPOSURE',
      generatedAt,
      billingCycle,
      currency: 'USD',
      portfolio: {
        totalCustomers: rows.length,
        totalExposureAtDefault: totalEad.roundToStorage().toDb(),
        totalExpectedLoss: totalEl.roundToStorage().toDb(),
        totalGrossProfit: totalGp.roundToStorage().toDb(),
        totalNetRiskAdjustedProfit: totalNrp.roundToStorage().toDb(),
        overdraftSuspendedCount,
      },
      cohorts,
      flaggedProfiles,
    }

    if (input.format === 'csv') {
      return {
        format: 'csv',
        contentType: 'text/csv; charset=utf-8',
        filename: `risk-exposure-${report.billingCycle}.csv`,
        document: exportToCsv(
          [
            { header: 'riskProfileId', kind: 'text', value: (r) => r.riskProfileId },
            { header: 'userId', kind: 'text', value: (r) => r.userId },
            { header: 'trustScore', kind: 'number', value: (r) => r.trustScore },
            { header: 'riskTier', kind: 'text', value: (r) => r.riskTier },
            { header: 'probabilityOfDefault', kind: 'money', value: (r) => r.probabilityOfDefault },
            { header: 'lossGivenDefault', kind: 'money', value: (r) => r.lossGivenDefault },
            { header: 'exposureAtDefault', kind: 'money', value: (r) => r.exposureAtDefault },
            { header: 'expectedLoss', kind: 'money', value: (r) => r.expectedLoss },
            { header: 'grossProfit', kind: 'money', value: (r) => r.grossProfit },
            {
              header: 'netRiskAdjustedProfit',
              kind: 'money',
              value: (r) => r.netRiskAdjustedProfit,
            },
            {
              header: 'consecutiveNegativeCycles',
              kind: 'number',
              value: (r) => r.consecutiveNegativeCycles,
            },
            { header: 'overdraftSuspended', kind: 'boolean', value: (r) => r.overdraftSuspended },
          ],
          allProfiles,
        ),
      }
    }

    if (input.format === 'pdf') {
      return {
        format: 'pdf',
        contentType: 'application/pdf',
        filename: `risk-exposure-${report.billingCycle}.pdf`,
        document: exportToPdf({
          title: 'Team SIGMA Risk & Profit/Loss Exposure Report',
          metadataLines: [
            `Generated At: ${report.generatedAt}`,
            `Billing Cycle: ${report.billingCycle} | Currency: ${report.currency}`,
            `Portfolio: customers=${report.portfolio.totalCustomers}, EAD=$${report.portfolio.totalExposureAtDefault}, EL=$${report.portfolio.totalExpectedLoss}, GP=$${report.portfolio.totalGrossProfit}, NRP=$${report.portfolio.totalNetRiskAdjustedProfit}, suspended=${report.portfolio.overdraftSuspendedCount}`,
          ],
          bodyLines: [
            ...cohorts.map(
              (c) =>
                `Cohort ${c.riskTier}: count=${c.customerCount}, PD=${c.probabilityOfDefault}, EAD=$${c.totalExposureAtDefault}, EL=$${c.totalExpectedLoss}, NRP=$${c.totalNetRiskAdjustedProfit}, negNrp=${c.negativeNrpAccountCount}`,
            ),
            ...flaggedProfiles.map(
              (p) =>
                `Flagged ${p.userId} (${p.riskTier}, T=${p.trustScore}): NRP=$${p.netRiskAdjustedProfit}, negCycles=${p.consecutiveNegativeCycles}, suspended=${p.overdraftSuspended}`,
            ),
          ],
        }),
      }
    }

    return { format: 'json', payload: report }
  }

  #resolveBillingCycle(rows: readonly RiskExposureViewRow[], now: Date): string {
    let latest: string | null = null
    for (const row of rows) {
      const candidate = row.billingCycle ?? row.lastEvaluatedCycle
      if (
        candidate !== null &&
        /^\d{4}-(0[1-9]|1[0-2])$/u.test(candidate) &&
        (latest === null || candidate > latest)
      ) {
        latest = candidate
      }
    }
    return latest ?? formatUtcYearMonth(now)
  }
}
