export const ROLES = {
  CUSTOMER: 'CUSTOMER',
  BANK_STAFF: 'BANK_STAFF',
  ADMIN_AUDITOR: 'ADMIN_AUDITOR',
} as const

export type Role = (typeof ROLES)[keyof typeof ROLES]

export function hasAllowedRole(role: Role | undefined, allowed: readonly Role[]): boolean {
  return role !== undefined && allowed.includes(role)
}
