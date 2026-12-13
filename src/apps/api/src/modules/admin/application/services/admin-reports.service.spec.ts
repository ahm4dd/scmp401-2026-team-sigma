import { createHash } from 'node:crypto'

import { describe, expect, it, vi } from 'vitest'

import { AdminReportsService } from '@/modules/admin/application/services/admin-reports.service.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { ExportedDocument } from '@/modules/admin/application/exporters/csv-exporter.js'
import type { AdminUnitOfWorkPort } from '@/modules/admin/application/ports/admin-unit-of-work.port.js'
import type { ReportingRepositoryPort } from '@/modules/admin/application/ports/reporting.repository.port.js'
import type { RenderedReportResult } from '@/modules/admin/application/services/admin-reports.service.js'
import type {
  OutboxMessage,
  OutboxWriterPort,
} from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

const ACTOR = {
  actorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  actorRole: Role.ADMIN_AUDITOR,
  requestId: 'req_report_01',
} as const
const EVENT_ID = 'e1111111-1111-4111-8111-111111111111'
const TX = { tx: true } as unknown as TransactionContext

function createService(
  overrides: Partial<ReportingRepositoryPort> = {},
  appendImpl?: OutboxWriterPort['append'],
) {
  const repo: ReportingRepositoryPort = {
    queryFinancialSummary: vi.fn().mockResolvedValue([]),
    querySecurityAudit: vi.fn().mockResolvedValue({
      summary: {
        totalEvents: 0,
        lockoutCount: 0,
        recoveryResetCount: 0,
        amlFlagCount: 0,
        unauthorizedAccessCount: 0,
      },
      rows: [],
      hasMore: false,
    }),
    queryRiskExposure: vi.fn().mockResolvedValue([]),
    ...overrides,
  }
  const clock = { now: () => new Date('2026-12-12T12:00:00.000Z') }
  const append = vi.fn<OutboxWriterPort['append']>(appendImpl ?? (async () => undefined))
  const uow: AdminUnitOfWorkPort = {
    run: vi.fn(async (work) => {
      return work(TX)
    }),
  }
  const service = new AdminReportsService(repo, clock, uow, { append }, { nextId: () => EVENT_ID })
  return { service, repo, uow, append }
}

