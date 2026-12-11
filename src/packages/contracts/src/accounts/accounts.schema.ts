import { z } from 'zod'

import {
  accountStatusSchema,
  accountTypeSchema,
  riskTierSchema,
  transactionStatusSchema,
  transactionTypeSchema,
} from '@/common/enums.schema.js'
import {
  currencySchema,
  depositAmountInputSchema,
  moneyAmountOutputSchema,
  rateDecimalOutputSchema,
  transactionAmountInputSchema,
  uuidV4Schema,
} from '@/common/money.schema.js'
import {
  createCursorListResponseSchema,
  createOffsetListResponseSchema,
  cursorPaginationQuerySchema,
  offsetPaginationQuerySchema,
} from '@/common/pagination.schema.js'

export const accountIdParamSchema = z
  .strictObject({
    accountId: uuidV4Schema.meta({
      description: 'Target bank account UUID v4 path parameter.',
      examples: ['550e8400-e29b-41d4-a716-446655440000'],
    }),
  })
  .meta({
    description: 'Path parameters for account-scoped endpoints.',
  })

export const createAccountRequestSchema = z
  .strictObject({
    accountType: accountTypeSchema,
    openingDeposit: depositAmountInputSchema.optional().meta({
      description:
        'Opening deposit decimal string (required and >= $100.00 for SAVINGS accounts, SR-2.3).',
      examples: ['250.00'],
    }),
    ownerUserId: uuidV4Schema.optional().meta({
      description:
        'Optional customer user UUID when a BANK_STAFF member opens an account on a customer behalf.',
      examples: ['11111111-1111-4111-8111-111111111111'],
    }),
  })
  .superRefine((data, ctx) => {
    if (data.accountType === 'SAVINGS' && data.openingDeposit === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['openingDeposit'],
        message: 'Opening deposit is required when opening a SAVINGS account.',
      })
    }
  })
  .meta({
    description:
      'Risk-aware bank account creation payload (UR-2, SR-2.1 to SR-2.3, UC-02). openingDeposit is required and must be >= $100.00 when accountType is SAVINGS; optional for CURRENT.',
  })

export const accountResponseSchema = z
  .object({
    accountId: uuidV4Schema.meta({
      description: 'Unique bank account identifier.',
      examples: ['550e8400-e29b-41d4-a716-446655440000'],
    }),
    accountNumber: z
      .string()
      .min(1)
      .max(24)
      .meta({
        description: 'Unique human-readable account number.',
        examples: ['SIGMA-000001'],
      }),
    userId: uuidV4Schema.meta({
      description: 'Owner user UUID.',
      examples: ['11111111-1111-4111-8111-111111111111'],
    }),
    accountType: accountTypeSchema,
    accountStatus: accountStatusSchema,
    currency: currencySchema,
    balance: moneyAmountOutputSchema.meta({
      description: 'Current posted ledger balance formatted to 4 decimal places.',
      examples: ['1250.0000'],
    }),
    availableBalance: moneyAmountOutputSchema.meta({
      description:
        'Effective spendable capacity (Current: balance + overdraftLimit - pendingHolds; Savings: max(0, balance - 100 - pendingHolds)).',
      examples: ['1750.0000'],
    }),
    overdraftLimit: moneyAmountOutputSchema.meta({
      description:
        'Tiered overdraft limit L_max ("500.0000", "200.0000", or "0.0000", SR-2.1/2.2).',
      examples: ['500.0000'],
    }),
    minBalanceFloor: moneyAmountOutputSchema.meta({
      description:
        'Minimum balance floor B_min ("100.0000" for SAVINGS, "0.0000" for CURRENT, SR-2.3).',
      examples: ['0.0000'],
    }),
    interestRate: rateDecimalOutputSchema.meta({
      description:
        'Annual nominal interest rate ("0.0250" for SAVINGS, "0.0000" for CURRENT, SR-2.3).',
      examples: ['0.0000'],
    }),
    trustTier: riskTierSchema.meta({
      description: 'Customer Trust Tier evaluated under SR-2.1 (LOW, MEDIUM, HIGH, CRITICAL).',
      examples: ['LOW'],
    }),
    version: z
      .number()
      .int()
      .min(1)
      .meta({
        description: 'Monotonic optimistic-locking version mirrored in strong ETag "v<version>".',
        examples: [4],
      }),
    createdAt: z.iso.datetime().meta({
      description: 'UTC ISO 8601 account creation timestamp.',
      examples: ['2026-12-01T10:00:00.000Z'],
    }),
    updatedAt: z.iso.datetime().meta({
      description: 'UTC ISO 8601 timestamp of the latest account update.',
      examples: ['2026-12-10T18:00:00.000Z'],
    }),
  })
  .meta({
    description: 'Bank account summary and real-time balance representation (SR-3.3, UC-04).',
  })

