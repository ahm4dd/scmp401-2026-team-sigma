import { useQuery } from '@tanstack/react-query'

import { apiClient, toApiProblem } from '@/lib/api-client.js'
import { queryKeys } from '@/lib/query-keys.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type { components } from '@workspace/api-types'

export type RiskTier = components['schemas']['RiskTier']
export type AuditOutcome = components['schemas']['AuditOutcome']
export type TransactionType = components['schemas']['TransactionType']
export type TransactionStatus = components['schemas']['TransactionStatus']
export type RiskExposureReportResponse = components['schemas']['RiskExposureReportResponse']
export type RiskTierCohort = components['schemas']['RiskTierCohort']
export type RiskProfileExposure = components['schemas']['RiskProfileExposure']
export type FinancialSummaryReportResponse = components['schemas']['FinancialSummaryReportResponse']
export type SecurityAuditReportResponse = components['schemas']['SecurityAuditReportResponse']
export type AuditLogEntry = components['schemas']['AuditLogEntry']
export type TransactionHistoryResponse = components['schemas']['TransactionHistoryResponse']
export type TransactionHistoryItem = components['schemas']['TransactionHistoryItem']

export interface RiskExposureFilters {
  readonly tier?: RiskTier
  readonly negativeNrpOnly?: boolean
}

export interface FinancialSummaryFilters {
  readonly from: string
  readonly to: string
  readonly enabled?: boolean
}

export interface SecurityAuditFilters {
  readonly from: string
  readonly to: string
  readonly action?: string
  readonly outcome?: AuditOutcome
  readonly amlOnly?: boolean
  readonly cursor?: string
  readonly pageSize?: number
  readonly enabled?: boolean
}

export interface CrossAccountTransactionsFilters {
  readonly accountId?: string
  readonly transactionType?: TransactionType
  readonly status?: TransactionStatus
  readonly from?: string
  readonly to?: string
  readonly cursor?: string
  readonly pageSize?: number
  readonly enabled?: boolean
}

export function useRiskExposureReportQuery(filters: RiskExposureFilters = {}) {
  const keyParams: Record<string, string | undefined> = {
    tier: filters.tier,
    negativeNrpOnly: filters.negativeNrpOnly ? 'true' : 'false',
  }

  return useQuery<RiskExposureReportResponse, ApiProblem>({
    queryKey: queryKeys.admin.riskExposure(keyParams),
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET('/api/v1/admin/reports/risk-exposure', {
        params: {
          query: {
            ...(filters.tier ? { tier: filters.tier } : {}),
            negativeNrpOnly: Boolean(filters.negativeNrpOnly),
            format: 'json',
          },
        },
      })
      if (error || !data || typeof data === 'string') {
        throw toApiProblem(error, response)
      }
      return data
    },
  })
}

export function useFinancialSummaryQuery(filters: FinancialSummaryFilters) {
  const keyParams: Record<string, string | undefined> = {
    from: filters.from,
    to: filters.to,
  }

  return useQuery<FinancialSummaryReportResponse, ApiProblem>({
    queryKey: queryKeys.admin.financialSummary(keyParams),
    enabled: (filters.enabled ?? true) && filters.from.length > 0 && filters.to.length > 0,
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET(
        '/api/v1/admin/reports/financial-summary',
        {
          params: {
            query: {
              from: filters.from,
              to: filters.to,
              format: 'json',
            },
          },
        },
      )
      if (error || !data || typeof data === 'string') {
        throw toApiProblem(error, response)
      }
      return data
    },
  })
}

export function useSecurityAuditQuery(filters: SecurityAuditFilters) {
  const pageSize = filters.pageSize ?? 20
  const keyParams: Record<string, string | number | undefined> = {
    from: filters.from,
    to: filters.to,
    action: filters.action,
    outcome: filters.outcome,
    amlOnly: filters.amlOnly ? 'true' : 'false',
    cursor: filters.cursor,
    pageSize,
  }

  return useQuery<SecurityAuditReportResponse, ApiProblem>({
    queryKey: queryKeys.admin.securityAudit(keyParams),
    enabled: (filters.enabled ?? true) && filters.from.length > 0 && filters.to.length > 0,
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET(
        '/api/v1/admin/reports/security-audit',
        {
          params: {
            query: {
              from: filters.from,
              to: filters.to,
              ...(filters.action ? { action: filters.action } : {}),
              ...(filters.outcome ? { outcome: filters.outcome } : {}),
              amlOnly: Boolean(filters.amlOnly),
              ...(filters.cursor ? { cursor: filters.cursor } : {}),
              pageSize,
              format: 'json',
            },
          },
        },
      )
      if (error || !data || typeof data === 'string') {
        throw toApiProblem(error, response)
      }
      return data
    },
  })
}

export function useCrossAccountTransactionsQuery(filters: CrossAccountTransactionsFilters = {}) {
  const pageSize = filters.pageSize ?? 20
  const keyParams: Record<string, string | number | undefined> = {
    accountId: filters.accountId,
    transactionType: filters.transactionType,
    status: filters.status,
    from: filters.from,
    to: filters.to,
    cursor: filters.cursor,
    pageSize,
  }

  return useQuery<TransactionHistoryResponse, ApiProblem>({
    queryKey: queryKeys.transactions.history(keyParams),
    enabled: filters.enabled ?? true,
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET('/api/v1/transactions/history', {
        params: {
          query: {
            ...(filters.accountId ? { accountId: filters.accountId } : {}),
            ...(filters.transactionType ? { transactionType: filters.transactionType } : {}),
            ...(filters.status ? { status: filters.status } : {}),
            ...(filters.from ? { from: filters.from } : {}),
            ...(filters.to ? { to: filters.to } : {}),
            ...(filters.cursor ? { cursor: filters.cursor } : {}),
            pageSize,
          },
        },
      })
      if (error || !data || typeof data === 'string') {
        throw toApiProblem(error, response)
      }
      return data
    },
  })
}
