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
