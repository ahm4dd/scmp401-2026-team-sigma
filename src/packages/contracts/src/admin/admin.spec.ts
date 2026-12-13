import { describe, expect, it } from 'vitest'

import {
  accountStateTransitionResponseSchema,
  adminAccountLookupQuerySchema,
  adminAccountLookupResponseSchema,
  financialSummaryReportQuerySchema,
  financialSummaryReportResponseSchema,
  freezeAccountRequestSchema,
  riskExposureReportQuerySchema,
  riskExposureReportResponseSchema,
  securityAuditReportQuerySchema,
  securityAuditReportResponseSchema,
  unfreezeAccountRequestSchema,
} from './index.js'

const ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const ACTOR_ID = '33333333-3333-4333-8333-333333333333'
const USER_ID = '22222222-2222-4222-8222-222222222222'
const PROFILE_ID = 'bb0e8400-e29b-41d4-a716-446655440006'
const EVENT_ID = 'cc0e8400-e29b-41d4-a716-446655440007'
const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)

describe('admin contract schemas', () => {
  describe('freeze and unfreeze schemas', () => {
    it('validates freeze/unfreeze requests and transition response', () => {
      expect(
        freezeAccountRequestSchema.safeParse({
          reasonCode: 'FRAUD_SUSPECTED',
          notes: 'High-velocity transfers detected.',
        }).success,
      ).toBe(true)

      expect(
        unfreezeAccountRequestSchema.safeParse({
          reasonCode: 'COMPLIANCE_CLEARED',
          complianceReference: 'COMP-2026-99142',
        }).success,
      ).toBe(true)

      expect(
        freezeAccountRequestSchema.safeParse({
          reasonCode: 'FRAUD_SUSPECTED',
          force: true,
        }).success,
      ).toBe(false)

      expect(
        accountStateTransitionResponseSchema.safeParse({
          accountId: ACCOUNT_ID,
          accountNumber: 'SIGMA-000001',
          previousStatus: 'ACTIVE',
          accountStatus: 'FROZEN',
          reasonCode: 'FRAUD_SUSPECTED',
          version: 5,
          sessionsRevoked: true,
          actorId: ACTOR_ID,
          updatedAt: '2026-12-10T18:40:00.000Z',
        }).success,
      ).toBe(true)
    })
  })

  describe('report query schemas', () => {
    it('applies defaults and rejects invalid formats or unknown keys', () => {
      const finQuery = financialSummaryReportQuerySchema.parse({
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-10T23:59:59.999Z',
      })
      expect(finQuery.format).toBe('json')

      expect(
        financialSummaryReportQuerySchema.safeParse({
          from: '2026-12-01T00:00:00.000Z',
          to: '2026-12-10T23:59:59.999Z',
          format: 'xlsx',
        }).success,
      ).toBe(false)

      const auditQuery = securityAuditReportQuerySchema.parse({
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-10T23:59:59.999Z',
      })
      expect(auditQuery.amlOnly).toBe(false)
      expect(auditQuery.pageSize).toBe(20)

      const riskQuery = riskExposureReportQuerySchema.parse({ tier: 'HIGH' })
      expect(riskQuery.negativeNrpOnly).toBe(false)
      expect(riskExposureReportQuerySchema.safeParse({ tier: 'ULTRA' }).success).toBe(false)
      expect(riskExposureReportQuerySchema.safeParse({ unexpected: true }).success).toBe(false)
    })

    it('parses amlOnly and negativeNrpOnly query boolean strings strictly without Boolean("false") coercion bug', () => {
      const dateRange = {
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-10T23:59:59.999Z',
      }

      expect(securityAuditReportQuerySchema.parse({ ...dateRange, amlOnly: 'false' }).amlOnly).toBe(
        false,
      )
      expect(securityAuditReportQuerySchema.parse({ ...dateRange, amlOnly: 'FALSE' }).amlOnly).toBe(
        false,
      )
      expect(securityAuditReportQuerySchema.parse({ ...dateRange, amlOnly: 'true' }).amlOnly).toBe(
        true,
      )
      expect(securityAuditReportQuerySchema.parse({ ...dateRange, amlOnly: false }).amlOnly).toBe(
        false,
      )
      expect(
        securityAuditReportQuerySchema.parse({ ...dateRange, amlOnly: undefined }).amlOnly,
      ).toBe(false)

      expect(
        riskExposureReportQuerySchema.parse({ negativeNrpOnly: 'false' }).negativeNrpOnly,
      ).toBe(false)
      expect(
        riskExposureReportQuerySchema.parse({ negativeNrpOnly: 'FALSE' }).negativeNrpOnly,
      ).toBe(false)
      expect(riskExposureReportQuerySchema.parse({ negativeNrpOnly: 'true' }).negativeNrpOnly).toBe(
        true,
      )
      expect(riskExposureReportQuerySchema.parse({ negativeNrpOnly: false }).negativeNrpOnly).toBe(
        false,
      )
      expect(
        riskExposureReportQuerySchema.parse({ negativeNrpOnly: undefined }).negativeNrpOnly,
      ).toBe(false)

      for (const invalid of ['yes', '0', 'abc', '']) {
        expect(
          securityAuditReportQuerySchema.safeParse({ ...dateRange, amlOnly: invalid }).success,
        ).toBe(false)
        expect(riskExposureReportQuerySchema.safeParse({ negativeNrpOnly: invalid }).success).toBe(
          false,
        )
      }
    })
  })

  describe('report response schemas', () => {
    it('validates financial summary, security audit, and risk exposure JSON payloads', () => {
      expect(
        financialSummaryReportResponseSchema.safeParse({
          reportType: 'FINANCIAL_SUMMARY',
          generatedAt: '2026-12-10T18:45:00.000Z',
          from: '2026-12-01T00:00:00.000Z',
          to: '2026-12-10T23:59:59.999Z',
          currency: 'USD',
          totals: {
            deposits: { count: 15, volume: '32500.0000' },
            withdrawals: { count: 9, volume: '4200.0000' },
            transfers: { count: 24, volume: '18900.0000' },
            payments: { count: 11, volume: '2150.5000', feeVolume: '11.0000' },
            failedTransactions: { count: 3, volume: '1400.0000' },
            amlFlaggedCount: 1,
          },
        }).success,
      ).toBe(true)

      expect(
        securityAuditReportResponseSchema.safeParse({
          reportType: 'SECURITY_AUDIT',
          generatedAt: '2026-12-10T18:45:00.000Z',
          from: '2026-12-01T00:00:00.000Z',
          to: '2026-12-10T23:59:59.999Z',
          summary: {
            totalEvents: 1,
            lockoutCount: 0,
            recoveryResetCount: 0,
            amlFlagCount: 1,
            unauthorizedAccessCount: 0,
          },
          entries: {
            object: 'list',
            data: [
              {
                eventId: EVENT_ID,
                timestamp: '2026-12-10T18:30:00.000Z',
                actorId: USER_ID,
                role: 'CUSTOMER',
                accountId: ACCOUNT_ID,
                action: 'deposit.aml_flagged',
                resourceType: 'deposit',
                resourceId: EVENT_ID,
                amount: '12500.0000',
                outcome: 'SUCCESS',
                reasonCode: null,
                requestId: 'req_01JFD0K4X7Z9Q2M8N5P3R6T1V0',
                prevHash: HASH_A,
                entryHash: HASH_B,
              },
            ],
            nextCursor: null,
            hasMore: false,
          },
        }).success,
      ).toBe(true)

      expect(
        riskExposureReportResponseSchema.safeParse({
          reportType: 'RISK_EXPOSURE',
          generatedAt: '2026-12-10T18:45:00.000Z',
          billingCycle: '2026-12',
          currency: 'USD',
          portfolio: {
            totalCustomers: 2,
            totalExposureAtDefault: '400.0000',
            totalExpectedLoss: '75.0000',
            totalGrossProfit: '40.0000',
            totalNetRiskAdjustedProfit: '-35.0000',
            overdraftSuspendedCount: 1,
          },
          cohorts: [
            {
              riskTier: 'HIGH',
              customerCount: 1,
              probabilityOfDefault: '0.2500',
              lossGivenDefault: '0.7500',
              totalExposureAtDefault: '400.0000',
              totalExpectedLoss: '75.0000',
              totalGrossProfit: '40.0000',
              totalNetRiskAdjustedProfit: '-35.0000',
              negativeNrpAccountCount: 1,
            },
          ],
          flaggedProfiles: [
            {
              riskProfileId: PROFILE_ID,
              userId: USER_ID,
              trustScore: 42,
              riskTier: 'HIGH',
              kycScore: 25,
              creditScore: 15,
              tenureScore: 12,
              penaltyFlags: 10,
              probabilityOfDefault: '0.2500',
              exposureAtDefault: '400.0000',
              lossGivenDefault: '0.7500',
              expectedLoss: '75.0000',
              grossProfit: '40.0000',
              netRiskAdjustedProfit: '-35.0000',
              consecutiveNegativeCycles: 2,
              overdraftSuspended: true,
              evaluatedAt: '2026-12-10T18:40:00.000Z',
            },
          ],
        }).success,
      ).toBe(true)
    })
  })

  describe('admin account lookup schemas', () => {
    it('enforces exact-match XOR between accountNumber and userId', () => {
      expect(
        adminAccountLookupQuerySchema.safeParse({ accountNumber: 'SIGMA-000001' }).success,
      ).toBe(true)
      expect(adminAccountLookupQuerySchema.safeParse({ userId: USER_ID }).success).toBe(true)

      expect(adminAccountLookupQuerySchema.safeParse({}).success).toBe(false)
      expect(
        adminAccountLookupQuerySchema.safeParse({
          accountNumber: 'SIGMA-000001',
          userId: USER_ID,
        }).success,
      ).toBe(false)
      expect(adminAccountLookupQuerySchema.safeParse({ accountNumber: 'SIGMA' }).success).toBe(
        false,
      )
      expect(
        adminAccountLookupQuerySchema.safeParse({ userId: USER_ID, email: 'alice@sigma.local' })
          .success,
      ).toBe(false)

      expect(
        adminAccountLookupResponseSchema.safeParse({
          object: 'list',
          data: [
            {
              accountId: ACCOUNT_ID,
              accountNumber: 'SIGMA-000001',
              userId: USER_ID,
              accountType: 'CURRENT',
              accountStatus: 'ACTIVE',
              currency: 'USD',
              balance: '1250.0000',
              availableBalance: '1750.0000',
              overdraftLimit: '500.0000',
              minBalanceFloor: '0.0000',
              interestRate: '0.0000',
              trustTier: 'LOW',
              version: 4,
              createdAt: '2026-12-01T10:00:00.000Z',
              updatedAt: '2026-12-10T18:00:00.000Z',
            },
          ],
          total: 1,
        }).success,
      ).toBe(true)
    })
  })
})