describe('admin reports service (SR-2.4, SR-4.1..4.3, DR-1, DR-4)', () => {
  it('rejects from > to with 422 ERR_INVALID_DATE_RANGE on financial-summary and security-audit', async () => {
    const { service } = createService()

    await expect(
      service.generateFinancialSummary({
        from: '2026-12-10T00:00:00.000Z',
        to: '2026-12-01T00:00:00.000Z',
        format: 'json',
        actor: ACTOR,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_DATE_RANGE }))

    await expect(
      service.generateSecurityAudit({
        from: '2026-12-10T00:00:00.000Z',
        to: '2026-12-01T00:00:00.000Z',
        amlOnly: false,
        pageSize: 20,
        format: 'json',
        actor: ACTOR,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_DATE_RANGE }))
  })

  it('aggregates financial summary exactly using Money without floating point drift', async () => {
    const { service } = createService({
      queryFinancialSummary: vi.fn().mockResolvedValue([
        {
          reportDate: '2026-12-10',
          transactionType: 'DEPOSIT',
          status: 'COMPLETED',
          currency: 'USD',
          txCount: 2,
          totalAmount: '0.1000',
          totalFeeAmount: '0.0000',
          amlFlaggedCount: 0,
        },
        {
          reportDate: '2026-12-11',
          transactionType: 'DEPOSIT',
          status: 'COMPLETED',
          currency: 'USD',
          txCount: 1,
          totalAmount: '0.2000',
          totalFeeAmount: '0.0000',
          amlFlaggedCount: 0,
        },
        {
          reportDate: '2026-12-11',
          transactionType: 'PAYMENT',
          status: 'COMPLETED',
          currency: 'USD',
          txCount: 1,
          totalAmount: '10500.0000',
          totalFeeAmount: '1.5000',
          amlFlaggedCount: 1,
        },
        {
          reportDate: '2026-12-11',
          transactionType: 'PAYMENT',
          status: 'FAILED',
          currency: 'USD',
          txCount: 1,
          totalAmount: '50.0000',
          totalFeeAmount: '0.0000',
          amlFlaggedCount: 0,
        },
      ]),
    })

    const rendered = await service.generateFinancialSummary({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-12T00:00:00.000Z',
      format: 'json',
      actor: ACTOR,
    })

    expect(rendered).toEqual({
      format: 'json',
      payload: {
        reportType: 'FINANCIAL_SUMMARY',
        generatedAt: '2026-12-12T12:00:00.000Z',
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-12T00:00:00.000Z',
        currency: 'USD',
        totals: {
          deposits: { count: 3, volume: '0.3000' },
          withdrawals: { count: 0, volume: '0.0000' },
          transfers: { count: 0, volume: '0.0000' },
          payments: { count: 1, volume: '10500.0000', feeVolume: '1.5000' },
          failedTransactions: { count: 1, volume: '50.0000' },
          amlFlaggedCount: 1,
        },
      },
    })
  })

  it('rejects malformed security audit cursors with 422 ERR_VALIDATION_FAILED', async () => {
    const { service } = createService()

    await expect(
      service.generateSecurityAudit({
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-12T00:00:00.000Z',
        amlOnly: false,
        cursor: 'not-valid-base64-json',
        pageSize: 20,
        format: 'json',
        actor: ACTOR,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_VALIDATION_FAILED }))
  })

  it('aggregates risk exposure cohorts, negative NRP flagged profiles, and CSV/PDF SHA-256 digests', async () => {
    const row = {
      riskProfileId: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      trustScore: 40,
      riskTier: 'HIGH' as const,
      kycScore: 20,
      creditScore: 10,
      tenureScore: 10,
      penaltyFlags: 10,
      probabilityOfDefault: '0.2500',
      lossGivenDefault: '0.7500',
      consecutiveNegativeCycles: 2,
      overdraftSuspended: true,
      lastEvaluatedCycle: '2026-12',
      evaluatedAt: new Date('2026-12-11T23:59:59.000Z'),
      billingCycle: '2026-12',
      totalExposureAtDefault: '400.0000',
      totalExpectedLoss: '75.0000',
      totalGrossProfit: '40.0000',
      totalNetRiskAdjustedProfit: '-35.0000',
    }
    const { service } = createService({
      queryRiskExposure: vi.fn().mockResolvedValue([row]),
    })

    const jsonRes = await service.generateRiskExposure({
      negativeNrpOnly: false,
      format: 'json',
      actor: ACTOR,
    })
    expect(jsonRes).toMatchObject({
      format: 'json',
      payload: {
        reportType: 'RISK_EXPOSURE',
        billingCycle: '2026-12',
        portfolio: {
          totalCustomers: 1,
          totalExpectedLoss: '75.0000',
          totalNetRiskAdjustedProfit: '-35.0000',
          overdraftSuspendedCount: 1,
        },
        flaggedProfiles: [
          expect.objectContaining({
            userId: row.userId,
            netRiskAdjustedProfit: '-35.0000',
            overdraftSuspended: true,
          }),
        ],
      },
    })

    const csvRes = await service.generateRiskExposure({
      negativeNrpOnly: false,
      format: 'csv',
      actor: ACTOR,
    })
    expect(csvRes).toMatchObject({
      format: 'csv',
      contentType: 'text/csv; charset=utf-8',
      document: {
        sha256Hex: expect.stringMatching(/^[0-9a-f]{64}$/u),
      },
    })
    const exportedDoc = (csvRes as Extract<typeof csvRes, { format: 'csv' }>).document
    expect(exportedDoc.sha256Hex).toBe(
      createHash('sha256').update(exportedDoc.buffer).digest('hex'),
    )
  })

  it('exports financial summary CSV & PDF covering WITHDRAWAL, TRANSFER, PENDING_SETTLEMENT skip, and REVERSED rows', async () => {
    const { service } = createService({
      queryFinancialSummary: vi.fn().mockResolvedValue([
        {
          reportDate: '2026-12-10',
          transactionType: 'WITHDRAWAL',
          status: 'COMPLETED',
          currency: 'USD',
          txCount: 1,
          totalAmount: '75.0000',
          totalFeeAmount: '0.0000',
          amlFlaggedCount: 0,
        },
        {
          reportDate: '2026-12-10',
          transactionType: 'TRANSFER',
          status: 'COMPLETED',
          currency: 'USD',
          txCount: 2,
          totalAmount: '120.0000',
          totalFeeAmount: '0.0000',
          amlFlaggedCount: 0,
        },
        {
          reportDate: '2026-12-10',
          transactionType: 'PAYMENT',
          status: 'PENDING_SETTLEMENT',
          currency: 'USD',
          txCount: 1,
          totalAmount: '30.0000',
          totalFeeAmount: '1.0000',
          amlFlaggedCount: 0,
        },
        {
          reportDate: '2026-12-10',
          transactionType: 'TRANSFER',
          status: 'REVERSED',
          currency: 'USD',
          txCount: 1,
          totalAmount: '45.0000',
          totalFeeAmount: '0.0000',
          amlFlaggedCount: 0,
        },
      ]),
    })

    const csvOut = await service.generateFinancialSummary({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-12T00:00:00.000Z',
      format: 'csv',
      actor: ACTOR,
    })
    expect(csvOut.format).toBe('csv')
    const csvText = (csvOut as Extract<typeof csvOut, { format: 'csv' }>).document.buffer.toString(
      'utf8',
    )
    expect(csvText).toContain('WITHDRAWALS,1,75.0000,0.0000')
    expect(csvText).toContain('TRANSFERS,2,120.0000,0.0000')
    expect(csvText).toContain('FAILED_OR_REVERSED,1,45.0000,0.0000')

    const pdfOut = await service.generateFinancialSummary({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-12T00:00:00.000Z',
      format: 'pdf',
      actor: ACTOR,
    })
    expect(pdfOut.format).toBe('pdf')
    const pdfRaw = (pdfOut as Extract<typeof pdfOut, { format: 'pdf' }>).document.buffer.toString(
      'latin1',
    )
    expect(pdfRaw.startsWith('%PDF-1.4\n')).toBe(true)
    expect(pdfRaw).toContain('Withdrawals: count=1, volume=$75.0000')
  })

  it('generates security audit JSON/CSV/PDF, cursor pagination, and rejects structurally invalid decoded cursors', async () => {
    const auditId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const eventId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const validCursor = Buffer.from(
      JSON.stringify({ occurredAt: '2026-12-11T10:00:00.000Z', auditId }),
      'utf8',
    ).toString('base64url')

    const nonObjectCursor = Buffer.from(JSON.stringify(['bad']), 'utf8').toString('base64url')
    const nonStringCursor = Buffer.from(
      JSON.stringify({ occurredAt: 123, auditId }),
      'utf8',
    ).toString('base64url')
    const badUuidCursor = Buffer.from(
      JSON.stringify({ occurredAt: '2026-12-11T10:00:00.000Z', auditId: 'bad-uuid' }),
      'utf8',
    ).toString('base64url')

    const { service, repo } = createService({
      querySecurityAudit: vi.fn().mockResolvedValue({
        summary: {
          totalEvents: 2,
          lockoutCount: 1,
          recoveryResetCount: 0,
          amlFlagCount: 1,
          unauthorizedAccessCount: 0,
        },
        rows: [
          {
            auditId,
            eventId,
            occurredAt: new Date('2026-12-11T09:00:00.000Z'),
            actorId: null,
            role: null,
            accountId: null,
            action: 'payment.completed',
            resourceType: null,
            resourceId: null,
            amount: '10500.0000',
            outcome: 'SUCCESS',
            reasonCode: null,
            requestId: 'req_sec_1',
            prevHash: '0'.repeat(64),
            entryHash: '1'.repeat(64),
          },
          {
            auditId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            eventId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            occurredAt: new Date('2026-12-11T08:00:00.000Z'),
            actorId: null,
            role: null,
            accountId: null,
            action: 'auth.lockout',
            resourceType: null,
            resourceId: null,
            amount: null,
            outcome: 'FAILURE',
            reasonCode: 'ERR_ACCOUNT_LOCKED',
            requestId: 'req_sec_2',
            prevHash: '1'.repeat(64),
            entryHash: '2'.repeat(64),
          },
        ],
        hasMore: true,
      }),
    })

    for (const bad of [nonObjectCursor, nonStringCursor, badUuidCursor]) {
      await expect(
        service.generateSecurityAudit({
          from: '2026-12-01T00:00:00.000Z',
          to: '2026-12-12T00:00:00.000Z',
          amlOnly: false,
          cursor: bad,
          pageSize: 10,
          format: 'json',
          actor: ACTOR,
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_VALIDATION_FAILED }))
    }

    const jsonRes = await service.generateSecurityAudit({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-12T00:00:00.000Z',
      action: 'payment.completed',
      outcome: 'SUCCESS',
      amlOnly: true,
      cursor: validCursor,
      pageSize: 2,
      format: 'json',
      actor: ACTOR,
    })
    expect(repo.querySecurityAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'payment.completed',
        outcome: 'SUCCESS',
        amlOnly: true,
        cursor: { occurredAt: new Date('2026-12-11T10:00:00.000Z'), auditId },
      }),
    )
    expect(jsonRes).toMatchObject({
      format: 'json',
      payload: {
        entries: {
          hasMore: true,
          nextCursor: expect.any(String),
        },
      },
    })

    const csvRes = await service.generateSecurityAudit({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-12T00:00:00.000Z',
      amlOnly: false,
      pageSize: 2,
      format: 'csv',
      actor: ACTOR,
    })
    expect(csvRes.format).toBe('csv')
    expect(repo.querySecurityAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        pageSize: 5000,
      }),
    )

    const pdfRes = await service.generateSecurityAudit({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-12T00:00:00.000Z',
      amlOnly: false,
      pageSize: 2,
      format: 'pdf',
      actor: ACTOR,
    })
    expect(pdfRes.format).toBe('pdf')
    const secPdfText = (
      pdfRes as Extract<typeof pdfRes, { format: 'pdf' }>
    ).document.buffer.toString('latin1')
    expect(secPdfText).toContain('Export Truncated: Showing first 5000 of 2 matching events')
  })

  it('exports all matched customers (not just flaggedProfiles) in risk-exposure CSV while keeping JSON flaggedProfiles strict', async () => {
    const healthyUser = '55555555-5555-4555-8555-555555555555'
    const riskyUser = '66666666-6666-4666-8666-666666666666'
    const baseRow = {
      kycScore: 40,
      creditScore: 30,
      tenureScore: 20,
      penaltyFlags: 0,
      lossGivenDefault: '0.7500',
      lastEvaluatedCycle: '2026-12',
      evaluatedAt: new Date('2026-12-12T00:00:00.000Z'),
      billingCycle: '2026-12',
    }
    const { service } = createService({
      queryRiskExposure: vi.fn().mockResolvedValue([
        {
          ...baseRow,
          riskProfileId: '77777777-7777-4777-8777-777777777771',
          userId: healthyUser,
          trustScore: 90,
          riskTier: 'LOW',
          probabilityOfDefault: '0.0200',
          consecutiveNegativeCycles: 0,
          overdraftSuspended: false,
          totalExposureAtDefault: '0.0000',
          totalExpectedLoss: '0.0000',
          totalGrossProfit: '100.0000',
          totalNetRiskAdjustedProfit: '100.0000',
        },
        {
          ...baseRow,
          riskProfileId: '77777777-7777-4777-8777-777777777772',
          userId: riskyUser,
          trustScore: 40,
          riskTier: 'HIGH',
          probabilityOfDefault: '0.2500',
          consecutiveNegativeCycles: 2,
          overdraftSuspended: true,
          totalExposureAtDefault: '400.0000',
          totalExpectedLoss: '75.0000',
          totalGrossProfit: '40.0000',
          totalNetRiskAdjustedProfit: '-35.0000',
        },
      ]),
    })

    const jsonRes = await service.generateRiskExposure({
      negativeNrpOnly: false,
      format: 'json',
      actor: ACTOR,
    })
    expect(jsonRes).toMatchObject({
      format: 'json',
      payload: {
        portfolio: { totalCustomers: 2 },
        flaggedProfiles: [expect.objectContaining({ userId: riskyUser })],
      },
    })

    const csvRes = await service.generateRiskExposure({
      negativeNrpOnly: false,
      format: 'csv',
      actor: ACTOR,
    })
    expect(csvRes.format).toBe('csv')
    const csvText = (csvRes as Extract<typeof csvRes, { format: 'csv' }>).document.buffer.toString(
      'utf8',
    )
    expect(csvText).toContain(healthyUser)
    expect(csvText).toContain(riskyUser)
  })

  it('filters risk exposure by single tier, picks latest billingCycle with UTC fallback, and exports PDF', async () => {
    const { service } = createService({
      queryRiskExposure: vi
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          {
            riskProfileId: '11111111-1111-4111-8111-111111111111',
            userId: '22222222-2222-4222-8222-222222222222',
            trustScore: 45,
            riskTier: 'HIGH',
            kycScore: 20,
            creditScore: 15,
            tenureScore: 10,
            penaltyFlags: 1,
            probabilityOfDefault: '0.2500',
            lossGivenDefault: '0.7500',
            consecutiveNegativeCycles: 1,
            overdraftSuspended: false,
            lastEvaluatedCycle: '2026-11',
            evaluatedAt: new Date('2026-12-12T00:00:00.000Z'),
            billingCycle: null,
            totalExposureAtDefault: '100.0000',
            totalExpectedLoss: '18.7500',
            totalGrossProfit: '5.0000',
            totalNetRiskAdjustedProfit: '-13.7500',
          },
          {
            riskProfileId: '33333333-3333-4333-8333-333333333333',
            userId: '44444444-4444-4444-8444-444444444444',
            trustScore: 30,
            riskTier: 'HIGH',
            kycScore: 10,
            creditScore: 10,
            tenureScore: 10,
            penaltyFlags: 2,
            probabilityOfDefault: '0.2500',
            lossGivenDefault: '0.7500',
            consecutiveNegativeCycles: 2,
            overdraftSuspended: true,
            lastEvaluatedCycle: '2026-12',
            evaluatedAt: new Date('2026-12-12T00:00:00.000Z'),
            billingCycle: '2026-12',
            totalExposureAtDefault: '200.0000',
            totalExpectedLoss: '37.5000',
            totalGrossProfit: '45.0000',
            totalNetRiskAdjustedProfit: '7.5000',
          },
        ]),
    })

    const emptyTierRes = await service.generateRiskExposure({
      tier: 'CRITICAL',
      negativeNrpOnly: true,
      format: 'json',
      actor: ACTOR,
    })
    expect(emptyTierRes).toMatchObject({
      format: 'json',
      payload: {
        billingCycle: '2026-12',
        cohorts: [expect.objectContaining({ riskTier: 'CRITICAL', customerCount: 0 })],
      },
    })

    const pdfTierRes = await service.generateRiskExposure({
      tier: 'HIGH',
      negativeNrpOnly: false,
      format: 'pdf',
      actor: ACTOR,
    })
    expect(pdfTierRes.format).toBe('pdf')
    const pdfRaw = (
      pdfTierRes as Extract<typeof pdfTierRes, { format: 'pdf' }>
    ).document.buffer.toString('latin1')
    expect(pdfRaw).toContain('Cohort HIGH: count=2')
  })
})

