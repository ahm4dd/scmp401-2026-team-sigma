import { describe, expect, it, vi } from 'vitest'

import { DrizzleMerchantRepository } from '@/modules/accounts/infrastructure/repositories/drizzle-merchant.repository.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { DrizzleExecutor } from '@/app/database/drizzle-transaction.js'

const MERCHANT_ID = '11111111-1111-4111-8111-111111111111'

const SAMPLE_ROW = {
  merchantId: MERCHANT_ID,
  merchantCode: 'UTIL-POWER-01',
  name: 'Metro Electric Utility',
  category: 'UTILITIES',
  feeAmount: '0.0000',
  currency: 'USD',
  isActive: true,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
}

describe('drizzle merchant repository (ADR 0003)', () => {
  it('throws ERR_INTERNAL when DB_TOKEN is null', async () => {
    const repo = new DrizzleMerchantRepository(null)
    await expect(repo.findById(MERCHANT_ID)).rejects.toMatchObject({
      code: ErrorCode.ERR_INTERNAL,
    })
  })

  it('findById returns mapped record or null and propagates translated DB errors', async () => {
    const limitMock = vi
      .fn()
      .mockResolvedValueOnce([SAMPLE_ROW])
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce({ code: '55P03' })

    const db = {
      select: vi.fn().mockReturnValue({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({ limit: limitMock }),
        }),
      }),
    } as unknown as DrizzleExecutor

    const repo = new DrizzleMerchantRepository(db)
    const found = await repo.findById(MERCHANT_ID)
    expect(found).toMatchObject({
      merchantId: MERCHANT_ID,
      merchantCode: 'UTIL-POWER-01',
      active: true,
    })
    expect(found?.feeAmount.toDb()).toBe('0.0000')
    await expect(repo.findById(MERCHANT_ID)).resolves.toBeNull()
    await expect(repo.findById(MERCHANT_ID)).rejects.toMatchObject({
      code: ErrorCode.ERR_CONCURRENT_TX_CONFLICT,
    })
  })

  it('findPaginated filters by activeOnly & category and returns total count', async () => {
    const selectMock = vi
      .fn()
      .mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockResolvedValue([{ count: 1 }]),
        }),
      })
      .mockReturnValueOnce({
        from: vi.fn().mockReturnValue({
          where: vi.fn().mockReturnValue({
            orderBy: vi.fn().mockReturnValue({
              limit: vi.fn().mockReturnValue({
                offset: vi.fn().mockResolvedValue([SAMPLE_ROW]),
              }),
            }),
          }),
        }),
      })

    const db = { select: selectMock } as unknown as DrizzleExecutor
    const repo = new DrizzleMerchantRepository(db)
    const res = await repo.findPaginated({
      page: 1,
      pageSize: 20,
      activeOnly: true,
      category: 'UTILITIES',
    })

    expect(res.total).toBe(1)
    expect(res.items).toHaveLength(1)
    expect(res.items[0]?.merchantCode).toBe('UTIL-POWER-01')
  })
})
