import { describe, expect, it, vi } from 'vitest'

import { TransactionsController } from '@/modules/accounts/presentation/controllers/transactions.controller.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

import type { AccountsService } from '@/modules/accounts/application/services/accounts.service.js'
import type { TransactionHistoryResponse } from '@workspace/contracts/accounts'
import type { Request, Response } from 'express'
import type { ClsService } from 'nestjs-cls'

describe('transactions controller', () => {
  it('delegates query filters to AccountsService and sets Cache-Control: no-store', async () => {
    const responseBody: TransactionHistoryResponse = {
      object: 'list',
      data: [],
      nextCursor: null,
      hasMore: false,
    }
    const service = {
      getTransactionHistory: vi.fn().mockResolvedValue(responseBody),
    } as unknown as AccountsService
    const cls = { getId: () => 'req-123' } as unknown as ClsService
    const controller = new TransactionsController(service, cls)

    const headers = new Map<string, string>()
    const res = {
      setHeader: vi.fn((k: string, v: string) => headers.set(k, v)),
    } as unknown as Response
    const req = {
      user: { userId: 'user-1', role: Role.CUSTOMER },
      headers: { 'x-request-id': 'req-123' },
    } as unknown as Request

    const out = await controller.getTransactionHistory({ pageSize: 25 }, req, res)
    expect(out).toEqual(responseBody)
    expect(headers.get('Cache-Control')).toBe('no-store')
    expect(service.getTransactionHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'user-1',
        actorRole: Role.CUSTOMER,
        requestId: 'req-123',
        pageSize: 25,
      }),
    )
  })
})
