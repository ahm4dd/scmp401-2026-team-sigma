import { z } from 'zod'

import { transactionStatusSchema } from '@/common/enums.schema.js'
import {
  currencySchema,
  moneyAmountOutputSchema,
  transactionAmountInputSchema,
  uuidV4Schema,
} from '@/common/money.schema.js'

export const transferIdParamSchema = z
  .strictObject({
    transferId: uuidV4Schema.meta({
      description: 'Transfer receipt UUID v4 path parameter.',
      examples: ['770e8400-e29b-41d4-a716-446655440002'],
    }),
  })
  .meta({
    description: 'Path parameters for transfer-scoped endpoints.',
  })

export const createTransferRequestSchema = z
  .strictObject({
    fromAccountId: uuidV4Schema.meta({
      description: 'Source account UUID owned by the authenticated customer.',
      examples: ['550e8400-e29b-41d4-a716-446655440000'],
    }),
    toAccountId: uuidV4Schema.meta({
      description: 'Active destination account UUID (must differ from fromAccountId).',
      examples: ['660e8400-e29b-41d4-a716-446655440001'],
    }),
    amount: transactionAmountInputSchema.meta({
      description:
        'Positive USD transfer amount with at most 2 decimal places (daily cap $5,000.00; > $2,500.00 requires X-Step-Up-Token, SR-3.4).',
      examples: ['250.00'],
    }),
    referenceNote: z
      .string()
      .trim()
      .min(1)
      .max(140)
      .optional()
      .meta({
        description: 'Optional customer transfer memo.',
        examples: ['Invoice settlement #42'],
      }),
  })
  .meta({
    description: 'Atomic double-entry monetary transfer request payload (UR-6, SR-3.4, UC-06).',
  })

export const transferResponseSchema = z
  .object({
    transferId: uuidV4Schema.meta({
      description: 'Transfer identifier aliasing the committed ledger transaction UUID.',
      examples: ['770e8400-e29b-41d4-a716-446655440002'],
    }),
    transactionId: uuidV4Schema.meta({
      description: 'Primary key of the committed ledger_transactions record.',
      examples: ['770e8400-e29b-41d4-a716-446655440002'],
    }),
    fromAccountId: uuidV4Schema,
    toAccountId: uuidV4Schema,
    transactionType: z.literal('TRANSFER'),
    status: transactionStatusSchema,
    amount: moneyAmountOutputSchema,
    currency: currencySchema,
    balanceAfter: moneyAmountOutputSchema.nullable().meta({
      description:
        'Post-commit balance snapshot of the caller participating account (null for non-participant BANK_STAFF/ADMIN_AUDITOR reads or zero-leg non-completed transfers).',
      examples: ['1000.0000'],
    }),
    amlFlagged: z.boolean().meta({
      description: 'True when transfer amount is >= $10,000.00 (DR-3).',
      examples: [false],
    }),
    referenceNote: z.string().max(140).nullable(),
    createdAt: z.iso.datetime(),
  })
  .meta({
    description: 'Atomic monetary transfer confirmation and receipt payload.',
  })

export type TransferIdParam = z.infer<typeof transferIdParamSchema>
export type CreateTransferRequest = z.infer<typeof createTransferRequestSchema>
export type TransferResponse = z.infer<typeof transferResponseSchema>
