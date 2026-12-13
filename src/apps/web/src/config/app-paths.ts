export const APP_PATHS = {
  home: '/',
  login: '/login',
  mfaVerify: '/mfa/verify',
  locked: '/locked',
  onboarding: '/onboarding',
  recoverPassword: '/recover/password',
  recoverMfa: '/recover/mfa',
  sessionExpired: '/session-expired',
  forbidden: '/forbidden',
  dashboard: '/dashboard',
  accounts: '/accounts',
  accountDetail: '/accounts/:accountId',
  transfers: '/transfers',
  payments: '/payments',
  transactions: '/transactions',
  transferReceipt: '/receipts/transfer/:transferId',
  paymentReceipt: '/receipts/payment/:paymentId',
  admin: '/admin',
  adminReportsRisk: '/admin/reports/risk',
  adminReportsFinance: '/admin/reports/financial',
  adminReportsAudit: '/admin/reports/audit',
  adminAccounts: '/admin/accounts',
} as const

export function buildAccountDetailPath(accountId: string): string {
  return `/accounts/${encodeURIComponent(accountId)}`
}

export function buildTransferReceiptPath(transferId: string): string {
  return `/receipts/transfer/${encodeURIComponent(transferId)}`
}

export function buildPaymentReceiptPath(paymentId: string): string {
  return `/receipts/payment/${encodeURIComponent(paymentId)}`
}

export function buildAdminAccountsPath(params?: {
  readonly accountId?: string
  readonly userId?: string
}): string {
  const search = new URLSearchParams()
  if (params?.accountId) {
    search.set('accountId', params.accountId)
  }
  if (params?.userId) {
    search.set('userId', params.userId)
  }
  const qs = search.toString()
  return qs ? `${APP_PATHS.adminAccounts}?${qs}` : APP_PATHS.adminAccounts
}

export function buildAdminAuditPath(params?: {
  readonly amlOnly?: boolean
  readonly action?: string
}): string {
  const search = new URLSearchParams()
  if (params?.amlOnly) {
    search.set('amlOnly', 'true')
  }
  if (params?.action) {
    search.set('action', params.action)
  }
  const qs = search.toString()
  return qs ? `${APP_PATHS.adminReportsAudit}?${qs}` : APP_PATHS.adminReportsAudit
}
