import { describe, expect, it, vi } from 'vitest'

import { AdminGovernanceController } from '@/modules/admin/presentation/controllers/admin-governance.controller.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

import type { AdminGovernanceService } from '@/modules/admin/application/services/admin-governance.service.js'
import type { Request, Response } from 'express'
import type { ClsService } from 'nestjs-cls'

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111'
const ACTOR_ID = '22222222-2222-4222-8222-222222222222'

describe('admin governance controller', () => {
  it('parses If-Match and X-Step-Up-Token on freeze and emits strong ETag + Cache-Control: no-store', async () => {
    const freezeAccount = vi.fn().mockResolvedValue({
      accountId: ACCOUNT_ID,
      accountNumber: '1000000001',
      previousStatus: 'ACTIVE',
      accountStatus: 'FROZEN',
      reasonCode: 'FRAUD_SUSPECTED',
      version: 2,
      sessionsRevoked: true,
      actorId: ACTOR_ID,
      updatedAt: '2026-12-12T10:00:00.000Z',
    })
    const unfreezeAccount = vi.fn().mockResolvedValue({
      accountId: ACCOUNT_ID,
      accountNumber: '1000000001',
      previousStatus: 'FROZEN',
      accountStatus: 'ACTIVE',
      reasonCode: 'COMPLIANCE_CLEARED',
      version: 3,
      sessionsRevoked: true,
      actorId: ACTOR_ID,
      updatedAt: '2026-12-12T11:00:00.000Z',
    })
    const service = { freezeAccount, unfreezeAccount } as unknown as AdminGovernanceService
    const cls = { getId: vi.fn().mockReturnValue('req_gov_01') } as unknown as ClsService
    const controller = new AdminGovernanceController(service, cls)

    const setHeader = vi.fn()
    const res = { setHeader } as unknown as Response
    const freezeReq = {
      user: { userId: ACTOR_ID, role: Role.ADMIN_AUDITOR },
      headers: { 'if-match': '"v1"', 'x-step-up-token': 'step_up_abc' },
    } as unknown as Request

    const frozen = await controller.freezeAccount(
      ACCOUNT_ID,
      { reasonCode: 'FRAUD_SUSPECTED', notes: 'Velocity spike' },
      freezeReq,
      res,
    )
    expect(frozen.accountStatus).toBe('FROZEN')
    expect(freezeAccount).toHaveBeenCalledWith({
      accountId: ACCOUNT_ID,
      expectedVersion: 1,
      reasonCode: 'FRAUD_SUSPECTED',
      notes: 'Velocity spike',
      stepUpToken: 'step_up_abc',
      actorId: ACTOR_ID,
      actorRole: Role.ADMIN_AUDITOR,
      requestId: 'req_gov_01',
    })
    expect(setHeader).toHaveBeenCalledWith('ETag', '"v2"')
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store')

    // Optional fields omitted when undefined
    const freezeNoOptionalReq = {
      user: { userId: ACTOR_ID, role: Role.BANK_STAFF },
      headers: { 'if-match': '"v1"' },
    } as unknown as Request
    await controller.freezeAccount(
      ACCOUNT_ID,
      { reasonCode: 'FRAUD_SUSPECTED' },
      freezeNoOptionalReq,
      res,
    )
    expect(freezeAccount).toHaveBeenLastCalledWith({
      accountId: ACCOUNT_ID,
      expectedVersion: 1,
      reasonCode: 'FRAUD_SUSPECTED',
      stepUpToken: undefined,
      actorId: ACTOR_ID,
      actorRole: Role.BANK_STAFF,
      requestId: 'req_gov_01',
    })

    const unfreezeReq = {
      user: { userId: ACTOR_ID, role: Role.BANK_STAFF },
      headers: { 'if-match': '"v2"' },
    } as unknown as Request
    const unfrozen = await controller.unfreezeAccount(
      ACCOUNT_ID,
      { reasonCode: 'COMPLIANCE_CLEARED', complianceReference: 'COMP-2026-09' },
      unfreezeReq,
      res,
    )
    expect(unfrozen.accountStatus).toBe('ACTIVE')
    expect(unfreezeAccount).toHaveBeenCalledWith({
      accountId: ACCOUNT_ID,
      expectedVersion: 2,
      reasonCode: 'COMPLIANCE_CLEARED',
      complianceReference: 'COMP-2026-09',
      actorId: ACTOR_ID,
      actorRole: Role.BANK_STAFF,
      requestId: 'req_gov_01',
    })
    expect(setHeader).toHaveBeenCalledWith('ETag', '"v3"')

    await controller.unfreezeAccount(
      ACCOUNT_ID,
      {
        reasonCode: 'COMPLIANCE_CLEARED',
        complianceReference: 'COMP-2026-10',
        approverNote: 'Verified docs',
      },
      unfreezeReq,
      res,
    )
    expect(unfreezeAccount).toHaveBeenLastCalledWith(
      expect.objectContaining({ approverNote: 'Verified docs' }),
    )
  })
})