export const listMyAccountsQuerySchema = offsetPaginationQuerySchema
  .extend({
    accountType: accountTypeSchema.optional(),
    accountStatus: accountStatusSchema.optional(),
  })
  .meta({
    description: 'Offset-paginated filter parameters for GET /api/v1/accounts/me.',
  })

export const accountListResponseSchema = createOffsetListResponseSchema(accountResponseSchema).meta(
  {
    description: 'Offset-paginated list of customer bank accounts.',
  },
)

export const transactionHistoryQuerySchema = cursorPaginationQuerySchema
  .extend({
    accountId: uuidV4Schema.optional().meta({
      description: 'Optional account UUID filter (must belong to caller when role is CUSTOMER).',
      examples: ['550e8400-e29b-41d4-a716-446655440000'],
    }),
    transactionType: transactionTypeSchema.optional(),
    status: transactionStatusSchema.optional(),
    from: z.iso
      .datetime()
      .optional()
      .meta({
        description: 'Inclusive UTC ISO 8601 start timestamp filter.',
        examples: ['2026-12-01T00:00:00.000Z'],
      }),
    to: z.iso
      .datetime()
      .optional()
      .meta({
        description:
          'Inclusive UTC ISO 8601 end timestamp filter (from > to returns 422 ERR_INVALID_DATE_RANGE).',
        examples: ['2026-12-10T23:59:59.999Z'],
      }),
  })
  .meta({
    description: 'Cursor-paginated ledger history filter parameters (SR-3.3, UC-04).',
  })

export const transactionHistoryItemSchema = z
  .object({
    transactionId: uuidV4Schema,
    fromAccountId: uuidV4Schema.nullable().meta({
      description: 'Debited account UUID (null on external deposits or monthly interest credits).',
      examples: ['550e8400-e29b-41d4-a716-446655440000'],
    }),
    toAccountId: uuidV4Schema.nullable().meta({
      description: 'Credited account UUID (null on withdrawals and external merchant payments).',
      examples: ['660e8400-e29b-41d4-a716-446655440001'],
    }),
    merchantId: uuidV4Schema.nullable().meta({
      description: 'Registered merchant UUID when transactionType is PAYMENT.',
      examples: [null],
    }),
    invoiceReference: z
      .string()
      .max(64)
      .nullable()
      .meta({
        description: 'Biller invoice reference when transactionType is PAYMENT.',
        examples: [null],
      }),
    amount: moneyAmountOutputSchema.meta({
      description: 'Principal transaction amount formatted to 4 decimal places.',
      examples: ['250.0000'],
    }),
    feeAmount: moneyAmountOutputSchema.meta({
      description: 'Transaction or merchant fee formatted to 4 decimal places ("0.0000" default).',
      examples: ['0.0000'],
    }),
    totalAmount: moneyAmountOutputSchema.meta({
      description:
        'Total debited/credited amount (amount + feeAmount) formatted to 4 decimal places.',
      examples: ['250.0000'],
    }),
    currency: currencySchema,
    transactionType: transactionTypeSchema,
    status: transactionStatusSchema,
    referenceNote: z
      .string()
      .max(140)
      .nullable()
      .meta({
        description: 'Optional customer reference note.',
        examples: ['Monthly rent transfer'],
      }),
    amlFlagged: z.boolean().meta({
      description: 'True when a single transaction is >= $10,000.00 (DR-3).',
      examples: [false],
    }),
    balanceAfter: moneyAmountOutputSchema.nullable().meta({
      description:
        'Post-commit balance snapshot for the caller account (null on PENDING_SETTLEMENT/FAILED zero-leg transactions or non-participant staff reads).',
      examples: ['1000.0000'],
    }),
    createdAt: z.iso.datetime(),
    settledAt: z.iso.datetime().nullable(),
  })
  .meta({
    description: 'Immutable ledger transaction history item.',
  })