function exportedDocument(rendered: RenderedReportResult<unknown>): ExportedDocument {
  if (rendered.format === 'json') {
    throw new TypeError('expected an export, got a JSON view')
  }
  return rendered.document
}

function appended(append: ReturnType<typeof createService>['append']): OutboxMessage {
  expect(append).toHaveBeenCalledTimes(1)
  const call = append.mock.calls[0]
  expect(call?.[0]).toBe(TX)
  expect(call?.[1]).toHaveLength(1)
  const message = call?.[1][0]
  if (message === undefined) {
    throw new TypeError('no message appended')
  }
  return message
}

describe('admin reports service audit trail (DR-4, SR-4.2, UC-09)', () => {
  const RANGE = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z' } as const

  it('appends admin.report_generated for a JSON financial summary in one admin unit of work', async () => {
    const { service, uow, append } = createService()

    await service.generateFinancialSummary({ ...RANGE, format: 'json', actor: ACTOR })

    expect(uow.run).toHaveBeenCalledTimes(1)
    expect(appended(append)).toEqual({
      eventId: EVENT_ID,
      eventType: 'admin.report_generated',
      aggregateType: 'admin_report',
      aggregateId: EVENT_ID,
      audit: {
        actorId: ACTOR.actorId,
        role: Role.ADMIN_AUDITOR,
        accountId: null,
        action: 'admin.report_generated',
        resourceType: 'admin_report',
        resourceId: null,
        amount: null,
        outcome: 'SUCCESS',
        reasonCode: null,
        requestId: 'req_report_01',
        occurredAt: '2026-12-12T12:00:00.000Z',
      },
      data: { reportType: 'FINANCIAL_SUMMARY', format: 'json', filters: RANGE },
    })
  })

  it.each(['csv', 'pdf'] as const)(
    'appends admin.report_exported with the document SHA-256 for a %s financial summary',
    async (format) => {
      const { service, append } = createService()

      const rendered = await service.generateFinancialSummary({ ...RANGE, format, actor: ACTOR })

      const message = appended(append)
      expect(message.eventType).toBe('admin.report_exported')
      expect(message.audit.action).toBe('admin.report_exported')
      expect(message.data).toEqual({
        reportType: 'FINANCIAL_SUMMARY',
        format,
        filters: RANGE,
        contentSha256: exportedDocument(rendered).sha256Hex,
      })
    },
  )

  it('audits the security audit report with only its validated filters and never the cursor', async () => {
    const auditId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const cursor = Buffer.from(
      JSON.stringify({ occurredAt: '2026-12-11T10:00:00.000Z', auditId }),
      'utf8',
    ).toString('base64url')
    const { service, append } = createService()

    await service.generateSecurityAudit({
      ...RANGE,
      action: 'payment.completed',
      outcome: 'SUCCESS',
      amlOnly: true,
      cursor,
      pageSize: 10,
      format: 'json',
      actor: ACTOR,
    })

    const message = appended(append)
    expect(message.data).toEqual({
      reportType: 'SECURITY_AUDIT',
      format: 'json',
      filters: {
        ...RANGE,
        action: 'payment.completed',
        outcome: 'SUCCESS',
        amlOnly: true,
        pageSize: 10,
        paged: true,
      },
    })
    expect(JSON.stringify(message)).not.toContain(cursor)
  })

  it('omits unset optional security audit filters and records the effective export row cap, not the requested page size', async () => {
    const { service, append } = createService()

    const rendered = await service.generateSecurityAudit({
      ...RANGE,
      amlOnly: false,
      pageSize: 20,
      format: 'pdf',
      actor: ACTOR,
    })

    const message = appended(append)
    expect(message.eventType).toBe('admin.report_exported')
    expect(message.data).toEqual({
      reportType: 'SECURITY_AUDIT',
      format: 'pdf',
      filters: { ...RANGE, amlOnly: false, pageSize: 5000, paged: false },
      contentSha256: exportedDocument(rendered).sha256Hex,
    })
  })

  it('records the requested page size and paged=true for a cursor-paged export, and the requested size for a first JSON page', async () => {
    const cursor = Buffer.from(
      JSON.stringify({
        occurredAt: '2026-12-11T10:00:00.000Z',
        auditId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      }),
      'utf8',
    ).toString('base64url')
    const pagedExport = createService()
    const firstJsonPage = createService()

    await pagedExport.service.generateSecurityAudit({
      ...RANGE,
      amlOnly: false,
      cursor,
      pageSize: 10,
      format: 'csv',
      actor: ACTOR,
    })
    await firstJsonPage.service.generateSecurityAudit({
      ...RANGE,
      amlOnly: false,
      pageSize: 10,
      format: 'json',
      actor: ACTOR,
    })

    expect(appended(pagedExport.append).data).toMatchObject({
      filters: { ...RANGE, amlOnly: false, pageSize: 10, paged: true },
    })
    expect(appended(firstJsonPage.append).data['filters']).toEqual({
      ...RANGE,
      amlOnly: false,
      pageSize: 10,
      paged: false,
    })
  })

  it('records the same effective page size that the repository query used', async () => {
    const { service, repo, append } = createService()

    await service.generateSecurityAudit({
      ...RANGE,
      amlOnly: false,
      pageSize: 20,
      format: 'pdf',
      actor: ACTOR,
    })

    expect(repo.querySecurityAudit).toHaveBeenCalledWith(
      expect.objectContaining({ pageSize: 5000 }),
    )
    expect(appended(append).data['filters']).toMatchObject({ pageSize: 5000 })
  })

  it('audits the risk exposure report with its tier and negative NRP filters', async () => {
    const { service, append } = createService()

    await service.generateRiskExposure({
      tier: 'HIGH',
      negativeNrpOnly: true,
      format: 'json',
      actor: ACTOR,
    })
    expect(appended(append).data).toEqual({
      reportType: 'RISK_EXPOSURE',
      format: 'json',
      filters: { tier: 'HIGH', negativeNrpOnly: true },
    })

    const second = createService()
    await second.service.generateRiskExposure({
      negativeNrpOnly: false,
      format: 'csv',
      actor: ACTOR,
    })
    const exported = appended(second.append)
    expect(exported.eventType).toBe('admin.report_exported')
    expect(exported.data).toMatchObject({
      reportType: 'RISK_EXPOSURE',
      format: 'csv',
      filters: { negativeNrpOnly: false },
      contentSha256: expect.stringMatching(/^[0-9a-f]{64}$/u),
    })
  })

  it('does not release the rendered report until the audit append has completed', async () => {
    const gate = Promise.withResolvers<void>()
    const { service, append } = createService({}, () => gate.promise)
    let settled = false

    const pending = service
      .generateFinancialSummary({ ...RANGE, format: 'csv', actor: ACTOR })
      .then((rendered) => {
        settled = true
        return rendered
      })
    await vi.waitFor(() => {
      expect(append).toHaveBeenCalledTimes(1)
    })
    await Promise.resolve()
    expect(settled).toBe(false)

    gate.resolve()
    await expect(pending).resolves.toMatchObject({ format: 'csv' })
    expect(settled).toBe(true)
  })

  it('writes no audit row when the date range is invalid', async () => {
    const { service, uow, append } = createService()

    await expect(
      service.generateFinancialSummary({
        from: '2026-12-10T00:00:00.000Z',
        to: '2026-12-01T00:00:00.000Z',
        format: 'json',
        actor: ACTOR,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_DATE_RANGE }))
    await expect(
      service.generateSecurityAudit({
        from: '2026-12-10T00:00:00.000Z',
        to: '2026-12-01T00:00:00.000Z',
        amlOnly: false,
        pageSize: 20,
        format: 'csv',
        actor: ACTOR,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_DATE_RANGE }))

    expect(uow.run).not.toHaveBeenCalled()
    expect(append).not.toHaveBeenCalled()
  })

  it('writes no audit row when the cursor is malformed or the repository read fails', async () => {
    const failing = createService({
      queryRiskExposure: vi.fn().mockRejectedValue(new Error('reporting pool down')),
    })

    await expect(
      failing.service.generateSecurityAudit({
        ...RANGE,
        amlOnly: false,
        cursor: 'not-valid-base64-json',
        pageSize: 20,
        format: 'json',
        actor: ACTOR,
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_VALIDATION_FAILED }))
    await expect(
      failing.service.generateRiskExposure({
        negativeNrpOnly: false,
        format: 'json',
        actor: ACTOR,
      }),
    ).rejects.toThrowError('reporting pool down')

    expect(failing.append).not.toHaveBeenCalled()
  })

  it('fails closed: an audit append failure rejects the call and releases no report', async () => {
    const failure = new Error('outbox insert failed')
    const { service } = createService({}, async () => {
      throw failure
    })

    await expect(
      service.generateFinancialSummary({ ...RANGE, format: 'json', actor: ACTOR }),
    ).rejects.toBe(failure)
    await expect(
      service.generateSecurityAudit({
        ...RANGE,
        amlOnly: false,
        pageSize: 20,
        format: 'csv',
        actor: ACTOR,
      }),
    ).rejects.toBe(failure)
    await expect(
      service.generateRiskExposure({ negativeNrpOnly: false, format: 'pdf', actor: ACTOR }),
    ).rejects.toBe(failure)
  })
})
