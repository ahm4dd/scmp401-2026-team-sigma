import { z } from 'zod'

import { transactionStatusSchema } from '@/common/enums.schema.js'
import {
  currencySchema,
  moneyAmountOutputSchema,
  transactionAmountInputSchema,
  uuidV4Schema,
} from '@/common/money.schema.js'
import {
  createOffsetListResponseSchema,
  createQueryBooleanSchema,
  offsetPaginationQuerySchema,
} from '@/common/pagination.schema.js'

export const paymentIdParamSchema = z
  .strictObject({
    paymentId: uuidV4Schema.meta({
      description: 'Payment record UUID v4 path parameter.',
      examples: ['880e8400-e29b-41d4-a716-446655440003'],
    }),
  })
  .meta({
    description: 'Path parameters for payment-scoped endpoints.',
  })

export const listMerchantsQuerySchema = offsetPaginationQuerySchema
  .extend({
    activeOnly: createQueryBooleanSchema(true).meta({
      description: 'When true, return only active registered billers/merchants.',
      examples: [true],
    }),
    category: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .optional()
      .meta({
        description: 'Optional merchant category filter (e.g., UTILITIES, TELECOM).',
        examples: ['UTILITIES'],
      }),
  })
  .meta({
    description: 'Offset-paginated filter parameters for GET /api/v1/merchants.',
  })

export const merchantSummarySchema = z
  .object({
    merchantId: uuidV4Schema,
    merchantCode: z
      .string()
      .min(1)
      .max(32)
      .meta({
        description: 'Unique registered biller/merchant code.',
        examples: ['UTIL-POWER-01'],
      }),
    name: z
      .string()
      .min(1)
      .max(120)
      .meta({
        description: 'Display name of the registered biller or merchant.',
        examples: ['Metro Electric Utility'],
      }),
    category: z
      .string()
      .min(1)
      .max(64)
      .meta({
        description: 'Merchant industry category.',
        examples: ['UTILITIES'],
      }),
    feeAmount: moneyAmountOutputSchema.meta({
      description:
        'Per-merchant fixed processing fee formatted to 4 decimal places ("0.0000" default, SR-3.5).',
      examples: ['0.0000'],
    }),
    currency: currencySchema,
    active: z.boolean().meta({
      description: 'Whether the merchant is currently eligible to receive payments.',
      examples: [true],
    }),
  })
  .meta({
    description: 'Registered biller/merchant registry entry (SR-3.5, UC-07).',
  })

export const merchantListResponseSchema = createOffsetListResponseSchema(
  merchantSummarySchema,
).meta({
  description: 'Offset-paginated list of registered merchants and billers.',
})

export const createPaymentRequestSchema = z
  .strictObject({
    fromAccountId: uuidV4Schema.meta({
      description: 'Source account UUID owned by the authenticated customer.',
      examples: ['550e8400-e29b-41d4-a716-446655440000'],
    }),
    merchantId: uuidV4Schema.meta({
      description: 'Registered active merchant/biller UUID.',
      examples: ['990e8400-e29b-41d4-a716-446655440004'],
    }),
    invoiceReference: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .meta({
        description: 'Customer bill or invoice reference passed to the external payment gateway.',
        examples: ['INV-2026-12-88412'],
      }),
    amount: transactionAmountInputSchema.meta({
      description: 'Principal USD payment amount P with at most 2 decimal places (SR-3.5).',
      examples: ['145.75'],
    }),
  })
  .meta({
    description: 'Bill and merchant payment request payload (UR-7, SR-3.5, UC-07).',
  })

export const paymentResponseSchema = z
  .object({
    paymentId: uuidV4Schema.meta({
      description: 'Unique payment hold/settlement record identifier.',
      examples: ['880e8400-e29b-41d4-a716-446655440003'],
    }),
    transactionId: uuidV4Schema.meta({
      description: 'Associated ledger_transactions UUID.',
      examples: ['aa0e8400-e29b-41d4-a716-446655440005'],
    }),
    fromAccountId: uuidV4Schema,
    merchantId: uuidV4Schema,
    merchantName: z
      .string()
      .min(1)
      .max(120)
      .meta({
        description: 'Registered merchant display name at payment execution time.',
        examples: ['Metro Electric Utility'],
      }),
    invoiceReference: z.string().min(1).max(64),
    transactionType: z.literal('PAYMENT'),
    status: transactionStatusSchema,
    amount: moneyAmountOutputSchema.meta({
      description: 'Principal payment amount P formatted to 4 decimal places.',
      examples: ['145.7500'],
    }),
    feeAmount: moneyAmountOutputSchema.meta({
      description: 'Merchant processing fee formatted to 4 decimal places.',
      examples: ['0.0000'],
    }),
    totalAmount: moneyAmountOutputSchema.meta({
      description: 'Total debited amount (P + Fee) formatted to 4 decimal places.',
      examples: ['145.7500'],
    }),
    currency: currencySchema,
    balanceAfter: moneyAmountOutputSchema.nullable().meta({
      description:
        'Post-commit balance snapshot of the source account (null when status is PENDING_SETTLEMENT or FAILED with zero posted journal legs).',
      examples: ['1104.2500'],
    }),
    amlFlagged: z.boolean(),
    createdAt: z.iso.datetime(),
    settledAt: z.iso.datetime().nullable(),
  })
  .meta({
    description: 'Bill/merchant payment settlement receipt payload.',
  })

export type PaymentIdParam = z.infer<typeof paymentIdParamSchema>
export type ListMerchantsQuery = z.infer<typeof listMerchantsQuerySchema>
export type MerchantSummary = z.infer<typeof merchantSummarySchema>
export type MerchantListResponse = z.infer<typeof merchantListResponseSchema>
export type CreatePaymentRequest = z.infer<typeof createPaymentRequestSchema>
export type PaymentResponse = z.infer<typeof paymentResponseSchema>
