import { describe, expect, it } from 'vitest'

import {
  accountNumberSchema,
  currencySchema,
  healthResponseSchema,
  moneyAmountInputSchema,
  moneyAmountOutputSchema,
  problemDetailsSchema,
  rateDecimalOutputSchema,
  readinessResponseSchema,
  uuidV4Schema,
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

  describe('rateDecimalOutputSchema', () => {
    it.each(['0.0000', '0.0250', '0.1000', '0.7500', '1.0000'])(
      'accepts 4-dp rate string %s',
      (value) => {
        expect(rateDecimalOutputSchema.safeParse(value).success).toBe(true)
      },
    )

    it.each(['-0.0250', '0.025', '100.0000', 0.025])('rejects invalid rate %s', (value) => {
      expect(rateDecimalOutputSchema.safeParse(value).success).toBe(false)
    })
  })

  describe('currencySchema and uuidV4Schema', () => {
    it('accepts USD only', () => {
      expect(currencySchema.safeParse('USD').success).toBe(true)
      expect(currencySchema.safeParse('EUR').success).toBe(false)
    })

    it('accepts UUID v4 and rejects non-v4 UUIDs', () => {
      expect(uuidV4Schema.safeParse('550e8400-e29b-41d4-a716-446655440000').success).toBe(true)
      expect(uuidV4Schema.safeParse('550e8400-e29b-11d4-a716-446655440000').success).toBe(false)
      expect(uuidV4Schema.safeParse('not-a-uuid').success).toBe(false)
    })

    it('accepts valid SIGMA account numbers and rejects malformed/partial values', () => {
      expect(accountNumberSchema.safeParse('SIGMA-000001').success).toBe(true)
      expect(accountNumberSchema.safeParse('SIGMA-A1B2C3D4E5F60718').success).toBe(true)
      expect(accountNumberSchema.safeParse('SIGMA-').success).toBe(false)
      expect(accountNumberSchema.safeParse('SIGMA').success).toBe(false)
      expect(accountNumberSchema.safeParse('sigma-000001').success).toBe(false)
      expect(accountNumberSchema.safeParse('SIGMA-000001%').success).toBe(false)
      expect(accountNumberSchema.safeParse('SIGMA-1234567890123456789').success).toBe(false)
    })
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

  describe('healthResponseSchema and readinessResponseSchema', () => {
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

    it('validates 200 ok and 503 error @nestjs/terminus readiness payloads', () => {
      expect(
        readinessResponseSchema.safeParse({
          status: 'ok',
          info: {
            database: { status: 'up' },
            redis: { status: 'up' },
          },
          error: {},
          details: {
            database: { status: 'up' },
            redis: { status: 'up' },
          },
        }).success,
      ).toBe(true)

      expect(
        readinessResponseSchema.safeParse({
          status: 'error',
          info: {
            redis: { status: 'up' },
          },
          error: {
            database: { status: 'down', reason: 'unreachable' },
          },
          details: {
            database: { status: 'down', reason: 'unreachable' },
            redis: { status: 'up' },
          },
        }).success,
      ).toBe(true)

      expect(
        readinessResponseSchema.safeParse({
          status: 'error',
          info: {},
          error: {
            database: { status: 'down', reason: 'unconfigured' },
            redis: { status: 'down', reason: 'unexpected_response' },
          },
          details: {
            database: { status: 'down', reason: 'unconfigured' },
            redis: { status: 'down', reason: 'unexpected_response' },
          },
        }).success,
      ).toBe(true)
    })
  })
})
