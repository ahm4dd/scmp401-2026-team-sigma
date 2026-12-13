import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { apiClient, toApiProblem } from '@/lib/api-client.js'
import { queryKeys } from '@/lib/query-keys.js'
import { markReceiptReplayed } from '@/lib/receipt-replay-store.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type { components } from '@workspace/api-types'
import type { CreatePaymentRequest } from '@workspace/contracts/payments'

export type PaymentAccountListResponse = components['schemas']['AccountListResponse']
export type MerchantSummary = components['schemas']['MerchantSummary']
export type MerchantListResponse = components['schemas']['MerchantListResponse']
export type PaymentResponse = components['schemas']['PaymentResponse']

export interface CreatePaymentMutationInput {
  readonly idempotencyKey: string
  readonly body: CreatePaymentRequest
}

export interface CreatePaymentMutationResult {
  readonly data: PaymentResponse
  readonly replayed: boolean
}

/**
 * Fetches owned accounts directly from `/api/v1/accounts/me` inside `features/payments/`
 * to satisfy `dependency-cruiser` `no-cross-feature` (Rule 01, Rule 04).
 */
export function usePaymentSourceAccounts() {
  return useQuery<PaymentAccountListResponse, ApiProblem>({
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

export function useMerchantsQuery() {
  return useQuery<MerchantListResponse, ApiProblem>({
    queryKey: queryKeys.merchants.list(),
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET('/api/v1/merchants', {
        params: {
          query: {
            activeOnly: true,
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

export function useCreatePaymentMutation() {
  const queryClient = useQueryClient()

  return useMutation<CreatePaymentMutationResult, ApiProblem, CreatePaymentMutationInput>({
    mutationFn: async ({ idempotencyKey, body }) => {
      // Strictly construct the 4-field contract payload (z.strictObject rejects unknown keys like gatewayMode)
      const strictBody: CreatePaymentRequest = {
        fromAccountId: body.fromAccountId,
        merchantId: body.merchantId,
        invoiceReference: body.invoiceReference,
        amount: body.amount,
      }

      const { data, error, response } = await apiClient.POST('/api/v1/payments', {
        params: {
          header: {
            'X-Idempotency-Key': idempotencyKey,
          },
        },
        body: strictBody,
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
        markReceiptReplayed(result.data.paymentId)
      }
      queryClient.setQueryData(queryKeys.payments.detail(result.data.paymentId), result.data)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.accounts.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all }),
      ])
    },
  })
}

export function usePaymentReceipt(paymentId: string) {
  return useQuery<PaymentResponse, ApiProblem>({
    queryKey: queryKeys.payments.detail(paymentId),
    enabled: paymentId.length > 0,
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET('/api/v1/payments/{paymentId}', {
        params: {
          path: {
            paymentId,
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
