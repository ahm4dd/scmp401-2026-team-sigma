import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'

import { APP_PATHS } from '@/config/app-paths.js'
import { apiClient, readCsrfToken, toApiProblem } from '@/lib/api-client.js'
import { clearMfaChallenge } from '@/lib/mfa-challenge-store.js'
import { queryKeys } from '@/lib/query-keys.js'
import { ROLES } from '@/lib/rbac.js'
import { clearReplayedReceipts } from '@/lib/receipt-replay-store.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type { Role } from '@/lib/rbac.js'
import type { components } from '@workspace/api-types'

export type CurrentUserSession = components['schemas']['CurrentUserResponse']

export function getDefaultHomePathForRole(role: Role): string {
  return role === ROLES.CUSTOMER ? APP_PATHS.dashboard : APP_PATHS.adminReportsRisk
}

async function fetchCurrentUser(): Promise<CurrentUserSession | null> {
  const { data, error, response } = await apiClient.GET('/api/v1/auth/me')
  if (response.status === 401) {
    return null
  }
  if (error || !data) {
    throw toApiProblem(error, response)
  }
  return data
}

export interface UseCurrentUserOptions {
  readonly enabled?: boolean
}

/**
 * Queries server-authoritative session state via HttpOnly cookie (`GET /api/v1/auth/me`).
 * Never reads or persists tokens/auth state in browser storage (Rule 04).
 */
export function useCurrentUser(options?: UseCurrentUserOptions) {
  return useQuery<CurrentUserSession | null, ApiProblem>({
    queryKey: queryKeys.auth.me(),
    queryFn: fetchCurrentUser,
    retry: false,
    staleTime: 30_000,
    enabled: options?.enabled ?? true,
  })
}

export function useLogout() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  return useMutation<void, ApiProblem>({
    mutationFn: async () => {
      const { error, response } = await apiClient.POST('/api/v1/auth/logout', {
        params: {
          header: {
            'X-CSRF-Token': readCsrfToken() ?? '',
          },
        },
      })
      if (error && response.status !== 401) {
        throw toApiProblem(error, response)
      }
    },
    onSuccess: async () => {
      clearMfaChallenge()
      clearReplayedReceipts()
      queryClient.clear()
      queryClient.setQueryData(queryKeys.auth.me(), null)
      await navigate(APP_PATHS.login, { replace: true })
    },
  })
}
