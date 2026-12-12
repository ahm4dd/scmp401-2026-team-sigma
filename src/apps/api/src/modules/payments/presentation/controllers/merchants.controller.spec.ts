import { describe, expect, it, vi } from 'vitest'

import { MerchantsController } from '@/modules/payments/presentation/controllers/merchants.controller.js'

import type { PaymentsService } from '@/modules/payments/application/services/payments.service.js'
import type { Response } from 'express'

describe('merchants controller', () => {
  it('forwards optional category filter, sets Cache-Control: no-store, and returns paginated merchants', async () => {
    const payload = {
      object: 'list' as const,
      data: [
        {
          merchantId: '11111111-1111-4111-8111-111111111111',
          merchantCode: 'UTIL-01',
          name: 'City Power',
          category: 'UTILITIES',
          feeAmount: '1.5000',
          currency: 'USD' as const,
          active: true,
        },
      ],
      page: 1,
      pageSize: 20,
      total: 1,
      hasMore: false,
    }
    const listMerchants = vi.fn().mockResolvedValue(payload)
    const service = { listMerchants } as unknown as PaymentsService
    const controller = new MerchantsController(service)

    const setHeader = vi.fn()
    const res = { setHeader } as unknown as Response

    const withoutCategory = await controller.listMerchants(
      { page: 1, pageSize: 20, activeOnly: true },
      res,
    )
    expect(withoutCategory).toEqual(payload)
    expect(listMerchants).toHaveBeenCalledWith({ page: 1, pageSize: 20, activeOnly: true })
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store')

    const withCategory = await controller.listMerchants(
      { page: 1, pageSize: 10, activeOnly: false, category: 'UTILITIES' },
      res,
    )
    expect(withCategory).toEqual(payload)
    expect(listMerchants).toHaveBeenCalledWith({
      page: 1,
      pageSize: 10,
      activeOnly: false,
      category: 'UTILITIES',
    })
  })
})
