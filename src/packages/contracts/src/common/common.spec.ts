import { describe, expect, it } from 'vitest'

import {
  healthResponseSchema,
  moneyAmountInputSchema,
  moneyAmountOutputSchema,
  problemDetailsSchema,
} from './index.js'

describe('common contract schemas', () => {
  describe('moneyAmountInputSchema', () => {
    it.each(['0.01', '1', '100.00', '2500.5', '999999999999999.99'])(
      'accepts valid positive amount %s',
      (value) => {
        expect(moneyAmountInputSchema.safeParse(value).success).toBe(true)
      },
    )

    it.each(['', '0', '0.0', '0.00', '-10.00', '+10.00', '10.123', '01.00', '1e3', 'abc'])(
      'rejects invalid amount %s',
      (value) => {
        expect(moneyAmountInputSchema.safeParse(value).success).toBe(false)
      },
    )

    it('rejects numeric primitives', () => {
      expect(moneyAmountInputSchema.safeParse(100).success).toBe(false)
    })
  })

  describe('moneyAmountOutputSchema', () => {
    it.each(['0.0000', '1250.0000', '-200.0000', '999999999999999.9999'])(
      'accepts 4-dp output string %s',
      (value) => {
        expect(moneyAmountOutputSchema.safeParse(value).success).toBe(true)
      },
    )

    it.each(['100', '100.00', '100.000', '100.00000', '+100.0000'])(
      'rejects non-4-dp string %s',
      (value) => {
        expect(moneyAmountOutputSchema.safeParse(value).success).toBe(false)
      },
    )
  })

  describe('problemDetailsSchema', () => {
    it('validates a canonical RFC 9457 payload with validation errors', () => {
      const result = problemDetailsSchema.safeParse({
        type: 'https://bank.sigma.local/problems/ERR_VALIDATION_FAILED',
        title: 'Unprocessable Entity',
        status: 422,
        detail: 'Request validation failed.',
        instance: '/api/v1/transfers',
        errorCode: 'ERR_VALIDATION_FAILED',
        requestId: 'req_01JFD0K4X7Z9Q2M8N5P3R6T1V0',
        timestamp: '2026-12-10T18:30:00.000Z',
        errors: [
          {
            pointer: '/amount',
            detail: 'Amount must be a positive decimal string with at most 2 decimal places.',
          },
        ],
      })

      expect(result.success).toBe(true)
    })
  })

  describe('healthResponseSchema', () => {
    it('validates operational health payload', () => {
      const result = healthResponseSchema.safeParse({
        status: 'ok',
        timestamp: '2026-12-10T18:30:00.000Z',
        checks: {
          database: 'up',
          redis: 'unconfigured',
        },
      })

      expect(result.success).toBe(true)
    })
  })
})
