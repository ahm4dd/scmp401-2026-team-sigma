import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import {
  createAccountRequestSchema,
  createDepositRequestSchema,
  createWithdrawalRequestSchema,
} from '@/accounts/accounts.schema.js'
import { stepUpMfaRequestSchema } from '@/auth/auth.schema.js'
import { createPaymentRequestSchema } from '@/payments/payments.schema.js'
import { createTransferRequestSchema } from '@/transfers/transfers.schema.js'

import {
  depositAmountInputSchema,
  INVALID_AMOUNT_ERROR_CODES,
  invalidAmountErrorRegistry,
  moneyAmountInputSchema,
  resolveInvalidAmountErrorCode,
  transactionAmountInputSchema,
} from './index.js'

describe('invalid-amount error-code markers (SR-3.1, SR-3.2, SR-3.4, SR-3.5, UC-05)', () => {
  it('lists only the two SRS amount codes from the frozen catalog', () => {
    expect(INVALID_AMOUNT_ERROR_CODES).toEqual(['ERR_INVALID_AMOUNT', 'ERR_INVALID_DEPOSIT_AMOUNT'])
  })

  it('marks the deposit and transaction amount schemas and leaves the generic schema unmarked', () => {
    expect(invalidAmountErrorRegistry.get(depositAmountInputSchema)).toEqual({
      errorCode: 'ERR_INVALID_DEPOSIT_AMOUNT',
    })
    expect(invalidAmountErrorRegistry.get(transactionAmountInputSchema)).toEqual({
      errorCode: 'ERR_INVALID_AMOUNT',
    })
    expect(invalidAmountErrorRegistry.get(moneyAmountInputSchema)).toBeUndefined()
  })

  it('keeps the ADR 0006 input rule on the marked schemas', () => {
    for (const schema of [depositAmountInputSchema, transactionAmountInputSchema]) {
      expect(schema.safeParse('0.01').success).toBe(true)
      expect(schema.safeParse('0.00').success).toBe(false)
      expect(schema.safeParse('10.123').success).toBe(false)
    }
  })

  it('keeps the decimal pattern and leaks no marker into the JSON Schema (Rule 07)', () => {
    const jsonSchema = z.toJSONSchema(createDepositRequestSchema)
    const serialized = JSON.stringify(jsonSchema)

    expect(serialized).toContain(String.raw`"pattern":"^(0|[1-9]\\d{0,14})(\\.\\d{1,2})?$"`)
    expect(serialized).not.toContain('ERR_INVALID')
    expect(serialized).not.toContain('errorCode')
  })

  it('emits the same JSON Schema as the generic money input, so OpenAPI does not drift', () => {
    const generic = z.toJSONSchema(moneyAmountInputSchema)

    expect(z.toJSONSchema(depositAmountInputSchema)).toEqual(generic)
    expect(z.toJSONSchema(transactionAmountInputSchema)).toEqual(generic)
  })

  describe('resolveInvalidAmountErrorCode', () => {
    it.each([
      ['deposit', createDepositRequestSchema, ['amount'], 'ERR_INVALID_DEPOSIT_AMOUNT'],
      ['withdrawal', createWithdrawalRequestSchema, ['amount'], 'ERR_INVALID_AMOUNT'],
      ['transfer', createTransferRequestSchema, ['amount'], 'ERR_INVALID_AMOUNT'],
      ['payment', createPaymentRequestSchema, ['amount'], 'ERR_INVALID_AMOUNT'],
      [
        'account opening deposit',
        createAccountRequestSchema,
        ['openingDeposit'],
        'ERR_INVALID_DEPOSIT_AMOUNT',
      ],
    ] as const)('resolves the %s amount field', (_route, schema, path, expected) => {
      expect(resolveInvalidAmountErrorCode(schema, path)).toBe(expected)
    })

    it.each([
      ['a non-amount field', createTransferRequestSchema, ['toAccountId']],
      ['an unknown field', createTransferRequestSchema, ['extra']],
      ['the root object', createTransferRequestSchema, []],
      ['a path below a string', createTransferRequestSchema, ['amount', 'nested']],
      ['the step-up amount, which is not a money operation', stepUpMfaRequestSchema, ['amount']],
      ['a non-Zod schema', { amount: 'x' }, ['amount']],
    ] as const)('returns undefined for %s', (_label, schema, path) => {
      expect(resolveInvalidAmountErrorCode(schema, path)).toBeUndefined()
    })

    it('looks through nested objects and optional, nullable, and default wrappers', () => {
      const schema = z.strictObject({
        outer: z
          .strictObject({
            amount: transactionAmountInputSchema.nullable().optional(),
          })
          .optional(),
        initial: depositAmountInputSchema.default('100.00'),
      })

      expect(resolveInvalidAmountErrorCode(schema, ['outer', 'amount'])).toBe('ERR_INVALID_AMOUNT')
      expect(resolveInvalidAmountErrorCode(schema, ['initial'])).toBe('ERR_INVALID_DEPOSIT_AMOUNT')
    })
  })
})
