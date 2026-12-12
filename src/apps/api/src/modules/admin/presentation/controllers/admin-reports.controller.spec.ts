import { StreamableFile } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'

import { AdminReportsController } from '@/modules/admin/presentation/controllers/admin-reports.controller.js'

import type { AdminReportsService } from '@/modules/admin/application/services/admin-reports.service.js'
import type { Response } from 'express'

const FINANCIAL_JSON = {
  reportType: 'FINANCIAL_SUMMARY' as const,
  generatedAt: '2026-12-12T12:00:00.000Z',
  from: '2026-12-01T00:00:00.000Z',
  to: '2026-12-12T00:00:00.000Z',
  currency: 'USD' as const,
  totals: {
    deposits: { count: 1, volume: '100.0000' },
    withdrawals: { count: 0, volume: '0.0000' },
    transfers: { count: 0, volume: '0.0000' },
    payments: { count: 1, volume: '50.0000', feeVolume: '1.5000' },
    failedTransactions: { count: 0, volume: '0.0000' },
    amlFlaggedCount: 0,
  },
}

const SECURITY_JSON = {
  reportType: 'SECURITY_AUDIT' as const,
  generatedAt: '2026-12-12T12:00:00.000Z',
  from: '2026-12-01T00:00:00.000Z',
  to: '2026-12-12T00:00:00.000Z',
  summary: {
    totalEvents: 0,
    lockoutCount: 0,
    recoveryResetCount: 0,
    amlFlagCount: 0,
    unauthorizedAccessCount: 0,
  },
  entries: {
    object: 'list' as const,
    data: [],
    nextCursor: null,
    hasMore: false,
  },
}

const RISK_JSON = {
  reportType: 'RISK_EXPOSURE' as const,
  generatedAt: '2026-12-12T12:00:00.000Z',
  billingCycle: '2026-12',
  currency: 'USD' as const,
  portfolio: {
    totalCustomers: 0,
    totalExposureAtDefault: '0.0000',
    totalExpectedLoss: '0.0000',
    totalGrossProfit: '0.0000',
    totalNetRiskAdjustedProfit: '0.0000',
    overdraftSuspendedCount: 0,
  },
  cohorts: [],
  flaggedProfiles: [],
}

describe('admin reports controller', () => {
  it('validates and returns JSON for all 3 report routes and sets Cache-Control: no-store', async () => {
    const generateFinancialSummary = vi
      .fn()
      .mockResolvedValue({ format: 'json', payload: FINANCIAL_JSON })
    const generateSecurityAudit = vi
      .fn()
      .mockResolvedValue({ format: 'json', payload: SECURITY_JSON })
    const generateRiskExposure = vi.fn().mockResolvedValue({ format: 'json', payload: RISK_JSON })

    const controller = new AdminReportsController({
      generateFinancialSummary,
      generateSecurityAudit,
      generateRiskExposure,
    } as unknown as AdminReportsService)

    const setHeader = vi.fn()
    const res = { setHeader } as unknown as Response

    const fin = await controller.getFinancialSummaryReport(
      { from: '2026-12-01T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z', format: 'json' },
      res,
    )
    expect(fin).toEqual(FINANCIAL_JSON)

    const sec = await controller.getSecurityAuditReport(
      {
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-12T00:00:00.000Z',
        action: 'payment.completed',
        outcome: 'SUCCESS',
        amlOnly: true,
        cursor: 'cur_1',
        pageSize: 10,
        format: 'json',
      },
      res,
    )
    expect(sec).toEqual(SECURITY_JSON)

    const risk = await controller.getRiskExposureReport(
      { tier: 'HIGH', negativeNrpOnly: true, format: 'json' },
      res,
    )
    expect(risk).toEqual(RISK_JSON)
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store')
  })

  it('streams binary PDF and CSV exports with Content-Disposition and X-Content-SHA256 headers', async () => {
    const csvBuf = Buffer.from('a,b\r\n1,2\r\n', 'utf8')
    const pdfBuf = Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1')
    const shaHex = 'a'.repeat(64)

    const controller = new AdminReportsController({
      generateFinancialSummary: vi.fn().mockResolvedValue({
        format: 'csv',
        contentType: 'text/csv; charset=utf-8',
        filename: 'financial-summary.csv',
        document: { buffer: csvBuf, sha256Hex: shaHex },
      }),
      generateSecurityAudit: vi.fn().mockResolvedValue({
        format: 'pdf',
        contentType: 'application/pdf',
        filename: 'security-audit.pdf',
        document: { buffer: pdfBuf, sha256Hex: shaHex },
      }),
      generateRiskExposure: vi.fn().mockResolvedValue({
        format: 'pdf',
        contentType: 'application/pdf',
        filename: 'risk-exposure.pdf',
        document: { buffer: pdfBuf, sha256Hex: shaHex },
      }),
    } as unknown as AdminReportsService)

    const setHeader = vi.fn()
    const res = { setHeader } as unknown as Response

    const csvStream = await controller.getFinancialSummaryReport(
      { from: '2026-12-01T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z', format: 'csv' },
      res,
    )
    expect(csvStream).toBeInstanceOf(StreamableFile)
    expect(setHeader).toHaveBeenCalledWith(
      'Content-Disposition',
      'attachment; filename="financial-summary.csv"',
    )
    expect(setHeader).toHaveBeenCalledWith('X-Content-SHA256', shaHex)

    const secPdf = await controller.getSecurityAuditReport(
      {
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-12T00:00:00.000Z',
        amlOnly: false,
        pageSize: 20,
        format: 'pdf',
      },
      res,
    )
    expect(secPdf).toBeInstanceOf(StreamableFile)

    const riskPdf = await controller.getRiskExposureReport(
      { negativeNrpOnly: false, format: 'pdf' },
      res,
    )
    expect(riskPdf).toBeInstanceOf(StreamableFile)
  })
})
