import { describe, expect, it } from 'vitest'

import {
  SESSION_ABSOLUTE_TTL_SECONDS,
  SESSION_IDLE_TTL_SECONDS,
} from '@/modules/auth/domain/auth.constants.js'
import {
  createSessionLifetime,
  refreshSessionLifetime,
} from '@/modules/auth/domain/policies/session-lifetime.policy.js'

describe('session lifetime policy (SR-1.1, OWASP ASVS L2)', () => {
  const issuedAt = new Date('2026-12-12T00:00:00.000Z')

  it('creates a 15-minute idle and 8-hour absolute session window', () => {
    const bounds = createSessionLifetime(issuedAt)

    expect(bounds.issuedAt).toEqual(issuedAt)
    expect(bounds.idleExpiresAt).toEqual(
      new Date(issuedAt.getTime() + SESSION_IDLE_TTL_SECONDS * 1000),
    )
    expect(bounds.absoluteExpiresAt).toEqual(
      new Date(issuedAt.getTime() + SESSION_ABSOLUTE_TTL_SECONDS * 1000),
    )
    expect(bounds.idleTtlSeconds).toBe(900)
  })

  it('refreshes full 15-minute idle TTL when far from the 8-hour absolute ceiling', () => {
    const absoluteExpiresAt = new Date(issuedAt.getTime() + SESSION_ABSOLUTE_TTL_SECONDS * 1000)
    const now = new Date(issuedAt.getTime() + 600_000)

    const refreshed = refreshSessionLifetime(absoluteExpiresAt, now)
    expect(refreshed).toEqual({
      expired: false,
      idleExpiresAt: new Date(now.getTime() + SESSION_IDLE_TTL_SECONDS * 1000),
      ttlSeconds: 900,
    })
  })

  it('caps refreshed idle TTL at the remaining absolute lifetime', () => {
    const absoluteExpiresAt = new Date(issuedAt.getTime() + SESSION_ABSOLUTE_TTL_SECONDS * 1000)
    const now = new Date(absoluteExpiresAt.getTime() - 120_500)

    const refreshed = refreshSessionLifetime(absoluteExpiresAt, now)
    expect(refreshed).toEqual({
      expired: false,
      idleExpiresAt: absoluteExpiresAt,
      ttlSeconds: 121,
    })
  })

  it('marks session expired when now reaches or passes absoluteExpiresAt', () => {
    const absoluteExpiresAt = new Date(issuedAt.getTime() + SESSION_ABSOLUTE_TTL_SECONDS * 1000)

    expect(refreshSessionLifetime(absoluteExpiresAt, absoluteExpiresAt)).toEqual({ expired: true })
    expect(
      refreshSessionLifetime(absoluteExpiresAt, new Date(absoluteExpiresAt.getTime() + 1)),
    ).toEqual({ expired: true })
  })
})
