import { Body, Controller, HttpCode, Module, Post } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import {
  createAccountRequestSchema,
  createDepositRequestSchema,
  createWithdrawalRequestSchema,
} from '@workspace/contracts/accounts'
import { stepUpMfaRequestSchema } from '@workspace/contracts/auth'
import { createPaymentRequestSchema } from '@workspace/contracts/payments'
import { createTransferRequestSchema } from '@workspace/contracts/transfers'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { configureApp } from '@/create-app.js'
import { Public } from '@/shared-kernel/infrastructure/decorators/public.decorator.js'

import type { NestExpressApplication } from '@nestjs/platform-express'
import type {
  CreateAccountRequest,
  CreateDepositRequest,
  CreateWithdrawalRequest,
} from '@workspace/contracts/accounts'
import type { StepUpMfaRequest } from '@workspace/contracts/auth'
import type { CreatePaymentRequest } from '@workspace/contracts/payments'
import type { CreateTransferRequest } from '@workspace/contracts/transfers'

const FROM_ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const TO_ACCOUNT_ID = '660e8400-e29b-41d4-a716-446655440001'
const MERCHANT_ID = '990e8400-e29b-41d4-a716-446655440004'

/**
 * Test-only routes that bind the real request contracts. No /api/v1 money controllers exist
 * yet (S3-21), so these prove the global pipe mapping over HTTP without touching a database.
 */
@Public()
@Controller('amount-probe')
class AmountProbeController {
  @Post('accounts')
  @HttpCode(200)
  createAccount(@Body({ schema: createAccountRequestSchema }) body: CreateAccountRequest) {
    return { accepted: body.openingDeposit ?? null }
  }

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

  @Post('step-up')
  @HttpCode(200)
  stepUp(@Body({ schema: stepUpMfaRequestSchema }) body: StepUpMfaRequest) {
    return { accepted: body.action === 'TRANSFER' ? body.amount : null }
  }
}

@Module({
  imports: [AppModule],
  controllers: [AmountProbeController],
})
class AmountProbeModule {}

const VALID_AMOUNTS = ['0.01', '10.12', '100.00'] as const

const INVALID_AMOUNT_STRINGS = [
  '0.00',
  '0',
  '10.123',
  '-5',
  '+10.00',
  '1e2',
  'abc',
  '',
  '1000000000000000',
] as const

const ROUTES = [
  {
    name: 'deposit',
    path: '/api/v1/amount-probe/deposits',
    field: 'amount',
    baseBody: {},
    code: 'ERR_INVALID_DEPOSIT_AMOUNT',
    detail: 'Deposit amount must be positive with at most 2 decimal places.',
  },
  {
    name: 'account openingDeposit',
    path: '/api/v1/amount-probe/accounts',
    field: 'openingDeposit',
    baseBody: { accountType: 'SAVINGS' },
    code: 'ERR_INVALID_DEPOSIT_AMOUNT',
    detail: 'Deposit amount must be positive with at most 2 decimal places.',
  },
  {
    name: 'withdrawal',
    path: '/api/v1/amount-probe/withdrawals',
    field: 'amount',
    baseBody: {},
    code: 'ERR_INVALID_AMOUNT',
    detail: 'Amount must be positive with at most 2 decimal places.',
  },
  {
    name: 'transfer',
    path: '/api/v1/amount-probe/transfers',
    field: 'amount',
    baseBody: { fromAccountId: FROM_ACCOUNT_ID, toAccountId: TO_ACCOUNT_ID },
    code: 'ERR_INVALID_AMOUNT',
    detail: 'Amount must be positive with at most 2 decimal places.',
  },
  {
    name: 'payment',
    path: '/api/v1/amount-probe/payments',
    field: 'amount',
    baseBody: {
      fromAccountId: FROM_ACCOUNT_ID,
      merchantId: MERCHANT_ID,
      invoiceReference: 'INV-2026-12-88412',
    },
    code: 'ERR_INVALID_AMOUNT',
    detail: 'Amount must be positive with at most 2 decimal places.',
  },
] as const

