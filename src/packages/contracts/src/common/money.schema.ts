import { z } from 'zod'

import { invalidAmountErrorRegistry } from '@/common/amount-error-code.js'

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

/**
 * Team SIGMA human-readable account number pattern (up to 24 chars, varchar(24)).
 */
export const ACCOUNT_NUMBER_REGEX = /^SIGMA-[A-Z0-9]{1,18}$/u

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

/**
 * Withdrawal, transfer, and payment amount (SR-3.1, SR-3.4, SR-3.5). Same rule and OpenAPI
 * shape as `moneyAmountInputSchema`; a present string that fails it is rejected by the API
 * with `422 ERR_INVALID_AMOUNT` instead of `ERR_VALIDATION_FAILED` (Rule 02).
 */
export const transactionAmountInputSchema = moneyAmountInputSchema
  .clone()
  .register(invalidAmountErrorRegistry, { errorCode: 'ERR_INVALID_AMOUNT' })

/**
 * Deposit amount, including an account opening deposit (SR-3.2, UC-05 1a). A present string
 * that fails the rule is rejected with `422 ERR_INVALID_DEPOSIT_AMOUNT` (Rule 02).
 */
export const depositAmountInputSchema = moneyAmountInputSchema
  .clone()
  .register(invalidAmountErrorRegistry, { errorCode: 'ERR_INVALID_DEPOSIT_AMOUNT' })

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

export const accountNumberSchema = z
  .string()
  .regex(
    ACCOUNT_NUMBER_REGEX,
    'Account number must match SIGMA-<alphanumeric> (up to 24 characters).',
  )
  .meta({
    description: 'Unique human-readable Team SIGMA account number.',
    examples: ['SIGMA-000002'],
  })

export type MoneyAmountInput = z.infer<typeof moneyAmountInputSchema>
export type MoneyAmountOutput = z.infer<typeof moneyAmountOutputSchema>
export type RateDecimalOutput = z.infer<typeof rateDecimalOutputSchema>
export type Currency = z.infer<typeof currencySchema>
export type UuidV4 = z.infer<typeof uuidV4Schema>
export type AccountNumber = z.infer<typeof accountNumberSchema>
