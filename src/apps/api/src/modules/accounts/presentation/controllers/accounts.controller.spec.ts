import { HttpStatus } from '@nestjs/common'
import { describe, expect, it, vi } from 'vitest'

import { AccountsController } from '@/modules/accounts/presentation/controllers/accounts.controller.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

import type { AccountsService } from '@/modules/accounts/application/services/accounts.service.js'
import type {
  AccountResponse,
  DepositResponse,
  WithdrawalResponse,
} from '@workspace/contracts/accounts'
import type { Request, Response } from 'express'
import type { ClsService } from 'nestjs-cls'

const ACCOUNT_ID = '00000000-0000-4000-8000-000000000001'
const USER_ID = '00000000-0000-4000-8000-000000000010'
const IDEM_KEY = '11111111-1111-4111-8111-111111111111'

function makeCls(id = 'req-cls-1'): ClsService {
  return { getId: () => id } as unknown as ClsService
}

function makeAccountDto(version = 3): AccountResponse {
  return {
    accountId: ACCOUNT_ID,
    accountNumber: 'SIGMA-0001',
    userId: USER_ID,
    accountType: 'CURRENT',
    accountStatus: 'ACTIVE',
    currency: 'USD',
    balance: '500.0000',
    availableBalance: '700.0000',
    overdraftLimit: '200.0000',
    minBalanceFloor: '0.0000',
    interestRate: '0.0000',
    trustTier: 'MEDIUM',
    version,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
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

describe('accounts controller', () => {
  it('createAccount sets ETag and Cache-Control headers', async () => {
    const dto = makeAccountDto(1)
    const service = {
      createAccount: vi.fn().mockResolvedValue(dto),
    } as unknown as AccountsService
    const controller = new AccountsController(service, makeCls())
    const req = {
      user: { userId: USER_ID, role: Role.CUSTOMER },
      headers: { 'x-request-id': 'req-1' },
    } as unknown as Request
    const { res, headers } = makeMockRes()

    const out = await controller.createAccount({ accountType: 'CURRENT' }, req, res)
    expect(out).toEqual(dto)
    expect(headers.get('ETag')).toBe('"v1"')
    expect(headers.get('Cache-Control')).toBe('no-store')
  })

  it('listMyAccounts delegates pagination/filters and sets no-store header', async () => {
    const payload = {
      object: 'list',
      data: [makeAccountDto()],
      page: 1,
      pageSize: 20,
      total: 1,
      hasMore: false,
    }
    const service = {
      listMyAccounts: vi.fn().mockResolvedValue(payload),
    } as unknown as AccountsService
    const controller = new AccountsController(service, makeCls())
    const req = {
      user: { userId: USER_ID, role: Role.CUSTOMER },
      headers: {},
    } as unknown as Request
    const { res, headers } = makeMockRes()

    const out = await controller.listMyAccounts(
      { page: 1, pageSize: 20, accountType: 'CURRENT' },
      req,
      res,
    )
    expect(out).toEqual(payload)
    expect(headers.get('Cache-Control')).toBe('no-store')
  })

  it('getAccountById returns DTO with ETag or 304 on matching If-None-Match (*, exact, array)', async () => {
    const dto = makeAccountDto(4)
    const service = {
      getAccountById: vi.fn().mockResolvedValue(dto),
    } as unknown as AccountsService
    const controller = new AccountsController(service, makeCls())

    // No If-None-Match -> 200 DTO + ETag
    const { res: res1, headers: h1, getStatus: s1 } = makeMockRes()
    const out1 = await controller.getAccountById(
      ACCOUNT_ID,
      { user: { userId: USER_ID, role: Role.CUSTOMER }, headers: {} } as unknown as Request,
      res1,
    )
    expect(out1).toEqual(dto)
    expect(h1.get('ETag')).toBe('"v4"')
    expect(s1()).toBeUndefined()

    // Matching If-None-Match header (array form) -> 304 + undefined
    const { res: res2, getStatus: s2 } = makeMockRes()
    const out2 = await controller.getAccountById(
      ACCOUNT_ID,
      {
        user: { userId: USER_ID, role: Role.CUSTOMER },
        headers: { 'if-none-match': ['"v2"', '"v4"'] },
      } as unknown as Request,
      res2,
    )
    expect(out2).toBeUndefined()
    expect(s2()).toBe(HttpStatus.NOT_MODIFIED)

    // Wildcard If-None-Match -> 304
    const { res: res3, getStatus: s3 } = makeMockRes()
    const out3 = await controller.getAccountById(
      ACCOUNT_ID,
      {
        user: { userId: USER_ID, role: Role.CUSTOMER },
        headers: { 'if-none-match': '*' },
      } as unknown as Request,
      res3,
    )
    expect(out3).toBeUndefined()
    expect(s3()).toBe(HttpStatus.NOT_MODIFIED)
  })

  it('createDeposit handles fresh commit and idempotent replay headers', async () => {
    const depBody: DepositResponse = {
      transactionId: 'tx-1',
      accountId: ACCOUNT_ID,
      transactionType: 'DEPOSIT',
      status: 'COMPLETED',
      amount: '100.0000',
      currency: 'USD',
      balanceAfter: '600.0000',
      amlFlagged: false,
      referenceNote: null,
      createdAt: '2026-12-01T00:00:00.000Z',
    }
    const service = {
      deposit: vi
        .fn()
        .mockResolvedValueOnce({ replayed: false, status: 201, body: depBody })
        .mockResolvedValueOnce({ replayed: true, status: 201, body: depBody }),
    } as unknown as AccountsService
    const controller = new AccountsController(service, makeCls())
    const req = {
      user: { userId: USER_ID, role: Role.CUSTOMER },
      headers: { 'x-idempotency-key': IDEM_KEY },
      method: 'POST',
      path: `/api/v1/accounts/${ACCOUNT_ID}/deposits`,
    } as unknown as Request

    const { res: r1, headers: h1 } = makeMockRes()
    expect(await controller.createDeposit(ACCOUNT_ID, { amount: '100.0000' }, req, r1)).toEqual(
      depBody,
    )
    expect(h1.get('Idempotent-Replayed')).toBeUndefined()

    const { res: r2, headers: h2, getStatus: s2 } = makeMockRes()
    expect(await controller.createDeposit(ACCOUNT_ID, { amount: '100.0000' }, req, r2)).toEqual(
      depBody,
    )
    expect(h2.get('Idempotent-Replayed')).toBe('true')
    expect(s2()).toBe(201)
  })

  it('createWithdrawal handles fresh commit and idempotent replay headers', async () => {
    const wdBody: WithdrawalResponse = {
      transactionId: 'tx-2',
      accountId: ACCOUNT_ID,
      transactionType: 'WITHDRAWAL',
      status: 'COMPLETED',
      amount: '50.0000',
      currency: 'USD',
      balanceAfter: '450.0000',
      amlFlagged: false,
      referenceNote: null,
      createdAt: '2026-12-01T00:00:00.000Z',
    }
    const service = {
      withdraw: vi
        .fn()
        .mockResolvedValueOnce({ replayed: false, status: 201, body: wdBody })
        .mockResolvedValueOnce({ replayed: true, status: 201, body: wdBody }),
    } as unknown as AccountsService
    const controller = new AccountsController(service, makeCls())
    const req = {
      user: { userId: USER_ID, role: Role.CUSTOMER },
      headers: { 'x-idempotency-key': IDEM_KEY },
      method: 'POST',
      path: `/api/v1/accounts/${ACCOUNT_ID}/withdrawals`,
    } as unknown as Request

    const { res: r1, headers: h1 } = makeMockRes()
    expect(await controller.createWithdrawal(ACCOUNT_ID, { amount: '50.0000' }, req, r1)).toEqual(
      wdBody,
    )
    expect(h1.get('Idempotent-Replayed')).toBeUndefined()

    const { res: r2, headers: h2, getStatus: s2 } = makeMockRes()
    expect(await controller.createWithdrawal(ACCOUNT_ID, { amount: '50.0000' }, req, r2)).toEqual(
      wdBody,
    )
    expect(h2.get('Idempotent-Replayed')).toBe('true')
    expect(s2()).toBe(201)
  })
})
