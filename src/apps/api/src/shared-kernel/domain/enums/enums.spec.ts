import { describe, expect, it } from 'vitest'

import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

describe('shared-kernel domain enums', () => {
  it('exports the canonical RBAC roles', () => {
    expect(Role).toEqual({
      CUSTOMER: 'CUSTOMER',
      BANK_STAFF: 'BANK_STAFF',
      ADMIN_AUDITOR: 'ADMIN_AUDITOR',
    })
  })

  it('exports the canonical account types', () => {
    expect(AccountType).toEqual({
      CURRENT: 'CURRENT',
      SAVINGS: 'SAVINGS',
    })
  })
})
