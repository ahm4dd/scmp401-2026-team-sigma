import { SEEDED_USERS } from './auth.fixtures.js'
import { SEEDED_ACCOUNTS } from './banking.fixtures.js'

import type { components } from '@workspace/api-types'

type RiskExposureReportResponse = components['schemas']['RiskExposureReportResponse']
type FinancialSummaryReportResponse = components['schemas']['FinancialSummaryReportResponse']
type SecurityAuditReportResponse = components['schemas']['SecurityAuditReportResponse']
type AuditLogEntry = components['schemas']['AuditLogEntry']
type AccountStateTransitionResponse = components['schemas']['AccountStateTransitionResponse']
type UnlockAccountResponse = components['schemas']['UnlockAccountResponse']
type StaffKycReferenceResponse = components['schemas']['StaffKycReferenceResponse']
type AdminAccountLookupResponse = components['schemas']['AdminAccountLookupResponse']
type AccountResponse = components['schemas']['AccountResponse']

export const SAMPLE_EXPORT_PAYLOADS = {
  riskCsv: 'riskTier,customerCount,totalExpectedLoss\nLOW,28,60.0000\n',
  riskPdf: '%PDF-1.4 SIGMA RISK REPORT',
  financialCsv: 'category,count,volume\ndeposits,42,48250.0000\n',
  financialPdf: '%PDF-1.4 SIGMA FINANCIAL SUMMARY',
  auditCsv: 'eventId,action,outcome\naa111111,account.frozen,SUCCESS\n',
  auditPdf: '%PDF-1.4 SIGMA SECURITY AUDIT',
} as const

export const SAMPLE_EXPORT_SHA256 = {
  riskCsv: 'fb2c48e2cdcf4452f84cb9851329c95f0aebfd05c20d2c2f0f11477a043e8d47',
  riskPdf: '5db3d0125ec739b82d6aa5507f11872fc422e2851b5f5141125b907fd4e7f51d',
  financialCsv: '0d2bcbde8732cd50dd211f00b63c0adec67c6aa98dedadb2bb55adc52ee653b1',
  financialPdf: 'f09a9b118cd031d420cc5b91c41f201d53fb3e02ebd827d5a5b34b6a82967eca',
  auditCsv: '41bc0dca915ae68590625ec669673e23c505211f7b18aa478bfe03ef8762d394',
  auditPdf: 'd2ce4a02c0b734a5f81eb61d19ecc3dd5db1883807a10eebe87d633463c15ca8',
} as const

export const SAMPLE_PREV_HASH = '0000000000000000000000000000000000000000000000000000000000000000'
export const SAMPLE_ENTRY_HASH_1 =
  '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
export const SAMPLE_ENTRY_HASH_2 =
  '4e07408562bedb8b60ce05c1decfe3ad16b72230967de01f640b7e4729b49fce'

