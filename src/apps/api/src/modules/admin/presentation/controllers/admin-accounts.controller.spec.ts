import { describe, expect, it, vi } from 'vitest'

import { AdminAccountsController } from '@/modules/admin/presentation/controllers/admin-accounts.controller.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

import type { AdminGovernanceService } from '@/modules/admin/application/services/admin-governance.service.js'
import type { Request, Response } from 'express'
import type { ClsService } from 'nestjs-cls'

const ACTOR_ID = '33333333-3333-4333-8333-333333333333'
const USER_ID = '11111111-1111-4111-8111-111111111111'

describe('admin accounts controller', () => {
  it('delegates exact lookup to AdminGovernanceService and sets Cache-Control: no-store', async () => {
    const expected = { object: 'list' as const, data: [], total: 0 }
    const lookupAccounts = vi.fn().mockResolvedValue(expected)
    const service = { lookupAccounts } as unknown as AdminGovernanceService
    const cls = { getId: vi.fn().mockReturnValue('req_admin_lookup') } as unknown as ClsService
    const controller = new AdminAccountsController(service, cls)

    const setHeader = vi.fn()
    const res = { setHeader } as unknown as Response
    const req = {
      user: { userId: ACTOR_ID, role: Role.BANK_STAFF },
      headers: { 'x-request-id': 'req_admin_lookup' },
    } as unknown as Request

    const out = await controller.lookupAccounts({ userId: USER_ID }, req, res)

    expect(out).toEqual(expected)
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store')
    expect(lookupAccounts).toHaveBeenCalledWith({
      accountNumber: undefined,
      userId: USER_ID,
      actorId: ACTOR_ID,
      actorRole: Role.BANK_STAFF,
      requestId: 'req_admin_lookup',
    })
  })
})
