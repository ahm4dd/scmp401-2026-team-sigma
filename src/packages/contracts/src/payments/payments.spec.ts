import { describe, expect, it } from 'vitest'

import {
  createPaymentRequestSchema,
  listMerchantsQuerySchema,
  merchantListResponseSchema,
  paymentIdParamSchema,
  paymentResponseSchema,
} from './index.js'

const ACCOUNT_A = '550e8400-e29b-41d4-a716-446655440000'
const MERCHANT_ID = '990e8400-e29b-41d4-a716-446655440004'
const PAYMENT_ID = '880e8400-e29b-41d4-a716-446655440003'
const TX_ID = 'aa0e8400-e29b-41d4-a716-446655440005'

describe('payments contract schemas', () => {
  describe('createPaymentRequestSchema', () => {
    it('accepts valid merchant payment payload', () => {
      expect(
        createPaymentRequestSchema.safeParse({
          fromAccountId: ACCOUNT_A,
          merchantId: MERCHANT_ID,
          invoiceReference: 'INV-2026-12-88412',
          amount: '145.75',
        }).success,
      ).toBe(true)
    })

    it('rejects unknown keys, numeric money, and blank invoiceReference', () => {
      expect(
        createPaymentRequestSchema.safeParse({
          fromAccountId: ACCOUNT_A,
          merchantId: MERCHANT_ID,
          invoiceReference: 'INV-1',
          amount: '145.75',
          feeAmount: '0.00',
        }).success,
      ).toBe(false)

      expect(
        createPaymentRequestSchema.safeParse({
          fromAccountId: ACCOUNT_A,
          merchantId: MERCHANT_ID,
          invoiceReference: '   ',
          amount: '145.75',
        }).success,
      ).toBe(false)

      expect(
        createPaymentRequestSchema.safeParse({
          fromAccountId: ACCOUNT_A,
          merchantId: MERCHANT_ID,
          invoiceReference: 'INV-1',
          amount: 145.75,
        }).success,
      ).toBe(false)
    })
  })

  describe('merchant and payment response schemas', () => {
    it('validates merchant query, merchant list, and payment receipt', () => {
      const query = listMerchantsQuerySchema.parse({})
      expect(query.activeOnly).toBe(true)
      expect(query.page).toBe(1)

      expect(
        merchantListResponseSchema.safeParse({
          object: 'list',
          data: [
            {
              merchantId: MERCHANT_ID,
              merchantCode: 'UTIL-POWER-01',
              name: 'Metro Electric Utility',
              category: 'UTILITIES',
              feeAmount: '0.0000',
              currency: 'USD',
              active: true,
            },
          ],
          page: 1,
          pageSize: 20,
          total: 1,
          hasMore: false,
        }).success,
      ).toBe(true)

      expect(paymentIdParamSchema.safeParse({ paymentId: PAYMENT_ID }).success).toBe(true)

      expect(
        paymentResponseSchema.safeParse({
          paymentId: PAYMENT_ID,
          transactionId: TX_ID,
          fromAccountId: ACCOUNT_A,
          merchantId: MERCHANT_ID,
          merchantName: 'Metro Electric Utility',
          invoiceReference: 'INV-2026-12-88412',
          transactionType: 'PAYMENT',
          status: 'COMPLETED',
          amount: '145.7500',
          feeAmount: '0.0000',
          totalAmount: '145.7500',
          currency: 'USD',
          balanceAfter: '1104.2500',
          amlFlagged: false,
          createdAt: '2026-12-10T18:30:00.000Z',
          settledAt: '2026-12-10T18:30:02.120Z',
        }).success,
      ).toBe(true)

      expect(
        paymentResponseSchema.safeParse({
          paymentId: PAYMENT_ID,
          transactionId: TX_ID,
          fromAccountId: ACCOUNT_A,
          merchantId: MERCHANT_ID,
          merchantName: 'Metro Electric Utility',
          invoiceReference: 'INV-2026-12-88412',
          transactionType: 'PAYMENT',
          status: 'PENDING_SETTLEMENT',
          amount: '145.7500',
          feeAmount: '0.0000',
          totalAmount: '145.7500',
          currency: 'USD',
          balanceAfter: null,
          amlFlagged: false,
          createdAt: '2026-12-10T18:30:00.000Z',
          settledAt: null,
        }).success,
      ).toBe(true)
    })

    it('parses activeOnly query boolean strings strictly without Boolean("false") coercion bug', () => {
      expect(listMerchantsQuerySchema.parse({ activeOnly: 'false' }).activeOnly).toBe(false)
      expect(listMerchantsQuerySchema.parse({ activeOnly: 'FALSE' }).activeOnly).toBe(false)
      expect(listMerchantsQuerySchema.parse({ activeOnly: 'true' }).activeOnly).toBe(true)
      expect(listMerchantsQuerySchema.parse({ activeOnly: false }).activeOnly).toBe(false)
      expect(listMerchantsQuerySchema.parse({ activeOnly: undefined }).activeOnly).toBe(true)

      for (const invalid of ['yes', '0', 'abc', '']) {
        expect(listMerchantsQuerySchema.safeParse({ activeOnly: invalid }).success).toBe(false)
      }
    })
  })
})