export function createRiskExposureReportResponse(
  overrides?: Partial<RiskExposureReportResponse>,
): RiskExposureReportResponse {
  return {
    reportType: 'RISK_EXPOSURE',
    generatedAt: '2026-12-12T18:00:00.000Z',
    billingCycle: '2026-12',
    currency: 'USD',
    portfolio: {
      totalCustomers: 42,
      totalExposureAtDefault: '14250.0000',
      totalExpectedLoss: '1875.5000',
      totalGrossProfit: '6420.0000',
      totalNetRiskAdjustedProfit: '4544.5000',
      overdraftSuspendedCount: 2,
    },
    cohorts: [
      {
        riskTier: 'LOW',
        customerCount: 28,
        probabilityOfDefault: '0.0200',
        lossGivenDefault: '0.7500',
        totalExposureAtDefault: '4000.0000',
        totalExpectedLoss: '60.0000',
        totalGrossProfit: '3800.0000',
        totalNetRiskAdjustedProfit: '3740.0000',
        negativeNrpAccountCount: 0,
      },
      {
        riskTier: 'HIGH',
        customerCount: 10,
        probabilityOfDefault: '0.2500',
        lossGivenDefault: '0.7500',
        totalExposureAtDefault: '7250.0000',
        totalExpectedLoss: '1359.3750',
        totalGrossProfit: '2120.0000',
        totalNetRiskAdjustedProfit: '760.6250',
        negativeNrpAccountCount: 1,
      },
      {
        riskTier: 'CRITICAL',
        customerCount: 4,
        probabilityOfDefault: '0.5000',
        lossGivenDefault: '0.7500',
        totalExposureAtDefault: '3000.0000',
        totalExpectedLoss: '1125.0000',
        totalGrossProfit: '500.0000',
        totalNetRiskAdjustedProfit: '-625.0000',
        negativeNrpAccountCount: 2,
      },
    ],
    flaggedProfiles: [
      {
        riskProfileId: '770e8400-e29b-41d4-a716-446655440010',
        userId: SEEDED_USERS.bob.userId,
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
        evaluatedAt: '2026-12-12T17:45:00.000Z',
      },
      {
        riskProfileId: '770e8400-e29b-41d4-a716-446655440011',
        userId: '77777777-7777-4777-8777-777777777777',
        trustScore: 24,
        riskTier: 'CRITICAL',
        kycScore: 15,
        creditScore: 12,
        tenureScore: 12,
        penaltyFlags: 15,
        probabilityOfDefault: '0.5000',
        exposureAtDefault: '500.0000',
        lossGivenDefault: '0.7500',
        expectedLoss: '187.5000',
        grossProfit: '55.0000',
        netRiskAdjustedProfit: '-132.5000',
        consecutiveNegativeCycles: 3,
        overdraftSuspended: true,
        evaluatedAt: '2026-12-12T17:50:00.000Z',
      },
    ],
    ...overrides,
  }
}

export function createFinancialSummaryReportResponse(
  overrides?: Partial<FinancialSummaryReportResponse>,
): FinancialSummaryReportResponse {
  return {
    reportType: 'FINANCIAL_SUMMARY',
    generatedAt: '2026-12-12T18:05:00.000Z',
    from: '2026-12-01T00:00:00.000Z',
    to: '2026-12-12T23:59:59.999Z',
    currency: 'USD',
    totals: {
      deposits: { count: 42, volume: '48250.0000' },
      withdrawals: { count: 19, volume: '12400.0000' },
      transfers: { count: 27, volume: '19800.0000' },
      payments: { count: 14, volume: '6150.0000', feeVolume: '125.5000' },
      failedTransactions: { count: 3, volume: '940.0000' },
      amlFlaggedCount: 2,
    },
    ...overrides,
  }
}

export const SEEDED_AUDIT_ENTRIES_PAGE_1: readonly AuditLogEntry[] = [
  {
    eventId: 'aa111111-1111-4111-8111-111111111111',
    timestamp: '2026-12-12T17:40:00.000Z',
    actorId: SEEDED_USERS.marcus.userId,
    role: 'BANK_STAFF',
    accountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
    action: 'account.frozen',
    resourceType: 'account',
    resourceId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
    amount: null,
    outcome: 'SUCCESS',
    reasonCode: 'FRAUD_SUSPECTED',
    requestId: 'req_audit_freeze_001',
    prevHash: SAMPLE_PREV_HASH,
    entryHash: SAMPLE_ENTRY_HASH_1,
  },
  {
    eventId: 'aa222222-2222-4222-8222-222222222222',
    timestamp: '2026-12-12T16:15:00.000Z',
    actorId: SEEDED_USERS.alice.userId,
    role: 'CUSTOMER',
    accountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
    action: 'aml.flagged',
    resourceType: 'transfer',
    resourceId: '770e8400-e29b-41d4-a716-446655440002',
    amount: '10500.0000',
    outcome: 'SUCCESS',
    reasonCode: 'AML_THRESHOLD_EXCEEDED',
    requestId: 'req_audit_aml_002',
    prevHash: SAMPLE_ENTRY_HASH_1,
    entryHash: SAMPLE_ENTRY_HASH_2,
  },
]

