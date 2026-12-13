export const queryKeys = {
  auth: {
    all: ['auth'] as const,
    me: () => ['auth', 'me'] as const,
  },
  accounts: {
    all: ['accounts'] as const,
    mine: () => ['accounts', 'me'] as const,
    detail: (accountId: string) => ['accounts', 'detail', accountId] as const,
  },
  transactions: {
    all: ['transactions'] as const,
    history: (filters?: Record<string, string | number | undefined>) =>
      ['transactions', 'history', filters ?? {}] as const,
  },
  transfers: {
    all: ['transfers'] as const,
    detail: (transferId: string) => ['transfers', 'detail', transferId] as const,
  },
  merchants: {
    all: ['merchants'] as const,
    list: () => ['merchants', 'list'] as const,
  },
  payments: {
    all: ['payments'] as const,
    detail: (paymentId: string) => ['payments', 'detail', paymentId] as const,
  },
  admin: {
    all: ['admin'] as const,
    accountDetail: (accountId: string) => ['admin', 'accounts', 'detail', accountId] as const,
    accountsLookup: (params?: Record<string, string | undefined>) =>
      ['admin', 'accounts', params ?? {}] as const,
    riskExposure: (params?: Record<string, string | undefined>) =>
      ['admin', 'reports', 'risk-exposure', params ?? {}] as const,
    financialSummary: (params?: Record<string, string | undefined>) =>
      ['admin', 'reports', 'financial-summary', params ?? {}] as const,
    securityAudit: (params?: Record<string, string | number | undefined>) =>
      ['admin', 'reports', 'security-audit', params ?? {}] as const,
  },
} as const
