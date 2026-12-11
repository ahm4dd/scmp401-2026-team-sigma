import {
  createAccountRequestSchema,
  createDepositRequestSchema,
  createWithdrawalRequestSchema,
} from '@workspace/contracts/accounts'
import { stepUpMfaRequestSchema } from '@workspace/contracts/auth'
import { depositAmountInputSchema, transactionAmountInputSchema } from '@workspace/contracts/common'
import { createPaymentRequestSchema } from '@workspace/contracts/payments'
import { createTransferRequestSchema } from '@workspace/contracts/transfers'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createStandardSchemaValidationPipe } from '@/app/config/validation.config.js'
import { ProblemException } from '@/app/errors/problem-exception.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ERROR_CATALOG, ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { ErrorCodeValue } from '@/shared-kernel/domain/errors/error-code.js'
import type { ArgumentMetadata } from '@nestjs/common'

type RequestSchema = NonNullable<ArgumentMetadata['schema']>

const FROM_ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const TO_ACCOUNT_ID = '660e8400-e29b-41d4-a716-446655440001'
const MERCHANT_ID = '990e8400-e29b-41d4-a716-446655440004'

interface AmountRoute {
  readonly name: string
  readonly schema: RequestSchema
  readonly baseBody: Readonly<Record<string, unknown>>
  readonly invalidCode: ErrorCodeValue
}

const ROUTES: readonly AmountRoute[] = [
  {
    name: 'deposit',
    schema: createDepositRequestSchema,
    baseBody: {},
    invalidCode: ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT,
  },
  {
    name: 'withdrawal',
    schema: createWithdrawalRequestSchema,
    baseBody: {},
    invalidCode: ErrorCode.ERR_INVALID_AMOUNT,
  },
  {
    name: 'transfer',
    schema: createTransferRequestSchema,
    baseBody: { fromAccountId: FROM_ACCOUNT_ID, toAccountId: TO_ACCOUNT_ID },
    invalidCode: ErrorCode.ERR_INVALID_AMOUNT,
  },
  {
    name: 'payment',
    schema: createPaymentRequestSchema,
    baseBody: {
      fromAccountId: FROM_ACCOUNT_ID,
      merchantId: MERCHANT_ID,
      invoiceReference: 'INV-2026-12-88412',
    },
    invalidCode: ErrorCode.ERR_INVALID_AMOUNT,
  },
]

const VALID_AMOUNTS = ['0.01', '10.12', '10.1', '10', '100.00', '999999999999999.99'] as const

const INVALID_AMOUNT_STRINGS = [
  '0.00',
  '0.0',
  '0',
  '10.123',
  '-5',
  '+10.00',
  'abc',
  '',
  '1000000000000000',
  '01.00',
  '1e2',
  '1e3',
  ' 10.00',
  '10.00 ',
] as const

const pipe = createStandardSchemaValidationPipe()

async function rejectionOf(schema: RequestSchema, body: unknown): Promise<ProblemException> {
  try {
    await pipe.transform(body, { type: 'body', schema })
  } catch (error) {
    if (error instanceof ProblemException) {
      return error
    }
    throw error
  }
  throw new Error('Expected the validation pipe to reject the body.')
}

function domainCodeOf(value: string, code: ErrorCodeValue): ErrorCodeValue | undefined {
  try {
    Money.parsePositiveAmount(value, code)
    return undefined
  } catch (error) {
    if (error instanceof DomainError) {
      return error.code
    }
    throw error
  }
}

