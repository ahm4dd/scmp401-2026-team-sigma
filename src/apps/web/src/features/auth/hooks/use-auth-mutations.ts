import { useMutation, useQueryClient } from '@tanstack/react-query'

import { apiClient, toApiProblem } from '@/lib/api-client.js'
import { queryKeys } from '@/lib/query-keys.js'

import type { CurrentUserSession } from '@/hooks/use-auth-session.js'
import type { ApiProblem } from '@/lib/api-client.js'
import type { components } from '@workspace/api-types'

type LoginRequest = components['schemas']['LoginRequest']
type LoginResponse = components['schemas']['LoginResponse']
type VerifyMfaRequest = components['schemas']['VerifyMfaRequest']
type AuthSessionResponse = components['schemas']['AuthSessionResponse']
type PasswordRecoveryRequest = components['schemas']['PasswordRecoveryRequest']
type PasswordRecoveryRequestedResponse = components['schemas']['PasswordRecoveryRequestedResponse']
type PasswordRecoveryConfirmRequest = components['schemas']['PasswordRecoveryConfirmRequest']
type PasswordRecoveryConfirmResponse = components['schemas']['PasswordRecoveryConfirmResponse']
type MfaRecoveryRequest = components['schemas']['MfaRecoveryRequest']
type MfaRecoveryResponse = components['schemas']['MfaRecoveryResponse']

function toCurrentUserSession(session: AuthSessionResponse): CurrentUserSession {
  return {
    user: session.user,
    sessionIdleExpiresAt: session.sessionIdleExpiresAt,
    sessionAbsoluteExpiresAt: session.sessionAbsoluteExpiresAt,
  }
}

export function useLoginMutation() {
  const queryClient = useQueryClient()

  return useMutation<LoginResponse, ApiProblem, LoginRequest>({
    mutationFn: async (body) => {
      const { data, error, response } = await apiClient.POST('/api/v1/auth/login', { body })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
    onSuccess: (data) => {
      if (!data.mfaRequired) {
        queryClient.setQueryData(queryKeys.auth.me(), toCurrentUserSession(data))
      }
    },
  })
}

export function useVerifyMfaMutation() {
  const queryClient = useQueryClient()

  return useMutation<AuthSessionResponse, ApiProblem, VerifyMfaRequest>({
    mutationFn: async (body) => {
      const { data, error, response } = await apiClient.POST('/api/v1/auth/mfa/verify', { body })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.auth.me(), toCurrentUserSession(data))
    },
  })
}

export function usePasswordRecoveryRequestMutation() {
  return useMutation<PasswordRecoveryRequestedResponse, ApiProblem, PasswordRecoveryRequest>({
    mutationFn: async (body) => {
      const { data, error, response } = await apiClient.POST(
        '/api/v1/auth/recover/password/request',
        { body },
      )
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
  })
}

export function usePasswordRecoveryConfirmMutation() {
  return useMutation<PasswordRecoveryConfirmResponse, ApiProblem, PasswordRecoveryConfirmRequest>({
    mutationFn: async (body) => {
      const { data, error, response } = await apiClient.POST(
        '/api/v1/auth/recover/password/confirm',
        { body },
      )
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
  })
}

export function useMfaRecoveryMutation() {
  return useMutation<MfaRecoveryResponse, ApiProblem, MfaRecoveryRequest>({
    mutationFn: async (body) => {
      const { data, error, response } = await apiClient.POST('/api/v1/auth/recover/mfa', { body })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
  })
}
