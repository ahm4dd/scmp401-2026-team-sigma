export const AccountType = {
  CURRENT: 'CURRENT',
  SAVINGS: 'SAVINGS',
} as const

export type AccountTypeValue = (typeof AccountType)[keyof typeof AccountType]