describe('validation pipe amount error codes (SR-3.1, SR-3.2, SR-3.4, SR-3.5, UC-05)', () => {
  describe.each(ROUTES)('$name route', ({ schema, baseBody, invalidCode }) => {
    it.each(VALID_AMOUNTS)('accepts amount %s', async (amount) => {
      const body = { ...baseBody, amount }

      await expect(pipe.transform(body, { type: 'body', schema })).resolves.toEqual(body)
    })

    it.each(INVALID_AMOUNT_STRINGS)(
      'rejects amount %j with the route SRS code and no errors[]',
      async (amount) => {
        const problem = await rejectionOf(schema, { ...baseBody, amount })

        expect(problem.errorCode).toBe(invalidCode)
        expect(problem.getStatus()).toBe(ERROR_CATALOG[invalidCode].status)
        expect(problem.detail).toBe(ERROR_CATALOG[invalidCode].defaultDetail)
        expect(problem.validationErrors).toBeUndefined()
      },
    )

    it.each(INVALID_AMOUNT_STRINGS)(
      'agrees with Money.parsePositiveAmount for %j (defense in depth)',
      (amount) => {
        expect(domainCodeOf(amount, invalidCode)).toBe(invalidCode)
      },
    )

    it('returns ERR_VALIDATION_FAILED when the amount is missing', async () => {
      const problem = await rejectionOf(schema, { ...baseBody })

      expect(problem.errorCode).toBe(ErrorCode.ERR_VALIDATION_FAILED)
      expect(problem.validationErrors?.map((issue) => issue.pointer)).toEqual(['/amount'])
    })

    it.each([[100], [10], [null], [true], [['10.00']]])(
      'returns ERR_VALIDATION_FAILED when the amount is not a JSON string (%j)',
      async (amount) => {
        const problem = await rejectionOf(schema, { ...baseBody, amount })

        expect(problem.errorCode).toBe(ErrorCode.ERR_VALIDATION_FAILED)
        expect(problem.validationErrors?.map((issue) => issue.pointer)).toEqual(['/amount'])
        expect(JSON.stringify(problem.validationErrors)).not.toContain('100')
      },
    )

    it('returns ERR_VALIDATION_FAILED with every pointer when another field is also invalid', async () => {
      const problem = await rejectionOf(schema, { ...baseBody, amount: '-5', unexpected: true })

      expect(problem.errorCode).toBe(ErrorCode.ERR_VALIDATION_FAILED)
      expect(problem.validationErrors?.map((issue) => issue.pointer)).toEqual(
        expect.arrayContaining(['/amount', '/']),
      )
      expect(JSON.stringify(problem.validationErrors)).not.toContain('-5')
    })
  })

  it('returns ERR_VALIDATION_FAILED when an amount and a typed field are both invalid', async () => {
    const problem = await rejectionOf(createTransferRequestSchema, {
      fromAccountId: FROM_ACCOUNT_ID,
      toAccountId: 'not-a-uuid',
      amount: '0.00',
    })

    expect(problem.errorCode).toBe(ErrorCode.ERR_VALIDATION_FAILED)
    expect(problem.validationErrors?.map((issue) => issue.pointer).toSorted()).toEqual([
      '/amount',
      '/toAccountId',
    ])
    expect(JSON.stringify(problem.validationErrors)).not.toContain('not-a-uuid')
    expect(JSON.stringify(problem.validationErrors)).not.toContain('0.00')
  })

  it('returns ERR_VALIDATION_FAILED when two different marked amount codes fail together', async () => {
    const dualAmountSchema = z.strictObject({
      deposit: depositAmountInputSchema,
      withdrawal: transactionAmountInputSchema,
    })

    const problem = await rejectionOf(dualAmountSchema, {
      deposit: '0.00',
      withdrawal: '-5',
    })

    expect(problem.errorCode).toBe(ErrorCode.ERR_VALIDATION_FAILED)
    expect(problem.validationErrors?.map((issue) => issue.pointer).toSorted()).toEqual([
      '/deposit',
      '/withdrawal',
    ])
  })

  describe('account openingDeposit route (POST /api/v1/accounts)', () => {
    it('accepts omitted openingDeposit and all valid positive amounts', async () => {
      await expect(
        pipe.transform(
          { accountType: 'CURRENT' },
          { type: 'body', schema: createAccountRequestSchema },
        ),
      ).resolves.toEqual({ accountType: 'CURRENT' })

      for (const openingDeposit of VALID_AMOUNTS) {
        const body = { accountType: 'SAVINGS', openingDeposit }
        await expect(
          pipe.transform(body, { type: 'body', schema: createAccountRequestSchema }),
        ).resolves.toEqual(body)
      }
    })

    it.each(INVALID_AMOUNT_STRINGS)(
      'maps invalid openingDeposit %j to ERR_INVALID_DEPOSIT_AMOUNT with no errors[]',
      async (openingDeposit) => {
        const problem = await rejectionOf(createAccountRequestSchema, {
          accountType: 'SAVINGS',
          openingDeposit,
        })

        expect(problem.errorCode).toBe(ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT)
        expect(problem.getStatus()).toBe(ERROR_CATALOG.ERR_INVALID_DEPOSIT_AMOUNT.status)
        expect(problem.detail).toBe(ERROR_CATALOG.ERR_INVALID_DEPOSIT_AMOUNT.defaultDetail)
        expect(problem.validationErrors).toBeUndefined()
      },
    )

    it.each([[100], [null], [true]])(
      'returns ERR_VALIDATION_FAILED when openingDeposit is not a JSON string (%j)',
      async (openingDeposit) => {
        const problem = await rejectionOf(createAccountRequestSchema, {
          accountType: 'SAVINGS',
          openingDeposit,
        })

        expect(problem.errorCode).toBe(ErrorCode.ERR_VALIDATION_FAILED)
        expect(problem.validationErrors?.map((issue) => issue.pointer)).toEqual(['/openingDeposit'])
        expect(JSON.stringify(problem.validationErrors)).not.toContain('100')
      },
    )

    it('returns ERR_VALIDATION_FAILED with both pointers when accountType and openingDeposit fail', async () => {
      const problem = await rejectionOf(createAccountRequestSchema, {
        accountType: 'CHECKING',
        openingDeposit: '-50.999',
      })

      expect(problem.errorCode).toBe(ErrorCode.ERR_VALIDATION_FAILED)
      expect(problem.validationErrors?.map((issue) => issue.pointer).toSorted()).toEqual([
        '/accountType',
        '/openingDeposit',
      ])
      expect(JSON.stringify(problem.validationErrors)).not.toContain('CHECKING')
      expect(JSON.stringify(problem.validationErrors)).not.toContain('-50.999')
    })
  })

  it('keeps ERR_VALIDATION_FAILED for an unmarked money field (step-up MFA payload)', async () => {
    const problem = await rejectionOf(stepUpMfaRequestSchema, {
      totpCode: '123456',
      action: 'TRANSFER',
      fromAccountId: FROM_ACCOUNT_ID,
      toAccountId: TO_ACCOUNT_ID,
      amount: '0.00',
    })

    expect(problem.errorCode).toBe(ErrorCode.ERR_VALIDATION_FAILED)
    expect(problem.validationErrors?.map((issue) => issue.pointer)).toEqual(['/amount'])
  })

  it('skips validation when the parameter declares no schema', async () => {
    await expect(pipe.transform({ amount: '-5' }, { type: 'body' })).resolves.toEqual({
      amount: '-5',
    })
  })
})
