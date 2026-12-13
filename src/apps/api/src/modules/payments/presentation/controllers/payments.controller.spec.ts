import { describe, expect, it, vi } from 'vitest'

import { PaymentsController } from '@/modules/payments/presentation/controllers/payments.controller.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

import type { PaymentsService } from '@/modules/payments/application/services/payments.service.js'
import type { Request, Response } from 'express'
import type { ClsService } from 'nestjs-cls'

const ACTOR_ID = '11111111-1111-4111-8111-111111111111'
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222'
const MERCHANT_ID = '33333333-3333-4333-8333-333333333333'
const PAYMENT_ID = '44444444-4444-4444-8444-444444444444'
const TX_ID = '55555555-5555-4555-8555-555555555555'
const IDEMP_KEY = '66666666-6666-4666-8666-666666666666'

const RECEIPT = {
  paymentId: PAYMENT_ID,
  transactionId: TX_ID,
  fromAccountId: ACCOUNT_ID,
  merchantId: MERCHANT_ID,
  merchantName: 'City Power',
  invoiceReference: 'INV-100',
  transactionType: 'PAYMENT' as const,
  status: 'COMPLETED' as const,
  amount: '50.0000',
  feeAmount: '1.5000',
  totalAmount: '51.5000',
  currency: 'USD' as const,
  balanceAfter: '448.5000',
  amlFlagged: false,
  createdAt: '2026-12-12T10:00:00.000Z',
  settledAt: '2026-12-12T10:00:01.000Z',
}

describe('payments controller', () => {
  it('sets Cache-Control: no-store on fresh createPayment and sets Idempotent-Replayed on replay', async () => {
    const createPayment = vi
      .fn()
      .mockResolvedValueOnce({ replayed: false, body: RECEIPT })
      .mockResolvedValueOnce({ replayed: true, status: 201, body: RECEIPT })
    const getPaymentById = vi.fn().mockResolvedValue(RECEIPT)
    const service = { createPayment, getPaymentById } as unknown as PaymentsService
    const cls = {
      getId: vi.fn().mockReturnValue('req_pay_ctrl_1'),
      get: vi.fn().mockReturnValue(undefined),
    } as unknown as ClsService
    const controller = new PaymentsController(service, cls)

    const setHeader = vi.fn()
    const status = vi.fn()
    const res = { setHeader, status } as unknown as Response
    const req = {
      user: { userId: ACTOR_ID, role: Role.CUSTOMER },
      headers: { 'x-idempotency-key': IDEMP_KEY },
      method: 'POST',
      path: '/api/v1/payments',
    } as unknown as Request
    const body = {
      fromAccountId: ACCOUNT_ID,
      merchantId: MERCHANT_ID,
      invoiceReference: 'INV-100',
      amount: '50.00',
    }

    const fresh = await controller.createPayment(body, req, res)
    expect(fresh).toEqual(RECEIPT)
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store')
    expect(setHeader).not.toHaveBeenCalledWith('Idempotent-Replayed', 'true')

    const replayed = await controller.createPayment(body, req, res)
    expect(replayed).toEqual(RECEIPT)
    expect(setHeader).toHaveBeenCalledWith('Idempotent-Replayed', 'true')
    expect(status).toHaveBeenCalledWith(201)

    const fetched = await controller.getPaymentById(PAYMENT_ID, req, res)
    expect(fetched).toEqual(RECEIPT)
    expect(getPaymentById).toHaveBeenCalledWith({
      paymentId: PAYMENT_ID,
      actorId: ACTOR_ID,
      actorRole: Role.CUSTOMER,
      requestId: 'req_pay_ctrl_1',
    })
  })
})
