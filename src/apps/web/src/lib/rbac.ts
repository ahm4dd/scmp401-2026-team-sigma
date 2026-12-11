import { roleSchema } from '@workspace/contracts/common'

import type { RoleValue } from '@workspace/contracts/common'

export const ROLES = Object.freeze({ ...roleSchema.enum })

export type Role = RoleValue

export function hasAllowedRole(role: Role | undefined, allowed: readonly Role[]): boolean {
  return role !== undefined && allowed.includes(role)
}
