import {
  SESSION_ABSOLUTE_TTL_SECONDS,
  SESSION_IDLE_TTL_SECONDS,
} from '@/modules/auth/domain/auth.constants.js'

export interface SessionLifetimeBounds {
  readonly issuedAt: Date
  readonly idleExpiresAt: Date
  readonly absoluteExpiresAt: Date
  readonly idleTtlSeconds: number
}

export type SessionRefreshResult =
  | { readonly expired: true }
  | {
      readonly expired: false
      readonly idleExpiresAt: Date
      readonly ttlSeconds: number
    }

/**
 * Computes initial sliding (15m) and absolute (8h) session expiry timestamps (SR-1.1, ASVS L2).
 */
export function createSessionLifetime(now: Date): SessionLifetimeBounds {
  const nowMs = now.getTime()
  return {
    issuedAt: new Date(nowMs),
    idleExpiresAt: new Date(nowMs + SESSION_IDLE_TTL_SECONDS * 1000),
    absoluteExpiresAt: new Date(nowMs + SESSION_ABSOLUTE_TTL_SECONDS * 1000),
    idleTtlSeconds: SESSION_IDLE_TTL_SECONDS,
  }
}

/**
 * Refreshes the 15-minute sliding idle TTL, capped by the 8-hour absolute session ceiling.
 */
export function refreshSessionLifetime(absoluteExpiresAt: Date, now: Date): SessionRefreshResult {
  const remainingMs = absoluteExpiresAt.getTime() - now.getTime()
  if (remainingMs <= 0) {
    return { expired: true }
  }

  const maxIdleMs = SESSION_IDLE_TTL_SECONDS * 1000
  const boundedRemainingMs = Math.min(maxIdleMs, remainingMs)
  return {
    expired: false,
    idleExpiresAt: new Date(now.getTime() + boundedRemainingMs),
    ttlSeconds: Math.min(SESSION_IDLE_TTL_SECONDS, Math.ceil(remainingMs / 1000)),
  }
}
