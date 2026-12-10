export const Role = {
  CUSTOMER: 'CUSTOMER',
  BANK_STAFF: 'BANK_STAFF',
  ADMIN_AUDITOR: 'ADMIN_AUDITOR',
} as const

export type RoleValue = (typeof Role)[keyof typeof Role]