export const transactionHistoryResponseSchema = createCursorListResponseSchema(
  transactionHistoryItemSchema,
).meta({
  description: 'Cursor-paginated ledger transaction history envelope.',
})

export const createDepositRequestSchema = z
  .strictObject({
    amount: depositAmountInputSchema.meta({
      description:
        'Positive USD deposit amount with at most 2 decimal places (ceiling $50,000.00, SR-3.2).',
      examples: ['500.00'],
    }),
    referenceNote: z
      .string()
      .trim()
      .min(1)
      .max(140)
      .optional()
      .meta({
        description: 'Optional deposit memo.',
        examples: ['Payroll deposit'],
      }),
  })
  .meta({
    description: 'Atomic deposit request payload (UR-4, SR-3.2, UC-05).',
  })

export const depositResponseSchema = z
  .object({
    transactionId: uuidV4Schema,
    accountId: uuidV4Schema,
    transactionType: z.literal('DEPOSIT'),
    status: transactionStatusSchema,
    amount: moneyAmountOutputSchema,
    currency: currencySchema,
    balanceAfter: moneyAmountOutputSchema,
    amlFlagged: z.boolean().meta({
      description: 'True when the deposit amount is >= $10,000.00 (DR-3).',
      examples: [false],
    }),
    referenceNote: z.string().max(140).nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({
    description: 'Atomic deposit receipt payload.',
  })

export const createWithdrawalRequestSchema = z
  .strictObject({
    amount: transactionAmountInputSchema.meta({
      description:
        'Positive USD withdrawal amount with at most 2 decimal places (daily cap $2,000.00, SR-3.1).',
      examples: ['400.00'],
    }),
    referenceNote: z
      .string()
      .trim()
      .min(1)
      .max(140)
      .optional()
      .meta({
        description: 'Optional withdrawal memo.',
        examples: ['Branch cash withdrawal'],
      }),
  })
  .meta({
    description: 'Atomic withdrawal request payload (UR-5, SR-3.1, UC-03).',
  })

export const withdrawalResponseSchema = z
  .object({
    transactionId: uuidV4Schema,
    accountId: uuidV4Schema,
    transactionType: z.literal('WITHDRAWAL'),
    status: transactionStatusSchema,
    amount: moneyAmountOutputSchema,
    currency: currencySchema,
    balanceAfter: moneyAmountOutputSchema,
    amlFlagged: z.boolean(),
    referenceNote: z.string().max(140).nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({
    description: 'Atomic withdrawal receipt payload.',
  })

export type AccountIdParam = z.infer<typeof accountIdParamSchema>
export type CreateAccountRequest = z.infer<typeof createAccountRequestSchema>
export type AccountResponse = z.infer<typeof accountResponseSchema>
export type ListMyAccountsQuery = z.infer<typeof listMyAccountsQuerySchema>
export type AccountListResponse = z.infer<typeof accountListResponseSchema>
export type TransactionHistoryQuery = z.infer<typeof transactionHistoryQuerySchema>
export type TransactionHistoryItem = z.infer<typeof transactionHistoryItemSchema>
export type TransactionHistoryResponse = z.infer<typeof transactionHistoryResponseSchema>
export type CreateDepositRequest = z.infer<typeof createDepositRequestSchema>
export type DepositResponse = z.infer<typeof depositResponseSchema>
export type CreateWithdrawalRequest = z.infer<typeof createWithdrawalRequestSchema>
export type WithdrawalResponse = z.infer<typeof withdrawalResponseSchema>
