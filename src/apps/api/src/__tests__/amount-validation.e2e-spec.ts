import { Body, Controller, HttpCode, Module, Post } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  createDepositRequestSchema,
  createWithdrawalRequestSchema,
} from '@workspace/contracts/accounts'
import { createPaymentRequestSchema } from '@workspace/contracts/payments'
import { createTransferRequestSchema } from '@workspace/contracts/transfers'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { configureApp } from '@/create-app.js'

import type { NestExpressApplication } from '@nestjs/platform-express'
import type { CreateDepositRequest, CreateWithdrawalRequest } from '@workspace/contracts/accounts'
import type { CreatePaymentRequest } from '@workspace/contracts/payments'
import type { CreateTransferRequest } from '@workspace/contracts/transfers'

const FROM_ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const TO_ACCOUNT_ID = '660e8400-e29b-41d4-a716-446655440001'
const MERCHANT_ID = '990e8400-e29b-41d4-a716-446655440004'

/**
 * Test-only routes that bind the real request contracts. No /api/v1 money controllers exist
 * yet (S3-21), so these prove the global pipe mapping over HTTP without touching a database.
 */
@Controller('amount-probe')
class AmountProbeController {
  @Post('deposits')
  @HttpCode(200)
  deposit(@Body({ schema: createDepositRequestSchema }) body: CreateDepositRequest) {
    return { accepted: body.amount }
  }

  @Post('withdrawals')
  @HttpCode(200)
  withdraw(@Body({ schema: createWithdrawalRequestSchema }) body: CreateWithdrawalRequest) {
    return { accepted: body.amount }
  }

  @Post('transfers')
  @HttpCode(200)
  transfer(@Body({ schema: createTransferRequestSchema }) body: CreateTransferRequest) {
    return { accepted: body.amount }
  }

  @Post('payments')
  @HttpCode(200)
  pay(@Body({ schema: createPaymentRequestSchema }) body: CreatePaymentRequest) {
    return { accepted: body.amount }
  }
}

@Module({
  imports: [AppModule],
  controllers: [AmountProbeController],
})
class AmountProbeModule {}

const ROUTES = [
  {
    name: 'deposit',
    path: '/api/v1/amount-probe/deposits',
    baseBody: {},
    code: 'ERR_INVALID_DEPOSIT_AMOUNT',
    detail: 'Deposit amount must be positive with at most 2 decimal places.',
  },
  {
    name: 'withdrawal',
    path: '/api/v1/amount-probe/withdrawals',
    baseBody: {},
    code: 'ERR_INVALID_AMOUNT',
    detail: 'Amount must be positive with at most 2 decimal places.',
  },
  {
    name: 'transfer',
    path: '/api/v1/amount-probe/transfers',
    baseBody: { fromAccountId: FROM_ACCOUNT_ID, toAccountId: TO_ACCOUNT_ID },
    code: 'ERR_INVALID_AMOUNT',
    detail: 'Amount must be positive with at most 2 decimal places.',
  },
  {
    name: 'payment',
    path: '/api/v1/amount-probe/payments',
    baseBody: {
      fromAccountId: FROM_ACCOUNT_ID,
      merchantId: MERCHANT_ID,
      invoiceReference: 'INV-2026-12-88412',
    },
    code: 'ERR_INVALID_AMOUNT',
    detail: 'Amount must be positive with at most 2 decimal places.',
  },
] as const

describe('amount error codes over http (UR-4..UR-7, SR-3.1, SR-3.2, SR-3.4, SR-3.5, UC-05)', () => {
  let app: NestExpressApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AmountProbeModule],
    }).compile()

    app = moduleRef.createNestApplication<NestExpressApplication>()
    configureApp(app)
    await app.init()
  })

  afterAll(async () => {
    if (app) {
      await app.close()
    }
  })

  describe.each(ROUTES)('$name', ({ path, baseBody, code, detail }) => {
    it.each(['0.01', '10.12'])('accepts amount %s', async (amount) => {
      const res = await request(app.getHttpServer())
        .post(path)
        .send({ ...baseBody, amount })
        .expect(200)

      expect(res.body).toEqual({ accepted: amount })
    })

    it.each(['0.00', '10.123', '-5', 'abc', '', '1000000000000000'])(
      'rejects amount %j with 422 and the SRS code',
      async (amount) => {
        const res = await request(app.getHttpServer())
          .post(path)
          .send({ ...baseBody, amount })
          .expect(422)

        expect(res.headers['content-type']).toContain('application/problem+json')
        expect(res.headers['cache-control']).toBe('no-store')
        expect(res.body).toEqual({
          type: `https://bank.sigma.local/problems/${code}`,
          title: 'Unprocessable Entity',
          status: 422,
          detail,
          instance: path,
          errorCode: code,
          requestId: res.headers['x-request-id'],
          timestamp: expect.any(String),
        })
      },
    )

    it('returns ERR_VALIDATION_FAILED for a missing amount', async () => {
      const res = await request(app.getHttpServer()).post(path).send(baseBody).expect(422)

      expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED')
      expect(res.body.errors).toEqual([{ pointer: '/amount', detail: expect.any(String) }])
    })

    it('returns ERR_VALIDATION_FAILED with all pointers when another field also fails', async () => {
      const res = await request(app.getHttpServer())
        .post(path)
        .send({ ...baseBody, amount: '-50.999', extra: true })
        .expect(422)

      expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED')
      expect(res.body.errors.map((issue: { pointer: string }) => issue.pointer)).toEqual(
        expect.arrayContaining(['/amount', '/']),
      )
      expect(JSON.stringify(res.body)).not.toContain('-50.999')
    })
  })
})
