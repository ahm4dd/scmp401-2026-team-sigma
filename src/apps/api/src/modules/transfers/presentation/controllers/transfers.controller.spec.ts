import { describe, expect, it, vi } from 'vitest'

import { TransfersController } from '@/modules/transfers/presentation/controllers/transfers.controller.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

import type { TransfersService } from '@/modules/transfers/application/services/transfers.service.js'
import type { TransferResponse } from '@workspace/contracts/transfers'
import type { Request, Response } from 'express'
import type { ClsService } from 'nestjs-cls'

const FROM_ID = '00000000-0000-4000-8000-000000000001'
const TO_ID = '00000000-0000-4000-8000-000000000002'
const TRANSFER_ID = '00000000-0000-4000-8000-000000000101'
const IDEM_KEY = '22222222-2222-4222-8222-222222222222'

function makeTransferDto(): TransferResponse {
  return {
    transferId: TRANSFER_ID,
    transactionId: TRANSFER_ID,
    fromAccountId: FROM_ID,
    toAccountId: TO_ID,
    transactionType: 'TRANSFER',
    status: 'COMPLETED',
    amount: '150.0000',
    currency: 'USD',
    balanceAfter: '350.0000',
    amlFlagged: false,
    referenceNote: 'rent',
    createdAt: '2026-12-01T00:00:00.000Z',
  }
}

function makeMockRes() {
  const headers = new Map<string, string>()
  let statusCode: number | undefined
  const res = {
    setHeader: vi.fn((k: string, v: string) => {
      headers.set(k, v)
    }),
    status: vi.fn((code: number) => {
      statusCode = code
      return res
    }),
  } as unknown as Response
  return { res, headers, getStatus: () => statusCode }
}

describe('transfers controller', () => {
  it('createTransfer passes step-up token when present and handles fresh + replayed responses', async () => {
    const dto = makeTransferDto()
    const service = {
      createTransfer: vi
        .fn()
        .mockResolvedValueOnce({ replayed: false, status: 201, body: dto })
        .mockResolvedValueOnce({ replayed: true, status: 201, body: dto })
        .mockResolvedValueOnce({ replayed: false, status: 201, body: dto }),
    } as unknown as TransfersService
    const cls = { getId: () => 'req-1' } as unknown as ClsService
    const controller = new TransfersController(service, cls)

    const req1 = {
      user: { userId: 'user-1', role: Role.CUSTOMER },
      headers: {
        'x-request-id': 'req-1',
        'x-idempotency-key': IDEM_KEY,
        'x-step-up-token': 'step-token-1',
      },
      method: 'POST',
      path: '/api/v1/transfers',
    } as unknown as Request
    const { res: r1, headers: h1 } = makeMockRes()

    const out1 = await controller.createTransfer(
      { fromAccountId: FROM_ID, toAccountId: TO_ID, amount: '150.0000' },
      req1,
      r1,
    )
    expect(out1).toEqual(dto)
    expect(h1.get('Cache-Control')).toBe('no-store')
    expect(h1.get('Idempotent-Replayed')).toBeUndefined()
    expect(service.createTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ stepUpToken: 'step-token-1' }),
    )

    const req2 = {
      user: { userId: 'user-1', role: Role.CUSTOMER },
      headers: { 'x-idempotency-key': IDEM_KEY },
      method: 'POST',
      path: '/api/v1/transfers',
    } as unknown as Request
    const { res: r2, headers: h2, getStatus: s2 } = makeMockRes()
    const out2 = await controller.createTransfer(
      { fromAccountId: FROM_ID, toAccountId: TO_ID, amount: '150.0000' },
      req2,
      r2,
    )
    expect(out2).toEqual(dto)
    expect(h2.get('Idempotent-Replayed')).toBe('true')
    expect(s2()).toBe(201)
    expect(service.createTransfer).toHaveBeenLastCalledWith(
      expect.objectContaining({ stepUpToken: undefined }),
    )

    const { res: r3 } = makeMockRes()
    await controller.createTransfer(
      { fromAccountId: FROM_ID, toAccountNumber: 'SIGMA-000002', amount: '150.00' },
      req1,
      r3,
    )
    expect(service.createTransfer).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fromAccountId: FROM_ID,
        toAccountId: undefined,
        toAccountNumber: 'SIGMA-000002',
      }),
    )
  })

  it('getTransferById delegates to TransfersService and sets Cache-Control: no-store', async () => {
    const dto = makeTransferDto()
    const service = {
      getTransferById: vi.fn().mockResolvedValue(dto),
    } as unknown as TransfersService
    const cls = { getId: () => 'req-9' } as unknown as ClsService
    const controller = new TransfersController(service, cls)

    const { res, headers } = makeMockRes()
    const out = await controller.getTransferById(
      TRANSFER_ID,
      {
        user: { userId: 'user-1', role: Role.CUSTOMER },
        headers: { 'x-request-id': 'req-9' },
      } as unknown as Request,
      res,
    )
    expect(out).toEqual(dto)
    expect(headers.get('Cache-Control')).toBe('no-store')
    expect(service.getTransferById).toHaveBeenCalledWith({
      transferId: TRANSFER_ID,
      actorId: 'user-1',
      actorRole: Role.CUSTOMER,
      requestId: 'req-9',
    })
  })
})
