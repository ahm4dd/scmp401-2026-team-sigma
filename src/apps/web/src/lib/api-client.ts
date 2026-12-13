import { problemDetailsSchema } from '@workspace/contracts/common'
import createClient from 'openapi-fetch'

import { env } from '@/config/env.js'

import type { paths } from '@workspace/api-types'
import type { ProblemDetails } from '@workspace/contracts/common'
import type { Middleware } from 'openapi-fetch'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export interface ApiProblem extends ProblemDetails {
  readonly retryAfterSeconds?: number
}

/**
 * Strips any trailing `/api/v1` prefix (since OpenAPI paths already include `/api/v1/...`)
 * and trailing slashes so `openapi-fetch` never emits `/api/v1/api/v1/...`.
 */
export function normalizeApiBaseUrl(rawUrl: string): string {
  return rawUrl
    .trim()
    .replace(/\/api\/v1\/?$/u, '')
    .replace(/\/+$/u, '')
}

function resolveRuntimeBaseUrl(rawUrl: string): string {
  const normalized = normalizeApiBaseUrl(rawUrl)
  if (normalized.length > 0) {
    return normalized
  }
  if (
    typeof window !== 'undefined' &&
    window.location.origin &&
    window.location.origin !== 'null'
  ) {
    return window.location.origin
  }
  return ''
}

export function readCsrfToken(): string | undefined {
  if (typeof document === 'undefined') {
    return undefined
  }
  const cookies = document.cookie.split(';')
  for (const cookie of cookies) {
    const trimmed = cookie.trim()
    const separatorIndex = trimmed.indexOf('=')
    if (separatorIndex === -1) {
      continue
    }
    const name = trimmed.slice(0, separatorIndex)
    if (name === 'sigma_csrf') {
      const rawValue = trimmed.slice(separatorIndex + 1)
      try {
        return decodeURIComponent(rawValue)
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

const csrfMiddleware: Middleware = {
  onRequest({ request }) {
    if (UNSAFE_METHODS.has(request.method.toUpperCase())) {
      const csrfToken = readCsrfToken()
      if (csrfToken) {
        request.headers.set('X-CSRF-Token', csrfToken)
      }
    }
    return request
  },
}

export function parseApiProblem(payload: unknown): ProblemDetails | null {
  const parsed = problemDetailsSchema.safeParse(payload)
  return parsed.success ? parsed.data : null
}

export function extractRetryAfterSeconds(response?: Response): number | undefined {
  const rawHeader = response?.headers.get('Retry-After')?.trim()
  if (!rawHeader) {
    return undefined
  }
  if (/^\d+$/u.test(rawHeader)) {
    const parsedSeconds = Math.trunc(Number(rawHeader))
    return Number.isSafeInteger(parsedSeconds) ? parsedSeconds : undefined
  }
  const parsedDateMs = Date.parse(rawHeader)
  if (Number.isNaN(parsedDateMs)) {
    return undefined
  }
  return Math.max(0, Math.ceil((parsedDateMs - Date.now()) / 1000))
}

export function toApiProblem(error: unknown, response?: Response): ApiProblem {
  const retryAfterSeconds = extractRetryAfterSeconds(response)
  const parsed = parseApiProblem(error)
  if (parsed) {
    return retryAfterSeconds === undefined ? parsed : { ...parsed, retryAfterSeconds }
  }

  const status =
    response && response.status >= 400 && response.status <= 599 ? response.status : 500
  const requestId = response?.headers.get('X-Request-Id')?.trim() || 'req_unavailable'

  const fallback: ApiProblem = {
    type: 'https://bank.sigma.local/problems/ERR_INTERNAL',
    title: status === 500 ? 'Internal Server Error' : response?.statusText || 'Request Error',
    status,
    detail: 'An unexpected error occurred. Quote requestId when contacting support.',
    instance: response?.url ?? '/api/v1',
    errorCode: 'ERR_INTERNAL',
    requestId,
    timestamp: new Date().toISOString(),
  }

  return retryAfterSeconds === undefined ? fallback : { ...fallback, retryAfterSeconds }
}

/**
 * Safely narrows an unknown thrown value into an `ApiProblem` without unchecked casts (Rule 00).
 * Preserves `retryAfterSeconds` if already parsed by `toApiProblem`, and falls back cleanly on
 * network/runtime errors (e.g., `TypeError: Failed to fetch`).
 */
export function asApiProblem(error: unknown): ApiProblem {
  const parsed = parseApiProblem(error)
  if (parsed) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'retryAfterSeconds' in error &&
      typeof error.retryAfterSeconds === 'number'
    ) {
      return { ...parsed, retryAfterSeconds: error.retryAfterSeconds }
    }
    return parsed
  }
  return toApiProblem(error)
}

export function isUnauthorizedProblem(error: unknown): boolean {
  const parsed = parseApiProblem(error)
  return parsed !== null && parsed.status === 401 && parsed.errorCode === 'ERR_UNAUTHORIZED_ACCESS'
}

/**
 * Single typed REST API client (Rule 04):
 * - credentials: 'include' sends HttpOnly session cookies
 * - automatically echoes sigma_csrf cookie in X-CSRF-Token on unsafe methods
 * - never reads tokens from localStorage or sessionStorage
 */
export const apiClient = createClient<paths>({
  baseUrl: resolveRuntimeBaseUrl(env.VITE_API_URL),
  credentials: 'include',
  // Resolve globalThis.fetch dynamically per request so MSW / test interceptors installed in beforeAll apply.
  fetch: (input: Request, init?: RequestInit) => globalThis.fetch(input, init),
})

apiClient.use(csrfMiddleware)
