import { z } from 'zod'

import { accountResponseSchema } from '@/accounts/accounts.schema.js'
import {
  accountStatusSchema,
  auditOutcomeSchema,
  reportFormatSchema,
  riskTierSchema,
  roleSchema,
} from '@/common/enums.schema.js'
import {
  accountNumberSchema,
  currencySchema,
  moneyAmountOutputSchema,
  rateDecimalOutputSchema,
  uuidV4Schema,
} from '@/common/money.schema.js'
import {
  createCursorListResponseSchema,
  createQueryBooleanSchema,
  cursorPaginationQuerySchema,
} from '@/common/pagination.schema.js'

export const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/u

export const sha256HexSchema = z
  .string()
  .regex(SHA256_HEX_REGEX, 'Hash must be a lowercase 64-character SHA-256 hex digest.')
  .meta({
    description: 'Lowercase 64-character hex-encoded SHA-256 digest (ADR 0005).',
    examples: ['e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  })

export const freezeAccountRequestSchema = z
  .strictObject({
    reasonCode: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .meta({
        description: 'Mandatory standardized compliance/fraud reason code (SR-4.4).',
        examples: ['FRAUD_SUSPECTED'],
      }),
    notes: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .meta({
        description: 'Optional investigation details recorded in the audit log.',
        examples: ['Multiple high-velocity transfer attempts flagged by risk desk.'],
      }),
  })
  .meta({
    description:
      'Administrative account freeze payload (requires If-Match strong ETag, SR-4.4, UC-10).',
  })

export const unfreezeAccountRequestSchema = z
  .strictObject({
    reasonCode: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .meta({
        description: 'Mandatory compliance clearance reason code (SR-1.5, SR-4.4).',
        examples: ['COMPLIANCE_CLEARED'],
      }),
    complianceReference: z
      .string()
      .trim()
      .min(3)
      .max(128)
      .meta({
        description: 'Documented compliance clearance ticket or dual-approval reference (SR-1.5).',
        examples: ['COMP-2026-99142'],
      }),
    approverNote: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .meta({
        description: 'Optional dual-logged approval note.',
        examples: ['Secondary reviewer confirmed customer identity and cleared fraud alert.'],
      }),
  })
  .meta({
    description:
      'Administrative account unfreeze payload (BANK_STAFF only, requires If-Match, SR-1.5/SR-4.4).',
  })

export const accountStateTransitionResponseSchema = z
  .object({
    accountId: uuidV4Schema,
    accountNumber: z.string().min(1).max(24),
    previousStatus: accountStatusSchema,
    accountStatus: accountStatusSchema,
    reasonCode: z.string(),
    version: z
      .number()
      .int()
      .min(1)
      .meta({
        description: 'Incremented optimistic-lock version mirrored in the response ETag header.',
        examples: [5],
      }),
    sessionsRevoked: z.literal(true).meta({
      description: 'Confirms active owner sessions were immediately revoked (SR-4.4).',
      examples: [true],
    }),
    actorId: uuidV4Schema.meta({
      description: 'UUID of the staff/admin actor who executed the state transition.',
      examples: ['33333333-3333-4333-8333-333333333333'],
    }),
    updatedAt: z.iso.datetime(),
  })
  .meta({
    description: 'Result of an administrative account freeze or unfreeze mutation.',
  })

export const financialSummaryReportQuerySchema = z
  .strictObject({
    from: z.iso.datetime().meta({
      description: 'Inclusive UTC ISO 8601 report start timestamp.',
      examples: ['2026-12-01T00:00:00.000Z'],
    }),
    to: z.iso.datetime().meta({
      description:
        'Inclusive UTC ISO 8601 report end timestamp (from > to returns 422 ERR_INVALID_DATE_RANGE).',
      examples: ['2026-12-10T23:59:59.999Z'],
    }),
    format: reportFormatSchema.default('json'),
  })
  .meta({
    description:
      'Query parameters for GET /api/v1/admin/reports/financial-summary (SR-4.2, UC-09).',
  })

export const activityMetricSchema = z
  .object({
    count: z
      .number()
      .int()
      .min(0)
      .meta({
        description: 'Total transaction count in the requested range.',
        examples: [42],
      }),
    volume: moneyAmountOutputSchema.meta({
      description: 'Aggregate monetary volume formatted to 4 decimal places.',
      examples: ['48250.0000'],
    }),
  })
  .meta({
    description: 'Count and exact decimal volume aggregate for a transaction category.',
  })

export const paymentActivityMetricSchema = activityMetricSchema
  .extend({
    feeVolume: moneyAmountOutputSchema.meta({
      description: 'Aggregate merchant/payment fee volume formatted to 4 decimal places.',
      examples: ['125.0000'],
    }),
  })
  .meta({
    description: 'Count, principal volume, and fee volume aggregate for payments.',
  })

export const financialSummaryReportResponseSchema = z
  .object({
    reportType: z.literal('FINANCIAL_SUMMARY'),
    generatedAt: z.iso.datetime(),
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    currency: currencySchema,
    totals: z.object({
      deposits: activityMetricSchema,
      withdrawals: activityMetricSchema,
      transfers: activityMetricSchema,
      payments: paymentActivityMetricSchema,
      failedTransactions: activityMetricSchema,
      amlFlaggedCount: z
        .number()
        .int()
        .min(0)
        .meta({
          description: 'Number of transactions >= $10,000.00 flagged for AML review (DR-3).',
          examples: [2],
        }),
    }),
  })
  .meta({
    description: 'Financial Activity Summary report JSON payload (SR-4.2, UC-09).',
  })

export const securityAuditReportQuerySchema = cursorPaginationQuerySchema
  .extend({
    from: z.iso.datetime().meta({
      description: 'Inclusive UTC ISO 8601 report start timestamp.',
      examples: ['2026-12-01T00:00:00.000Z'],
    }),
    to: z.iso.datetime().meta({
      description:
        'Inclusive UTC ISO 8601 report end timestamp (from > to returns 422 ERR_INVALID_DATE_RANGE).',
      examples: ['2026-12-10T23:59:59.999Z'],
    }),
    action: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .optional()
      .meta({
        description:
          'Optional dot-separated audit action filter (e.g., auth.lockout, aml.flagged).',
        examples: ['auth.lockout'],
      }),
    outcome: auditOutcomeSchema.optional(),
    amlOnly: createQueryBooleanSchema(false).meta({
      description: 'When true, return only AML-flagged (>= $10,000.00) compliance events.',
      examples: [false],
    }),
    format: reportFormatSchema.default('json'),
  })
  .meta({
    description:
      'Query parameters for GET /api/v1/admin/reports/security-audit (SR-4.2, DR-4, UC-09).',
  })

export const auditLogEntrySchema = z
  .object({
    eventId: uuidV4Schema,
    timestamp: z.iso.datetime(),
    actorId: uuidV4Schema.nullable(),
    role: roleSchema.nullable(),
    accountId: uuidV4Schema.nullable(),
    action: z
      .string()
      .min(1)
      .max(64)
      .meta({
        description:
          'Dot-separated canonical audit verb (e.g., transfer.completed, account.frozen).',
        examples: ['transfer.completed'],
      }),
    resourceType: z
      .string()
      .max(48)
      .nullable()
      .meta({
        description: 'Affected domain resource category.',
        examples: ['transfer'],
      }),
    resourceId: uuidV4Schema.nullable(),
    amount: moneyAmountOutputSchema.nullable(),
    outcome: auditOutcomeSchema,
    reasonCode: z.string().max(64).nullable(),
    requestId: z
      .string()
      .min(1)
      .max(64)
      .meta({
        description: 'Request correlation ID matching X-Request-Id.',
        examples: ['req_01JFD0K4X7Z9Q2M8N5P3R6T1V0'],
      }),
    prevHash: sha256HexSchema,
    entryHash: sha256HexSchema,
  })
  .meta({
    description: 'Immutable SHA-256 hash-chained audit record (DR-4, ADR 0005).',
  })

export const securityAuditReportResponseSchema = z
  .object({
    reportType: z.literal('SECURITY_AUDIT'),
    generatedAt: z.iso.datetime(),
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    summary: z.object({
      totalEvents: z.number().int().min(0),
      lockoutCount: z.number().int().min(0),
      recoveryResetCount: z.number().int().min(0),
      amlFlagCount: z.number().int().min(0),
      unauthorizedAccessCount: z.number().int().min(0),
    }),
    entries: createCursorListResponseSchema(auditLogEntrySchema),
  })
  .meta({
    description: 'Security & Recovery Audit report JSON payload (SR-4.2, DR-4, UC-09).',
  })

export const riskExposureReportQuerySchema = z
  .strictObject({
    tier: riskTierSchema.optional().meta({
      description: 'Optional Trust Tier filter (LOW, MEDIUM, HIGH, CRITICAL).',
      examples: ['HIGH'],
    }),
    negativeNrpOnly: createQueryBooleanSchema(false).meta({
      description: 'When true, include only accounts/profiles exhibiting negative NRP.',
      examples: [false],
    }),
    format: reportFormatSchema.default('json'),
  })
  .meta({
    description:
      'Query parameters for GET /api/v1/admin/reports/risk-exposure (SR-2.4, SR-4.3, UC-09).',
  })

export const riskTierCohortSchema = z
  .object({
    riskTier: riskTierSchema,
    customerCount: z.number().int().min(0),
    probabilityOfDefault: rateDecimalOutputSchema.meta({
      description: 'Tier PD(T): 0.0200 (LOW), 0.1000 (MEDIUM), 0.2500 (HIGH), 0.5000 (CRITICAL).',
      examples: ['0.0200'],
    }),
    lossGivenDefault: rateDecimalOutputSchema.meta({
      description: 'Unsecured overdraft LGD ("0.7500", SR-2.4).',
      examples: ['0.7500'],
    }),
    totalExposureAtDefault: moneyAmountOutputSchema,
    totalExpectedLoss: moneyAmountOutputSchema,
    totalGrossProfit: moneyAmountOutputSchema,
    totalNetRiskAdjustedProfit: moneyAmountOutputSchema,
    negativeNrpAccountCount: z.number().int().min(0),
  })
  .meta({
    description: 'Aggregate Expected Loss (EL) and Net Risk-Adjusted Profit (NRP) by Trust Tier.',
  })

export const riskProfileExposureSchema = z
  .object({
    riskProfileId: uuidV4Schema,
    userId: uuidV4Schema,
    trustScore: z
      .number()
      .int()
      .min(0)
      .max(100)
      .meta({
        description: 'Composite Trust Score T in [0, 100] (SR-2.1).',
        examples: [42],
      }),
    riskTier: riskTierSchema,
    kycScore: z
      .number()
      .int()
      .min(0)
      .max(40)
      .meta({
        description: 'KYC component K_KYC in [0, 40].',
        examples: [25],
      }),
    creditScore: z
      .number()
      .int()
      .min(0)
      .max(35)
      .meta({
        description: 'Credit history component H_credit in [0, 35].',
        examples: [15],
      }),
    tenureScore: z
      .number()
      .int()
      .min(0)
      .max(25)
      .meta({
        description: 'Tenure and balance stability component B_tenure in [0, 25].',
        examples: [12],
      }),
    penaltyFlags: z
      .number()
      .int()
      .min(0)
      .meta({
        description:
          'Penalty deductions F_flags (-15 per default/chargeback, -10 per suspicious lockout).',
        examples: [10],
      }),
    probabilityOfDefault: rateDecimalOutputSchema,
    exposureAtDefault: moneyAmountOutputSchema,
    lossGivenDefault: rateDecimalOutputSchema,
    expectedLoss: moneyAmountOutputSchema.meta({
      description: 'Expected Loss EL = PD(T) x EAD x LGD formatted to 4 decimal places.',
      examples: ['75.0000'],
    }),
    grossProfit: moneyAmountOutputSchema.meta({
      description: 'Calendar-month Gross Profit GP formatted to 4 decimal places.',
      examples: ['40.0000'],
    }),
    netRiskAdjustedProfit: moneyAmountOutputSchema.meta({
      description: 'Net Risk-Adjusted Profit NRP = GP - EL formatted to 4 decimal places.',
      examples: ['-35.0000'],
    }),
    consecutiveNegativeCycles: z
      .number()
      .int()
      .min(0)
      .meta({
        description:
          'Count of consecutive UTC calendar months with NRP < 0 (>= 2 triggers L_max -> 0).',
        examples: [2],
      }),
    overdraftSuspended: z.boolean().meta({
      description: 'True when L_max has been automatically suspended to 0.0000 (SR-2.4).',
      examples: [true],
    }),
    evaluatedAt: z.iso.datetime(),
  })
  .meta({
    description: 'Per-customer risk profile and EL/NRP exposure snapshot (SR-2.1, SR-2.4, SR-4.3).',
  })

export const riskExposureReportResponseSchema = z
  .object({
    reportType: z.literal('RISK_EXPOSURE'),
    generatedAt: z.iso.datetime(),
    billingCycle: z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/u)
      .meta({
        description: 'UTC calendar-month evaluation period (YYYY-MM).',
        examples: ['2026-12'],
      }),
    currency: currencySchema,
    portfolio: z.object({
      totalCustomers: z.number().int().min(0),
      totalExposureAtDefault: moneyAmountOutputSchema,
      totalExpectedLoss: moneyAmountOutputSchema,
      totalGrossProfit: moneyAmountOutputSchema,
      totalNetRiskAdjustedProfit: moneyAmountOutputSchema,
      overdraftSuspendedCount: z.number().int().min(0),
    }),
    cohorts: z.array(riskTierCohortSchema),
    flaggedProfiles: z.array(riskProfileExposureSchema).meta({
      description:
        'Customer risk profiles exhibiting negative NRP or suspended overdraft privileges.',
    }),
  })
  .meta({
    description: 'Live Risk & Profit/Loss Exposure report JSON payload (SR-2.4, SR-4.3, UC-09).',
  })

export const adminAccountLookupQuerySchema = z
  .strictObject({
    accountNumber: accountNumberSchema.optional().meta({
      description: 'Exact customer account number filter (mutually exclusive with userId).',
      examples: ['SIGMA-000001'],
    }),
    userId: uuidV4Schema.optional().meta({
      description: 'Exact customer owner user UUID filter (mutually exclusive with accountNumber).',
      examples: ['11111111-1111-4111-8111-111111111111'],
    }),
  })
  .superRefine((data, ctx) => {
    const hasAccountNumber = data.accountNumber !== undefined
    const hasUserId = data.userId !== undefined
    if (hasAccountNumber === hasUserId) {
      ctx.addIssue({
        code: 'custom',
        path: ['accountNumber'],
        message: 'Provide exactly one of accountNumber or userId.',
      })
    }
  })
  .meta({
    description:
      'Exact-match query parameters for GET /api/v1/admin/accounts (UR-9, SR-4.4, UC-10).',
  })

export const adminAccountLookupResponseSchema = z
  .object({
    object: z.literal('list'),
    data: z.array(accountResponseSchema),
    total: z.number().int().min(0),
  })
  .meta({
    description:
      'Exact-match administrative account lookup envelope for BANK_STAFF and ADMIN_AUDITOR.',
  })

export type FreezeAccountRequest = z.infer<typeof freezeAccountRequestSchema>
export type UnfreezeAccountRequest = z.infer<typeof unfreezeAccountRequestSchema>
export type AccountStateTransitionResponse = z.infer<typeof accountStateTransitionResponseSchema>
export type FinancialSummaryReportQuery = z.infer<typeof financialSummaryReportQuerySchema>
export type ActivityMetric = z.infer<typeof activityMetricSchema>
export type PaymentActivityMetric = z.infer<typeof paymentActivityMetricSchema>
export type FinancialSummaryReportResponse = z.infer<typeof financialSummaryReportResponseSchema>
export type SecurityAuditReportQuery = z.infer<typeof securityAuditReportQuerySchema>
export type AuditLogEntry = z.infer<typeof auditLogEntrySchema>
export type SecurityAuditReportResponse = z.infer<typeof securityAuditReportResponseSchema>
export type RiskExposureReportQuery = z.infer<typeof riskExposureReportQuerySchema>
export type RiskTierCohort = z.infer<typeof riskTierCohortSchema>
export type RiskProfileExposure = z.infer<typeof riskProfileExposureSchema>
export type RiskExposureReportResponse = z.infer<typeof riskExposureReportResponseSchema>
export type AdminAccountLookupQuery = z.infer<typeof adminAccountLookupQuerySchema>
export type AdminAccountLookupResponse = z.infer<typeof adminAccountLookupResponseSchema>
