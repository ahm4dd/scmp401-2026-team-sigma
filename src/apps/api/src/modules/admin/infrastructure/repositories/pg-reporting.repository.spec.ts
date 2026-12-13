import { describe, expect, it, vi } from 'vitest'

import { PgReportingRepository } from '@/modules/admin/infrastructure/repositories/pg-reporting.repository.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Pool } from 'pg'

const FROM = new Date('2026-12-01T00:00:00.000Z')
const TO = new Date('2026-12-12T00:00:00.000Z')
const AUDIT_ID_1 = '11111111-1111-4111-8111-111111111111'
const EVENT_ID_1 = '22222222-2222-4222-8222-222222222222'
const PROFILE_ID = '33333333-3333-4333-8333-333333333333'
const USER_ID = '44444444-4444-4444-8444-444444444444'

describe('pg reporting repository (sigma_reporting pool)', () => {
  it('throws 500 ERR_INTERNAL when reportingPool is null', async () => {
    const repo = new PgReportingRepository(null)

    await expect(repo.queryFinancialSummary(FROM, TO)).rejects.toMatchObject({
      code: ErrorCode.ERR_INTERNAL,
    })
    await expect(
      repo.querySecurityAudit({ from: FROM, to: TO, amlOnly: false, pageSize: 20 }),
    ).rejects.toMatchObject({ code: ErrorCode.ERR_INTERNAL })
    await expect(repo.queryRiskExposure({ negativeNrpOnly: false })).rejects.toMatchObject({
      code: ErrorCode.ERR_INTERNAL,
    })
  })

  it('queries v_financial_summary with parameterized UTC date range and parses counts', async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [
        {
          reportDate: '2026-12-10',
          transactionType: 'DEPOSIT',
          status: 'COMPLETED',
          currency: 'USD',
          txCount: '4',
          totalAmount: '500.0000',
          totalFeeAmount: '0.0000',
          amlFlaggedCount: '1',
        },
      ],
    })
    const repo = new PgReportingRepository({ query } as unknown as Pool)

    const rows = await repo.queryFinancialSummary(FROM, TO)
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('ledger_schema.v_financial_summary'),
      [FROM.toISOString(), TO.toISOString()],
    )
    expect(rows).toEqual([
      {
        reportDate: '2026-12-10',
        transactionType: 'DEPOSIT',
        status: 'COMPLETED',
        currency: 'USD',
        txCount: 4,
        totalAmount: '500.0000',
        totalFeeAmount: '0.0000',
        amlFlaggedCount: 1,
      },
    ])
  })

  it('queries v_security_audit with optional filters, cursor keyset pagination, and hasMore detection', async () => {
    const tRow1 = '2026-12-12T10:00:00.000Z'
    const tRow2 = new Date('2026-12-12T09:00:00.000Z')
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            totalEvents: 5,
            lockoutCount: 1,
            recoveryResetCount: 1,
            amlFlagCount: 1,
            unauthorizedAccessCount: 1,
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            auditId: AUDIT_ID_1,
            eventId: EVENT_ID_1,
            occurredAt: tRow1,
            actorId: USER_ID,
            role: 'CUSTOMER',
            accountId: null,
            action: 'payment.completed',
            resourceType: 'payment',
            resourceId: EVENT_ID_1,
            amount: '100.0000',
            outcome: 'SUCCESS',
            reasonCode: null,
            requestId: 'req_1',
            prevHash: 'a'.repeat(64),
            entryHash: 'b'.repeat(64),
          },
          {
            auditId: '99999999-9999-4999-8999-999999999999',
            eventId: '88888888-8888-4888-8888-888888888888',
            occurredAt: tRow2,
            actorId: null,
            role: null,
            accountId: null,
            action: 'payment.completed',
            resourceType: null,
            resourceId: null,
            amount: null,
            outcome: 'SUCCESS',
            reasonCode: null,
            requestId: 'req_2',
            prevHash: 'b'.repeat(64),
            entryHash: 'c'.repeat(64),
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })

    const repo = new PgReportingRepository({ query } as unknown as Pool)
    const filtered = await repo.querySecurityAudit({
      from: FROM,
      to: TO,
      action: 'payment.completed',
      outcome: 'SUCCESS',
      amlOnly: true,
      cursor: { occurredAt: new Date('2026-12-12T11:00:00.000Z'), auditId: AUDIT_ID_1 },
      pageSize: 1,
    })

    expect(filtered.hasMore).toBe(true)
    expect(filtered.rows).toHaveLength(1)
    expect(filtered.rows[0]?.occurredAt).toEqual(new Date(tRow1))
    expect(filtered.summary.totalEvents).toBe(5)

    // Unfiltered empty fallback uses zeroed summary defaults
    const empty = await repo.querySecurityAudit({
      from: FROM,
      to: TO,
      amlOnly: false,
      pageSize: 20,
    })
    expect(empty.hasMore).toBe(false)
    expect(empty.summary).toEqual({
      totalEvents: 0,
      lockoutCount: 0,
      recoveryResetCount: 0,
      amlFlagCount: 0,
      unauthorizedAccessCount: 0,
    })
  })

  it('queries v_risk_exposure with optional tier/negativeNrpOnly filters and normalizes evaluatedAt', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({
        rows: [
          {
            riskProfileId: PROFILE_ID,
            userId: USER_ID,
            trustScore: 40,
            riskTier: 'HIGH',
            kycScore: 20,
            creditScore: 10,
            tenureScore: 10,
            penaltyFlags: 5,
            probabilityOfDefault: '0.2500',
            lossGivenDefault: '0.7500',
            consecutiveNegativeCycles: 2,
            overdraftSuspended: true,
            lastEvaluatedCycle: '2026-12',
            evaluatedAt: '2026-12-12T00:00:00.000Z',
            billingCycle: '2026-12',
            totalExposureAtDefault: '500.0000',
            totalExpectedLoss: '93.7500',
            totalGrossProfit: '30.0000',
            totalNetRiskAdjustedProfit: '-63.7500',
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            riskProfileId: PROFILE_ID,
            userId: USER_ID,
            trustScore: 80,
            riskTier: 'LOW',
            kycScore: 40,
            creditScore: 30,
            tenureScore: 10,
            penaltyFlags: 0,
            probabilityOfDefault: '0.0200',
            lossGivenDefault: '0.7500',
            consecutiveNegativeCycles: 0,
            overdraftSuspended: false,
            lastEvaluatedCycle: '2026-12',
            evaluatedAt: new Date('2026-12-12T00:00:00.000Z'),
            billingCycle: null,
            totalExposureAtDefault: '0.0000',
            totalExpectedLoss: '0.0000',
            totalGrossProfit: '10.0000',
            totalNetRiskAdjustedProfit: '10.0000',
          },
        ],
      })

    const repo = new PgReportingRepository({ query } as unknown as Pool)
    const filtered = await repo.queryRiskExposure({ tier: 'HIGH', negativeNrpOnly: true })
    expect(filtered[0]?.evaluatedAt).toEqual(new Date('2026-12-12T00:00:00.000Z'))
    expect(query).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('risk_tier = $1 AND total_net_risk_adjusted_profit < 0'),
      ['HIGH'],
    )

    const unfiltered = await repo.queryRiskExposure({ negativeNrpOnly: false })
    expect(unfiltered[0]?.billingCycle).toBeNull()
    expect(query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('FROM risk_schema.v_risk_exposure'),
      [],
    )
  })

  it('includes live auth.* lockout/recovery actions in security-audit summary SQL and maps DB errors', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error('fin boom'))
      .mockRejectedValueOnce(new Error('sec boom'))
      .mockRejectedValueOnce(new Error('risk boom'))
    const repo = new PgReportingRepository({ query } as unknown as Pool)

    await repo.querySecurityAudit({ from: FROM, to: TO, amlOnly: false, pageSize: 20 })
    const summarySql = String(query.mock.calls[0]?.[0] ?? '')
    expect(summarySql).toContain("action = 'auth.account_locked'")
    expect(summarySql).toContain("'auth.password_reset_completed'")
    expect(summarySql).toContain("'auth.mfa_recovery_completed'")

    await expect(repo.queryFinancialSummary(FROM, TO)).rejects.toMatchObject({
      code: ErrorCode.ERR_TX_ROLLBACK,
    })
    await expect(
      repo.querySecurityAudit({ from: FROM, to: TO, amlOnly: false, pageSize: 20 }),
    ).rejects.toMatchObject({
      code: ErrorCode.ERR_TX_ROLLBACK,
    })
    await expect(repo.queryRiskExposure({ negativeNrpOnly: false })).rejects.toMatchObject({
      code: ErrorCode.ERR_TX_ROLLBACK,
    })
  })
})
