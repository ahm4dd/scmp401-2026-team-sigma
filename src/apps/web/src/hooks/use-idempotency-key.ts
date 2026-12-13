import { useCallback, useEffect, useRef, useState } from 'react'

export interface UseIdempotencyKeyResult {
  /**
   * Returns the active UUID v4 for the current user intent, lazily generating one via
   * `crypto.randomUUID()` on first submit and reusing it across retries of the same payload.
   */
  readonly getOrCreateKey: () => string
  /** Current active UUID v4 if already generated for this intent, or null before first submit. */
  readonly currentKey: string | null
  /**
   * Clears the stored key so the next submission generates a fresh UUID v4.
   * Call when form inputs change or after a financial mutation settles.
   */
  readonly resetKey: () => void
}

/**
 * Manages a once-per-intent `X-Idempotency-Key` (UUID v4, ADR 0004, Rule 04).
 *
 * - Never generates a key on mount before the user commits an intent.
 * - Reuses the exact same UUID across retries of an identical payload (`409 ERR_CONCURRENT_TX_CONFLICT`,
 *   `504 ERR_PAYMENT_GATEWAY_TIMEOUT`, or transient network failures).
 * - Automatically resets when `intentSignature` changes so edited payloads never trigger
 *   `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`.
 */
export function useIdempotencyKey(intentSignature?: string): UseIdempotencyKeyResult {
  const keyRef = useRef<string | null>(null)
  const lastSignatureRef = useRef<string | undefined>(intentSignature)
  const [currentKey, setCurrentKey] = useState<string | null>(null)

  useEffect(() => {
    if (lastSignatureRef.current !== intentSignature) {
      lastSignatureRef.current = intentSignature
      keyRef.current = null
      setCurrentKey(null)
    }
  }, [intentSignature])

  const getOrCreateKey = useCallback((): string => {
    if (keyRef.current === null) {
      const nextKey = globalThis.crypto.randomUUID()
      keyRef.current = nextKey
      setCurrentKey(nextKey)
    }
    return keyRef.current
  }, [])

  const resetKey = useCallback((): void => {
    keyRef.current = null
    setCurrentKey(null)
  }, [])

  return {
    getOrCreateKey,
    currentKey,
    resetKey,
  }
}