const REQUIRED_AMOUNT_ROUTES = ROUTES.filter((route) => route.field === 'amount')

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

  describe.each(ROUTES)('$name', ({ path, field, baseBody, code, detail }) => {
    it.each(VALID_AMOUNTS)('accepts amount %s', async (amount) => {
      const res = await request(app.getHttpServer())
        .post(path)
        .send({ ...baseBody, [field]: amount })
        .expect(200)

      expect(res.body).toEqual({ accepted: amount })
    })

    it.each(INVALID_AMOUNT_STRINGS)(
      'rejects amount %j with 422 and the SRS code',
      async (amount) => {
        const res = await request(app.getHttpServer())
          .post(path)
          .send({ ...baseBody, [field]: amount })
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

    it('returns ERR_VALIDATION_FAILED for a non-string numeric amount', async () => {
      const res = await request(app.getHttpServer())
        .post(path)
        .send({ ...baseBody, [field]: 100 })
        .expect(422)

      expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED')
      expect(res.body.errors).toEqual([{ pointer: `/${field}`, detail: expect.any(String) }])
      expect(res.body.detail).not.toContain('100')
      expect(JSON.stringify(res.body.errors)).not.toContain('100')
    })

    it('returns ERR_VALIDATION_FAILED with all pointers when an unknown key also fails', async () => {
      const res = await request(app.getHttpServer())
        .post(path)
        .send({ ...baseBody, [field]: '-50.999', extra: true })
        .expect(422)

      expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED')
      expect(res.body.errors.map((issue: { pointer: string }) => issue.pointer)).toEqual(
        expect.arrayContaining([`/${field}`, '/']),
      )
      expect(JSON.stringify(res.body)).not.toContain('-50.999')
    })
  })

  it.each(REQUIRED_AMOUNT_ROUTES)(
    'returns ERR_VALIDATION_FAILED for a missing amount on $name',
    async ({ path, baseBody }) => {
      const res = await request(app.getHttpServer()).post(path).send(baseBody).expect(422)

      expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED')
      expect(res.body.errors).toEqual([{ pointer: '/amount', detail: expect.any(String) }])
    },
  )

  it('accepts omitted optional openingDeposit on account creation', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/amount-probe/accounts')
      .send({ accountType: 'CURRENT' })
      .expect(200)

    expect(res.body).toEqual({ accepted: null })
  })

  it('returns ERR_VALIDATION_FAILED with both pointers when a typed field and amount both fail', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/amount-probe/transfers')
      .send({
        fromAccountId: FROM_ACCOUNT_ID,
        toAccountId: 'not-a-uuid-secret',
        amount: '-50.999',
      })
      .expect(422)

    expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED')
    expect(res.body.errors.map((issue: { pointer: string }) => issue.pointer).toSorted()).toEqual([
      '/amount',
      '/toAccountId',
    ])
    expect(JSON.stringify(res.body)).not.toContain('not-a-uuid-secret')
    expect(JSON.stringify(res.body)).not.toContain('-50.999')
  })

  it('keeps ERR_VALIDATION_FAILED for unmarked moneyAmountInputSchema on step-up MFA', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/amount-probe/step-up')
      .send({
        totpCode: '123456',
        action: 'TRANSFER',
        fromAccountId: FROM_ACCOUNT_ID,
        toAccountId: TO_ACCOUNT_ID,
        amount: '0.00',
      })
      .expect(422)

    expect(res.body.errorCode).toBe('ERR_VALIDATION_FAILED')
    expect(res.body.errors).toEqual([{ pointer: '/amount', detail: expect.any(String) }])
  })

  it('emits ADR 0006 decimal pattern in /openapi.json without leaking error-code markers', async () => {
    const res = await request(app.getHttpServer()).get('/openapi.json').expect(200)

    for (const { path, field } of ROUTES) {
      const schema = res.body.paths[path]?.post?.requestBody?.content?.['application/json']?.schema
      expect(schema).toBeDefined()
      const fieldSchema = schema.properties?.[field]
      expect(fieldSchema).toMatchObject({
        type: 'string',
        pattern: '^(0|[1-9]\\d{0,14})(\\.\\d{1,2})?$',
      })
      expect(JSON.stringify(schema)).not.toContain('ERR_INVALID')
      expect(JSON.stringify(schema)).not.toContain('errorCode')
    }
  })
})
