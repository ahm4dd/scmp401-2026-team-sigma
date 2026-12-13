import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { apiClient, toApiProblem } from '@/lib/api-client.js'
import { queryKeys } from '@/lib/query-keys.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type { components } from '@workspace/api-types'
import type {
  CreateAccountRequest,
  CreateDepositRequest,
  CreateWithdrawalRequest,
} from '@workspace/contracts/accounts'

export type AccountResponse = components['schemas']['AccountResponse']
export type AccountListResponse = components['schemas']['AccountListResponse']
export type TransactionHistoryItem = components['schemas']['TransactionHistoryItem']
export type TransactionHistoryResponse = components['schemas']['TransactionHistoryResponse']
export type DepositResponse = components['schemas']['DepositResponse']
export type WithdrawalResponse = components['schemas']['WithdrawalResponse']
export type TransactionType = components['schemas']['TransactionType']
export type TransactionStatus = components['schemas']['TransactionStatus']

export interface TransactionHistoryFilters {
  readonly accountId?: string
  readonly transactionType?: TransactionType
  readonly status?: TransactionStatus
  readonly from?: string
  readonly to?: string
  readonly cursor?: string
  readonly pageSize?: number
}

export interface DepositMutationInput {
  readonly accountId: string
  readonly idempotencyKey: string
  readonly body: CreateDepositRequest
}

export interface WithdrawalMutationInput {
  readonly accountId: string
  readonly idempotencyKey: string
  readonly body: CreateWithdrawalRequest
}

export interface IdempotentMutationResult<T> {
  readonly data: T
  readonly replayed: boolean
}

export function useMyAccounts() {
  return useQuery<AccountListResponse, ApiProblem>({
    queryKey: queryKeys.accounts.mine(),
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET('/api/v1/accounts/me', {
        params: {
          query: {
            page: 1,
            pageSize: 100,
          },
        },
      })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
  })
}

export function useAccountDetail(accountId: string) {
  return useQuery<AccountResponse, ApiProblem>({
    queryKey: queryKeys.accounts.detail(accountId),
    enabled: accountId.length > 0,
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET('/api/v1/accounts/{accountId}', {
        params: {
          path: {
            accountId,
          },
        },
      })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
  })
}

export function useTransactionHistory(filters: TransactionHistoryFilters = {}) {
  const normalizedFilters: Record<string, string | number | undefined> = {
    accountId: filters.accountId,
    transactionType: filters.transactionType,
    status: filters.status,
    from: filters.from,
    to: filters.to,
    cursor: filters.cursor,
    pageSize: filters.pageSize ?? 20,
  }

  return useQuery<TransactionHistoryResponse, ApiProblem>({
    queryKey: queryKeys.transactions.history(normalizedFilters),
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
            pageSize: filters.pageSize ?? 20,
          },
        },
      })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
  })
}

export function useCreateAccountMutation() {
  const queryClient = useQueryClient()

  return useMutation<AccountResponse, ApiProblem, CreateAccountRequest>({
    mutationFn: async (body) => {
      const { data, error, response } = await apiClient.POST('/api/v1/accounts', {
        body,
      })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.accounts.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all }),
      ])
    },
  })
}

export function useDepositMutation() {
  const queryClient = useQueryClient()

  return useMutation<IdempotentMutationResult<DepositResponse>, ApiProblem, DepositMutationInput>({
    mutationFn: async ({ accountId, idempotencyKey, body }) => {
      const { data, error, response } = await apiClient.POST(
        '/api/v1/accounts/{accountId}/deposits',
        {
          params: {
            path: { accountId },
            header: {
              'X-Idempotency-Key': idempotencyKey,
            },
          },
          body,
        },
      )
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return {
        data,
        replayed: response.headers.get('Idempotent-Replayed') === 'true',
      }
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.accounts.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all }),
      ])
    },
  })
}

export function useWithdrawMutation() {
  const queryClient = useQueryClient()

  return useMutation<
    IdempotentMutationResult<WithdrawalResponse>,
    ApiProblem,
    WithdrawalMutationInput
  >({
    mutationFn: async ({ accountId, idempotencyKey, body }) => {
      const { data, error, response } = await apiClient.POST(
        '/api/v1/accounts/{accountId}/withdrawals',
        {
          params: {
            path: { accountId },
            header: {
              'X-Idempotency-Key': idempotencyKey,
            },
          },
          body,
        },
      )
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return {
        data,
        replayed: response.headers.get('Idempotent-Replayed') === 'true',
      }
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.accounts.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all }),
      ])
    },
  })
}
