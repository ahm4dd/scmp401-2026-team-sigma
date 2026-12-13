import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { apiClient, readCsrfToken, toApiProblem } from '@/lib/api-client.js'
import { queryKeys } from '@/lib/query-keys.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type { components } from '@workspace/api-types'
import type { CreateAccountRequest } from '@workspace/contracts/accounts'
import type { FreezeAccountRequest, UnfreezeAccountRequest } from '@workspace/contracts/admin'
import type { StaffKycReferenceRequest, UnlockAccountRequest } from '@workspace/contracts/auth'

export type AccountResponse = components['schemas']['AccountResponse']
export type AdminAccountLookupResponse = components['schemas']['AdminAccountLookupResponse']
export type AccountStateTransitionResponse = components['schemas']['AccountStateTransitionResponse']
export type UnlockAccountResponse = components['schemas']['UnlockAccountResponse']
export type StaffKycReferenceResponse = components['schemas']['StaffKycReferenceResponse']

export interface AccountLookupResult {
  readonly account: AccountResponse
  readonly etag: string
}

export interface AdminAccountSearchParams {
  readonly accountNumber?: string
  readonly userId?: string
}

export interface FreezeAccountMutationInput {
  readonly accountId: string
  readonly etag: string
  readonly stepUpToken: string
  readonly body: FreezeAccountRequest
}

export interface UnfreezeAccountMutationInput {
  readonly accountId: string
  readonly etag: string
  readonly body: UnfreezeAccountRequest
}

export interface AccountTransitionResult {
  readonly transition: AccountStateTransitionResponse
  readonly etag: string
}

export interface UnlockUserMutationInput {
  readonly stepUpToken: string
  readonly body: UnlockAccountRequest
}

export interface IssueStaffKycReferenceMutationInput {
  readonly stepUpToken: string
  readonly body: StaffKycReferenceRequest
}

const STRONG_ETAG_REGEX = /^"[^"]+"$/u

function resolveStrongEtag(response: Response, version: number): string {
  const headerEtag = response.headers.get('ETag')?.trim()
  if (headerEtag && STRONG_ETAG_REGEX.test(headerEtag)) {
    return headerEtag
  }
  return `"v${version}"`
}

/**
 * Fetches a single account by UUID and captures its strong `ETag` header (`"v<version>"`)
 * required for `If-Match` optimistic locking on Freeze and Unfreeze mutations.
 * Uses a dedicated `queryKeys.admin.accountDetail` cache key so it never collides with
 * customer `useAccountDetail` (`AccountResponse`).
 */
export function useLookupAccountQuery(accountId: string) {
  const trimmedId = accountId.trim()

  return useQuery<AccountLookupResult, ApiProblem>({
    queryKey: queryKeys.admin.accountDetail(trimmedId),
    enabled: trimmedId.length > 0,
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET('/api/v1/accounts/{accountId}', {
        params: {
          path: {
            accountId: trimmedId,
          },
        },
      })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return {
        account: data,
        etag: resolveStrongEtag(response, data.version),
      }
    },
  })
}

/**
 * Exact-match administrative lookup of customer accounts by `accountNumber` XOR `userId`
 * (`GET /api/v1/admin/accounts`, UR-9 / SR-4.4 / UC-10).
 */
export function useAdminAccountsSearchQuery(params: AdminAccountSearchParams) {
  const accountNumber = params.accountNumber?.trim() || undefined
  const userId = params.userId?.trim() || undefined
  const hasExactlyOne = Boolean(accountNumber) !== Boolean(userId)

  return useQuery<AdminAccountLookupResponse, ApiProblem>({
    queryKey: queryKeys.admin.accountsLookup({ accountNumber, userId }),
    enabled: hasExactlyOne,
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET('/api/v1/admin/accounts', {
        params: {
          query: accountNumber ? { accountNumber } : { userId },
        },
      })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
  })
}

export function useFreezeAccountMutation() {
  const queryClient = useQueryClient()

  return useMutation<AccountTransitionResult, ApiProblem, FreezeAccountMutationInput>({
    mutationFn: async ({ accountId, etag, stepUpToken, body }) => {
      const { data, error, response } = await apiClient.POST(
        '/api/v1/accounts/{accountId}/freeze',
        {
          params: {
            path: { accountId },
            header: {
              'If-Match': etag,
              'X-Step-Up-Token': stepUpToken,
            },
          },
          body,
        },
      )
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return {
        transition: data,
        etag: resolveStrongEtag(response, data.version),
      }
    },
    onSuccess: async (_result, variables) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.accounts.detail(variables.accountId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all }),
      ])
    },
  })
}

export function useUnfreezeAccountMutation() {
  const queryClient = useQueryClient()

  return useMutation<AccountTransitionResult, ApiProblem, UnfreezeAccountMutationInput>({
    mutationFn: async ({ accountId, etag, body }) => {
      const { data, error, response } = await apiClient.POST(
        '/api/v1/accounts/{accountId}/unfreeze',
        {
          params: {
            path: { accountId },
            header: {
              'If-Match': etag,
            },
          },
          body,
        },
      )
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return {
        transition: data,
        etag: resolveStrongEtag(response, data.version),
      }
    },
    onSuccess: async (_result, variables) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.accounts.detail(variables.accountId) }),
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.transactions.all }),
      ])
    },
  })
}

export function useUnlockUserMutation() {
  const queryClient = useQueryClient()

  return useMutation<UnlockAccountResponse, ApiProblem, UnlockUserMutationInput>({
    mutationFn: async ({ stepUpToken, body }) => {
      const { data, error, response } = await apiClient.POST('/api/v1/auth/recover/unlock', {
        params: {
          header: {
            'X-Step-Up-Token': stepUpToken,
            'X-CSRF-Token': readCsrfToken() ?? '',
          },
        },
        body,
      })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.admin.all })
    },
  })
}

/**
 * Issues a single-use 15-minute `KYC-CLR-<32 hex>` MFA recovery reference for a customer
 * after staff KYC re-verification (`POST /api/v1/auth/recover/mfa/staff-reference`,
 * `SR-1.4`, `UC-08`, `ADR 0013` amendment `#125`).
 */
export function useIssueStaffKycReferenceMutation() {
  const queryClient = useQueryClient()

  return useMutation<StaffKycReferenceResponse, ApiProblem, IssueStaffKycReferenceMutationInput>({
    mutationFn: async ({ stepUpToken, body }) => {
      const { data, error, response } = await apiClient.POST(
        '/api/v1/auth/recover/mfa/staff-reference',
        {
          params: {
            header: {
              'X-Step-Up-Token': stepUpToken,
              'X-CSRF-Token': readCsrfToken() ?? '',
            },
          },
          body,
        },
      )
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.admin.all })
    },
  })
}

/**
 * Staff-assisted customer account opening (`POST /api/v1/accounts` with `ownerUserId`,
 * `BANK_STAFF` only per `IA §6` / `ADR 0013`, `SR-2.1`–`SR-2.3`, `UC-02`).
 */
export function useStaffCreateAccountMutation() {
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
        queryClient.invalidateQueries({ queryKey: queryKeys.admin.all }),
        queryClient.invalidateQueries({ queryKey: queryKeys.accounts.all }),
      ])
    },
  })
}
