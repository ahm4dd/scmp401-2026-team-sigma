import { problemDetailsSchema } from '@workspace/contracts/common'
import createClient from 'openapi-fetch'

import { env } from '@/config/env.js'

import type { paths } from '@workspace/api-types'
import type { ProblemDetails } from '@workspace/contracts/common'
import type { Middleware } from 'openapi-fetch'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function readCsrfCookie(): string | undefined {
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
      const csrfToken = readCsrfCookie()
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

/**
 * Single typed REST API client (Rule 04):
 * - credentials: 'include' sends HttpOnly session cookies
 * - automatically echoes sigma_csrf cookie in X-CSRF-Token on unsafe methods
 * - never reads tokens from localStorage or sessionStorage
 */
export const apiClient = createClient<paths>({
  baseUrl: env.VITE_API_URL,
  credentials: 'include',
  // Resolve globalThis.fetch dynamically per request so MSW / test interceptors installed in beforeAll apply.
  fetch: (input: Request, init?: RequestInit) => globalThis.fetch(input, init),
})

apiClient.use(csrfMiddleware)
