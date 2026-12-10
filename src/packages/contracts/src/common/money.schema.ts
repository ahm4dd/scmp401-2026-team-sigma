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

/**
 * Exact 4-decimal-place rate/ratio string matching PostgreSQL numeric(6,4)
 * (e.g., "0.0250" savings rate, "0.7500" LGD, "0.0200" PD).
 */
export const RATE_DECIMAL_OUTPUT_REGEX = /^(0|[1-9]\d?)\.\d{4}$/u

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

export const rateDecimalOutputSchema = z
  .string()
  .regex(RATE_DECIMAL_OUTPUT_REGEX, 'Rate output must be a fixed 4-decimal-place string.')
  .meta({
    description:
      'Exact decimal rate or ratio formatted to 4 decimal places matching PostgreSQL numeric(6,4).',
    examples: ['0.0250'],
  })

export const currencySchema = z.literal('USD').meta({
  description: 'ISO 4217 currency code (Team SIGMA supports single-currency USD).',
  examples: ['USD'],
})

export const uuidV4Schema = z.uuid({ version: 'v4' }).meta({
  description: 'RFC 4122 / RFC 9562 UUID v4 identifier.',
  examples: ['550e8400-e29b-41d4-a716-446655440000'],
})

export type MoneyAmountInput = z.infer<typeof moneyAmountInputSchema>
export type MoneyAmountOutput = z.infer<typeof moneyAmountOutputSchema>
export type RateDecimalOutput = z.infer<typeof rateDecimalOutputSchema>
export type Currency = z.infer<typeof currencySchema>
export type UuidV4 = z.infer<typeof uuidV4Schema>
