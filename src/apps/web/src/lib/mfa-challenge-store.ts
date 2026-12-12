import { useSyncExternalStore } from 'react'

export interface MfaChallengeState {
  readonly challengeToken: string
  readonly challengeExpiresAt: string
  readonly emailHint?: string
}

let currentChallenge: MfaChallengeState | null = null
const listeners = new Set<() => void>()

function emitChange(): void {
  for (const listener of listeners) {
    listener()
  }
}

/**
 * Memory-only MFA challenge store (Rule 04, IA §2.2 #3).
 * Never writes to React Router history.state, localStorage, or sessionStorage.
 */
export function setMfaChallenge(challenge: MfaChallengeState): void {
  currentChallenge = challenge
  emitChange()
}

export function clearMfaChallenge(): void {
  if (currentChallenge !== null) {
    currentChallenge = null
    emitChange()
  }
}

export function getMfaChallenge(): MfaChallengeState | null {
  if (currentChallenge === null) {
    return null
  }
  const expiresMs = Date.parse(currentChallenge.challengeExpiresAt)
  if (Number.isNaN(expiresMs) || expiresMs <= Date.now()) {
    currentChallenge = null
    return null
  }
  return currentChallenge
}

export function useMfaChallenge(): MfaChallengeState | null {
  return useSyncExternalStore(
    (onStoreChange) => {
      listeners.add(onStoreChange)
      return () => {
        listeners.delete(onStoreChange)
      }
    },
    getMfaChallenge,
    () => null,
  )
}
