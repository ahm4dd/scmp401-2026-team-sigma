import { roleSchema } from '@workspace/contracts/common'
import { describe, expect, it } from 'vitest'

import { hasAllowedRole, ROLES } from './rbac.js'

describe('rbac', () => {
  it('derives ROLES directly from @workspace/contracts roleSchema', () => {
    expect(ROLES).toEqual(roleSchema.enum)
    expect(Object.values(ROLES).toSorted()).toEqual([...roleSchema.options].toSorted())
    expect(Object.isFrozen(ROLES)).toBe(true)
    expect(ROLES.CUSTOMER).toBe('CUSTOMER')
    expect(ROLES.BANK_STAFF).toBe('BANK_STAFF')
    expect(ROLES.ADMIN_AUDITOR).toBe('ADMIN_AUDITOR')
  })

  it('allows roles included in the allowed list', () => {
    expect(hasAllowedRole(ROLES.CUSTOMER, [ROLES.CUSTOMER])).toBe(true)
    expect(hasAllowedRole(ROLES.BANK_STAFF, [ROLES.BANK_STAFF, ROLES.ADMIN_AUDITOR])).toBe(true)
    expect(hasAllowedRole(ROLES.ADMIN_AUDITOR, [ROLES.BANK_STAFF, ROLES.ADMIN_AUDITOR])).toBe(true)
  })

  it('denies roles missing from the allowed list or undefined', () => {
    expect(hasAllowedRole(ROLES.CUSTOMER, [ROLES.BANK_STAFF, ROLES.ADMIN_AUDITOR])).toBe(false)
    expect(hasAllowedRole(undefined, [ROLES.CUSTOMER, ROLES.BANK_STAFF, ROLES.ADMIN_AUDITOR])).toBe(
      false,
    )
    expect(hasAllowedRole(ROLES.CUSTOMER, [])).toBe(false)
  })
})
