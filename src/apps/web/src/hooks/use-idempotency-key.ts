import { useCallback, useEffect, useRef, useState } from 'react'

export interface UseIdempotencyKeyResult {
  /**
   * Returns the active UUID v4 for the current user intent, lazily generating one via
   * `crypto.randomUUID()` on first submit and reusing it across retries of the same payload.
   * Synchronously compares the signature so rapid edits never leak a stale UUID before effects flush.
   */
  readonly getOrCreateKey: (overrideSignature?: string) => string
  /** Current active UUID v4 if already generated for this intent, or null before first submit. */
  readonly currentKey: string | null
  /**
   * Clears the stored key so the next submission generates a fresh UUID v4.
   * Call when form inputs change or after a financial mutation settles.
   */
  readonly resetKey: () => void
}

interface IdempotencyEntry {
  readonly signature: string | undefined
  readonly key: string
}

/**
 * Manages a once-per-intent `X-Idempotency-Key` (UUID v4, ADR 0004, Rule 04).
 *
 * - Never generates a key on mount before the user commits an intent.
 * - Reuses the exact same UUID across retries of an identical payload (`409 ERR_CONCURRENT_TX_CONFLICT`
 *   or transient network failures).
 * - Synchronously rotates if `intentSignature` changes so edited payloads never trigger
 *   `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`.
 */
export function useIdempotencyKey(intentSignature?: string): UseIdempotencyKeyResult {
  const entryRef = useRef<IdempotencyEntry | null>(null)
  const latestSignatureRef = useRef<string | undefined>(intentSignature)
  const [currentKey, setCurrentKey] = useState<string | null>(null)

  useEffect(() => {
    latestSignatureRef.current = intentSignature
    if (entryRef.current !== null && entryRef.current.signature !== intentSignature) {
      entryRef.current = null
      setCurrentKey(null)
    }
  }, [intentSignature])

  const getOrCreateKey = useCallback(
    (overrideSignature?: string): string => {
      const activeSignature = overrideSignature ?? intentSignature ?? latestSignatureRef.current
      if (entryRef.current === null || entryRef.current.signature !== activeSignature) {
        const nextKey = globalThis.crypto.randomUUID()
        entryRef.current = { signature: activeSignature, key: nextKey }
        setCurrentKey(nextKey)
      }
      return entryRef.current.key
    },
    [intentSignature],
  )

  const resetKey = useCallback((): void => {
    entryRef.current = null
    setCurrentKey(null)
  }, [])

  return {
    getOrCreateKey,
    currentKey,
    resetKey,
  }
}
