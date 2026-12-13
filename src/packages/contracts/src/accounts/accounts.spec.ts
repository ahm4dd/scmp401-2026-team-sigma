import { describe, expect, it } from 'vitest'

import { resolveInvalidAmountErrorCode } from '@/common/amount-error-code.js'

import {
  accountIdParamSchema,
  accountResponseSchema,
  createAccountRequestSchema,
  createDepositRequestSchema,
  createWithdrawalRequestSchema,
  listMyAccountsQuerySchema,
  transactionHistoryQuerySchema,
  transactionHistoryResponseSchema,
} from './index.js'

const VALID_ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const VALID_USER_ID = '11111111-1111-4111-8111-111111111111'

describe('accounts contract schemas', () => {
  describe('createAccountRequestSchema', () => {
    it('accepts CURRENT (with or without openingDeposit) and SAVINGS with openingDeposit', () => {
      expect(
        createAccountRequestSchema.safeParse({
          accountType: 'CURRENT',
        }).success,
      ).toBe(true)

      expect(
        createAccountRequestSchema.safeParse({
          accountType: 'CURRENT',
          openingDeposit: '50.00',
        }).success,
      ).toBe(true)

      expect(
        createAccountRequestSchema.safeParse({
          accountType: 'SAVINGS',
          openingDeposit: '100.00',
          ownerUserId: VALID_USER_ID,
        }).success,
      ).toBe(true)
    })

    it('requires openingDeposit when accountType is SAVINGS (UC-02 4a, SR-2.3)', () => {
      const result = createAccountRequestSchema.safeParse({
        accountType: 'SAVINGS',
      })
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error.issues).toEqual([
          expect.objectContaining({
            path: ['openingDeposit'],
            message: 'Opening deposit is required when opening a SAVINGS account.',
          }),
        ])
      }
    })

    it('preserves the ERR_INVALID_DEPOSIT_AMOUNT marker on openingDeposit after superRefine', () => {
      expect(resolveInvalidAmountErrorCode(createAccountRequestSchema, ['openingDeposit'])).toBe(
        'ERR_INVALID_DEPOSIT_AMOUNT',
      )
    })

    it('rejects unknown keys, invalid account types, and numeric openingDeposit', () => {
      expect(
        createAccountRequestSchema.safeParse({
          accountType: 'CURRENT',
          overdraftLimit: '500.00',
        }).success,
      ).toBe(false)

      expect(
        createAccountRequestSchema.safeParse({
          accountType: 'CHECKING',
        }).success,
      ).toBe(false)

      expect(
        createAccountRequestSchema.safeParse({
          accountType: 'SAVINGS',
          openingDeposit: 100,
        }).success,
      ).toBe(false)
    })
  })

  describe('accountResponseSchema', () => {
    it('validates canonical account payload and strips extra fields', () => {
      const parsed = accountResponseSchema.parse({
        accountId: VALID_ACCOUNT_ID,
        accountNumber: 'SIGMA-000001',
        userId: VALID_USER_ID,
        accountType: 'CURRENT',
        accountStatus: 'ACTIVE',
        currency: 'USD',
        balance: '1250.0000',
        availableBalance: '1750.0000',
        overdraftLimit: '500.0000',
        minBalanceFloor: '0.0000',
        interestRate: '0.0000',
        trustTier: 'LOW',
        version: 4,
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-10T18:00:00.000Z',
        internalLedgerFlag: 'strip-me',
      })

      expect('internalLedgerFlag' in parsed).toBe(false)
    })
  })

  describe('deposit and withdrawal schemas', () => {
    it('accepts boundary decimal strings and rejects invalid amounts or unknown keys', () => {
      expect(createDepositRequestSchema.safeParse({ amount: '50000.00' }).success).toBe(true)
      expect(createWithdrawalRequestSchema.safeParse({ amount: '2000.00' }).success).toBe(true)

      expect(createDepositRequestSchema.safeParse({ amount: '0.00' }).success).toBe(false)
      expect(createWithdrawalRequestSchema.safeParse({ amount: '10.999' }).success).toBe(false)
      expect(createWithdrawalRequestSchema.safeParse({ amount: 500 }).success).toBe(false)
      expect(
        createDepositRequestSchema.safeParse({ amount: '100.00', currency: 'USD' }).success,
      ).toBe(false)
    })
  })

  describe('query and path parameter schemas', () => {
    it('applies pagination defaults and rejects unknown query parameters', () => {
      const myAccounts = listMyAccountsQuerySchema.parse({})
      expect(myAccounts.page).toBe(1)
      expect(myAccounts.pageSize).toBe(20)

      expect(listMyAccountsQuerySchema.safeParse({ page: '1', unknownKey: 'x' }).success).toBe(
        false,
      )
      expect(accountIdParamSchema.safeParse({ accountId: VALID_ACCOUNT_ID }).success).toBe(true)
      expect(accountIdParamSchema.safeParse({ accountId: 'not-a-uuid' }).success).toBe(false)

      const historyQuery = transactionHistoryQuerySchema.parse({
        accountId: VALID_ACCOUNT_ID,
        transactionType: 'TRANSFER',
        from: '2026-12-01T00:00:00.000Z',
        to: '2026-12-10T23:59:59.999Z',
      })
      expect(historyQuery.pageSize).toBe(20)

      expect(
        transactionHistoryResponseSchema.safeParse({
          object: 'list',
          data: [
            {
              transactionId: '770e8400-e29b-41d4-a716-446655440002',
              fromAccountId: VALID_ACCOUNT_ID,
              toAccountId: null,
              merchantId: '990e8400-e29b-41d4-a716-446655440004',
              invoiceReference: 'INV-2026-12-88412',
              amount: '145.7500',
              feeAmount: '0.0000',
              totalAmount: '145.7500',
              currency: 'USD',
              transactionType: 'PAYMENT',
              status: 'PENDING_SETTLEMENT',
              referenceNote: null,
              amlFlagged: false,
              balanceAfter: null,
              createdAt: '2026-12-10T18:30:00.000Z',
              settledAt: null,
            },
          ],
          nextCursor: null,
          hasMore: false,
        }).success,
      ).toBe(true)
    })
  })
})
