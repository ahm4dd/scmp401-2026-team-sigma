import { z } from 'zod'

/**
 * ADR 0006 input pattern: unsigned decimal string, up to 15 integer digits
 * and at most 2 decimal places (no sign, no exponent).
 */
export const MONEY_AMOUNT_INPUT_REGEX = /^(0|[1-9]\d{0,14})(\.\d{1,2})?$/u

/**
 * ADR 0006 output pattern: exact 4-decimal-place string matching PostgreSQL numeric(19,4).
 */
export const MONEY_AMOUNT_OUTPUT_REGEX = /^-?(0|[1-9]\d{0,14})\.\d{4}$/u

export const moneyAmountInputSchema = z
  .string()
  .regex(
    MONEY_AMOUNT_INPUT_REGEX,
    'Amount must be a positive decimal string with at most 2 decimal places.',
  )
  .refine(
    (value) => /[1-9]/u.test(value),
    'Amount must be a positive decimal string greater than zero.',
  )
  .meta({
    description: 'Positive USD amount as a decimal string with at most 2 decimal places.',
    examples: ['125.50'],
  })

export const moneyAmountOutputSchema = z
  .string()
  .regex(MONEY_AMOUNT_OUTPUT_REGEX, 'Money output must be a fixed 4-decimal-place string.')
  .meta({
    description:
      'Exact USD amount formatted to 4 decimal places matching PostgreSQL numeric(19,4).',
    examples: ['1250.0000'],
  })

export type MoneyAmountInput = z.infer<typeof moneyAmountInputSchema>
export type MoneyAmountOutput = z.infer<typeof moneyAmountOutputSchema>