export const SEEDED_AUDIT_ENTRIES_PAGE_2: readonly AuditLogEntry[] = [
  {
    eventId: 'aa333333-3333-4333-8333-333333333333',
    timestamp: '2026-12-11T11:05:00.000Z',
    actorId: SEEDED_USERS.bob.userId,
    role: 'CUSTOMER',
    accountId: SEEDED_ACCOUNTS.bobSavings.accountId,
    action: 'auth.account_locked',
    resourceType: 'user',
    resourceId: SEEDED_USERS.bob.userId,
    amount: null,
    outcome: 'FAILURE',
    reasonCode: 'ERR_ACCOUNT_LOCKED',
    requestId: 'req_audit_lock_003',
    prevHash: SAMPLE_ENTRY_HASH_2,
    entryHash: '6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b',
  },
]

export function createSecurityAuditReportResponse(options?: {
  readonly entries?: readonly AuditLogEntry[]
  readonly nextCursor?: string | null
  readonly hasMore?: boolean
}): SecurityAuditReportResponse {
  const entries = options?.entries ?? SEEDED_AUDIT_ENTRIES_PAGE_1
  return {
    reportType: 'SECURITY_AUDIT',
    generatedAt: '2026-12-12T18:10:00.000Z',
    from: '2026-12-01T00:00:00.000Z',
    to: '2026-12-12T23:59:59.999Z',
    summary: {
      totalEvents: 148,
      lockoutCount: 4,
      recoveryResetCount: 2,
      amlFlagCount: 3,
      unauthorizedAccessCount: 1,
    },
    entries: {
      object: 'list',
      data: [...entries],
      nextCursor: options?.nextCursor ?? null,
      hasMore: options?.hasMore ?? false,
    },
  }
}

export function createAccountStateTransitionResponse(
  overrides?: Partial<AccountStateTransitionResponse>,
): AccountStateTransitionResponse {
  return {
    accountId: SEEDED_ACCOUNTS.aliceCurrent.accountId,
    accountNumber: SEEDED_ACCOUNTS.aliceCurrent.accountNumber,
    previousStatus: 'ACTIVE',
    accountStatus: 'FROZEN',
    reasonCode: 'FRAUD_SUSPECTED',
    version: 3,
    sessionsRevoked: true,
    actorId: SEEDED_USERS.marcus.userId,
    updatedAt: '2026-12-12T18:20:00.000Z',
    ...overrides,
  }
}

export function createUnlockAccountResponse(
  overrides?: Partial<UnlockAccountResponse>,
): UnlockAccountResponse {
  return {
    userId: SEEDED_USERS.bob.userId,
    authStatus: 'ACTIVE',
    unlockedBy: SEEDED_USERS.elena.userId,
    reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
    unlockedAt: '2026-12-12T18:25:00.000Z',
    ...overrides,
  }
}

export function createStaffKycReferenceResponse(
  overrides?: Partial<StaffKycReferenceResponse>,
): StaffKycReferenceResponse {
  return {
    userId: SEEDED_USERS.bob.userId,
    staffVerificationReference: 'KYC-CLR-0123456789ABCDEF0123456789ABCDEF',
    issuedBy: SEEDED_USERS.elena.userId,
    reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
    expiresAt: '2026-12-12T18:40:00.000Z',
    ...overrides,
  }
}

export function createAdminAccountLookupResponse(
  accounts: readonly AccountResponse[] = [SEEDED_ACCOUNTS.aliceCurrent],
): AdminAccountLookupResponse {
  return {
    object: 'list',
    data: [...accounts],
    total: accounts.length,
  }
}
