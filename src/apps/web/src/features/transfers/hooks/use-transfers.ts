import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { apiClient, toApiProblem } from '@/lib/api-client.js'
import { queryKeys } from '@/lib/query-keys.js'
import { markReceiptReplayed } from '@/lib/receipt-replay-store.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type { components } from '@workspace/api-types'
import type { CreateTransferRequest } from '@workspace/contracts/transfers'

export type TransferAccountSummary = components['schemas']['AccountResponse']
export type TransferAccountListResponse = components['schemas']['AccountListResponse']
export type TransferResponse = components['schemas']['TransferResponse']

export interface CreateTransferMutationInput {
  readonly idempotencyKey: string
  readonly stepUpToken?: string
  readonly body: CreateTransferRequest
}

export interface CreateTransferMutationResult {
  readonly data: TransferResponse
  readonly replayed: boolean
}

/**
 * Fetches owned accounts directly from `/api/v1/accounts/me` inside `features/transfers/`
 * to satisfy `dependency-cruiser` `no-cross-feature` (Rule 01, Rule 04).
 */
export function useTransferSourceAccounts() {
  return useQuery<TransferAccountListResponse, ApiProblem>({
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

export function useCreateTransferMutation() {
  const queryClient = useQueryClient()

  return useMutation<CreateTransferMutationResult, ApiProblem, CreateTransferMutationInput>({
    mutationFn: async ({ idempotencyKey, stepUpToken, body }) => {
      const { data, error, response } = await apiClient.POST('/api/v1/transfers', {
        params: {
          header: {
            'X-Idempotency-Key': idempotencyKey,
            ...(stepUpToken ? { 'X-Step-Up-Token': stepUpToken } : {}),
          },
        },
        body,
      })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return {
        data,
        replayed: response.headers.get('Idempotent-Replayed') === 'true',
      }
    },
    onSuccess: async (result) => {
      if (result.replayed) {
        markReceiptReplayed(result.data.transferId)
      }
      queryClient.setQueryData(queryKeys.transfers.detail(result.data.transferId), result.data)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.accounts.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all }),
      ])
    },
  })
}

export function useTransferReceipt(transferId: string) {
  return useQuery<TransferResponse, ApiProblem>({
    queryKey: queryKeys.transfers.detail(transferId),
    enabled: transferId.length > 0,
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET('/api/v1/transfers/{transferId}', {
        params: {
          path: {
            transferId,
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
