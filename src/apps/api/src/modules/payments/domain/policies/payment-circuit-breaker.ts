import {
  DEFAULT_PAYMENT_CIRCUIT_FAILURE_THRESHOLD,
  DEFAULT_PAYMENT_CIRCUIT_RESET_TIMEOUT_MS,
} from '@/modules/payments/domain/payments.constants.js'

export type CircuitBreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN'

export interface PaymentCircuitBreakerOptions {
  readonly failureThreshold?: number
  readonly resetTimeoutMs?: number
}

export interface CircuitAttemptGrant {
  readonly allowed: boolean
  readonly isHalfOpenProbe: boolean
}

export interface PaymentCircuitBreakerSnapshot {
  readonly state: CircuitBreakerState
  readonly consecutiveFailures: number
  readonly openedAtMs: number | null
}

/**
 * Pure domain circuit breaker for the external payment gateway (SRS §6 Safety NFR).
 *
 * Opens after `failureThreshold` (default 5) consecutive infrastructure failures (timeouts,
 * transport failures, or 5xx responses). Gateway business declines represent a responsive
 * gateway and MUST invoke `recordSuccess()` rather than `recordInfraFailure()`.
 */
export class PaymentCircuitBreaker {
  readonly #failureThreshold: number
  readonly #resetTimeoutMs: number
  #state: CircuitBreakerState = 'CLOSED'
  #consecutiveFailures = 0
  #openedAtMs: number | null = null
  #halfOpenProbeInFlight = false

  constructor(options: PaymentCircuitBreakerOptions = {}) {
    const failureThreshold = options.failureThreshold ?? DEFAULT_PAYMENT_CIRCUIT_FAILURE_THRESHOLD
    const resetTimeoutMs = options.resetTimeoutMs ?? DEFAULT_PAYMENT_CIRCUIT_RESET_TIMEOUT_MS
    if (!Number.isInteger(failureThreshold) || failureThreshold <= 0) {
      throw new RangeError('failureThreshold must be a positive integer.')
    }
    if (!Number.isInteger(resetTimeoutMs) || resetTimeoutMs <= 0) {
      throw new RangeError('resetTimeoutMs must be a positive integer.')
    }
    this.#failureThreshold = failureThreshold
    this.#resetTimeoutMs = resetTimeoutMs
  }

  tryAcquireAttempt(now: Date): CircuitAttemptGrant {
    if (this.#state === 'CLOSED') {
      return { allowed: true, isHalfOpenProbe: false }
    }

    if (this.#state === 'OPEN') {
      const openedAt = this.#openedAtMs
      if (openedAt !== null && now.getTime() >= openedAt + this.#resetTimeoutMs) {
        this.#state = 'HALF_OPEN'
        this.#halfOpenProbeInFlight = true
        return { allowed: true, isHalfOpenProbe: true }
      }
      return { allowed: false, isHalfOpenProbe: false }
    }

    // HALF_OPEN admits exactly one probe while waiting for outcome.
    if (this.#halfOpenProbeInFlight) {
      return { allowed: false, isHalfOpenProbe: false }
    }
    this.#halfOpenProbeInFlight = true
    return { allowed: true, isHalfOpenProbe: true }
  }

  canAttempt(now: Date): boolean {
    return this.tryAcquireAttempt(now).allowed
  }

  releaseHalfOpenProbe(): void {
    if (this.#state === 'HALF_OPEN' && this.#halfOpenProbeInFlight) {
      this.#halfOpenProbeInFlight = false
    }
  }

  recordSuccess(): void {
    this.#state = 'CLOSED'
    this.#consecutiveFailures = 0
    this.#openedAtMs = null
    this.#halfOpenProbeInFlight = false
  }

  recordInfraFailure(now: Date): void {
    this.#halfOpenProbeInFlight = false
    this.#consecutiveFailures += 1
    if (this.#state === 'HALF_OPEN' || this.#consecutiveFailures >= this.#failureThreshold) {
      this.#state = 'OPEN'
      this.#openedAtMs = now.getTime()
    }
  }

  getSnapshot(now?: Date): PaymentCircuitBreakerSnapshot {
    if (
      now !== undefined &&
      this.#state === 'OPEN' &&
      this.#openedAtMs !== null &&
      now.getTime() >= this.#openedAtMs + this.#resetTimeoutMs
    ) {
      return {
        state: 'HALF_OPEN',
        consecutiveFailures: this.#consecutiveFailures,
        openedAtMs: this.#openedAtMs,
      }
    }
    return {
      state: this.#state,
      consecutiveFailures: this.#consecutiveFailures,
      openedAtMs: this.#openedAtMs,
    }
  }

  reset(): void {
    this.#state = 'CLOSED'
    this.#consecutiveFailures = 0
    this.#openedAtMs = null
    this.#halfOpenProbeInFlight = false
  }
}
