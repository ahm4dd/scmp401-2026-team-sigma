import { describe, expect, it } from 'vitest'

import { PaymentCircuitBreaker } from '@/modules/payments/domain/policies/payment-circuit-breaker.js'

describe('payment circuit breaker (SRS §6 safety NFR)', () => {
  it('opens after 5 consecutive infrastructure failures and blocks the 6th attempt', () => {
    const breaker = new PaymentCircuitBreaker({ failureThreshold: 5, resetTimeoutMs: 30_000 })
    const t0 = new Date('2026-12-12T10:00:00.000Z')

    for (let i = 0; i < 4; i++) {
      expect(breaker.canAttempt(t0)).toBe(true)
      breaker.recordInfraFailure(t0)
      expect(breaker.getSnapshot().state).toBe('CLOSED')
    }

    expect(breaker.canAttempt(t0)).toBe(true)
    breaker.recordInfraFailure(t0)
    expect(breaker.getSnapshot().state).toBe('OPEN')

    // 6th call rejected immediately while within reset timeout
    expect(breaker.canAttempt(new Date(t0.getTime() + 10_000))).toBe(false)
  })

  it('treats responsive declines (recordSuccess) as healthy and resets consecutive infra failure streak', () => {
    const breaker = new PaymentCircuitBreaker({ failureThreshold: 5, resetTimeoutMs: 30_000 })
    const t0 = new Date('2026-12-12T10:00:00.000Z')

    for (let i = 0; i < 4; i++) {
      breaker.recordInfraFailure(t0)
    }
    expect(breaker.getSnapshot().consecutiveFailures).toBe(4)

    // Gateway returned DECLINED -> gateway is alive
    breaker.recordSuccess()
    expect(breaker.getSnapshot()).toEqual({
      state: 'CLOSED',
      consecutiveFailures: 0,
      openedAtMs: null,
    })

    // 4 more failures still keep it CLOSED
    for (let i = 0; i < 4; i++) {
      breaker.recordInfraFailure(t0)
    }
    expect(breaker.getSnapshot().state).toBe('CLOSED')
  })

  it('allows one HALF_OPEN probe after resetTimeoutMs and closes on probe success or re-opens on probe failure', () => {
    const breaker = new PaymentCircuitBreaker({ failureThreshold: 2, resetTimeoutMs: 30_000 })
    const t0 = new Date('2026-12-12T10:00:00.000Z')

    breaker.recordInfraFailure(t0)
    breaker.recordInfraFailure(t0)
    expect(breaker.getSnapshot().state).toBe('OPEN')

    const afterCooldown = new Date(t0.getTime() + 30_000)
    expect(breaker.canAttempt(afterCooldown)).toBe(true)
    expect(breaker.getSnapshot().state).toBe('HALF_OPEN')
    // Second concurrent call while probe is in flight is rejected
    expect(breaker.canAttempt(afterCooldown)).toBe(false)

    // Failed probe re-opens immediately
    breaker.recordInfraFailure(afterCooldown)
    expect(breaker.getSnapshot().state).toBe('OPEN')

    // Next cooldown allows probe that succeeds -> CLOSED
    const secondCooldown = new Date(afterCooldown.getTime() + 30_000)
    expect(breaker.canAttempt(secondCooldown)).toBe(true)
    breaker.recordSuccess()
    expect(breaker.getSnapshot()).toEqual({
      state: 'CLOSED',
      consecutiveFailures: 0,
      openedAtMs: null,
    })
  })

  it('validates constructor thresholds, reports virtual HALF_OPEN snapshot after cooldown, and resets cleanly', () => {
    expect(() => new PaymentCircuitBreaker({ failureThreshold: 0 })).toThrow(RangeError)
    expect(() => new PaymentCircuitBreaker({ resetTimeoutMs: -5 })).toThrow(RangeError)

    const breaker = new PaymentCircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 5000 })
    const t0 = new Date('2026-12-12T10:00:00.000Z')
    breaker.recordInfraFailure(t0)

    expect(breaker.getSnapshot(new Date(t0.getTime() + 5000))).toEqual({
      state: 'HALF_OPEN',
      consecutiveFailures: 1,
      openedAtMs: t0.getTime(),
    })

    breaker.reset()
    expect(breaker.getSnapshot()).toEqual({
      state: 'CLOSED',
      consecutiveFailures: 0,
      openedAtMs: null,
    })
  })

  it('releases HALF_OPEN probe slot without closing circuit when aborted before gateway call', () => {
    const breaker = new PaymentCircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 5000 })
    const t0 = new Date('2026-12-12T10:00:00.000Z')

    // No-op when CLOSED or OPEN
    breaker.releaseHalfOpenProbe()
    expect(breaker.getSnapshot().state).toBe('CLOSED')

    breaker.recordInfraFailure(t0)
    expect(breaker.getSnapshot().state).toBe('OPEN')
    breaker.releaseHalfOpenProbe()
    expect(breaker.getSnapshot().state).toBe('OPEN')

    // Acquire HALF_OPEN probe slot, abort before gateway, release slot -> next attempt allowed
    const afterCooldown = new Date(t0.getTime() + 5000)
    expect(breaker.tryAcquireAttempt(afterCooldown)).toEqual({
      allowed: true,
      isHalfOpenProbe: true,
    })
    expect(breaker.tryAcquireAttempt(afterCooldown)).toEqual({
      allowed: false,
      isHalfOpenProbe: false,
    })

    breaker.releaseHalfOpenProbe()
    expect(breaker.getSnapshot().state).toBe('HALF_OPEN')
    expect(breaker.tryAcquireAttempt(afterCooldown)).toEqual({
      allowed: true,
      isHalfOpenProbe: true,
    })
  })
})
