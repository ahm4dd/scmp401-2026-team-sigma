import { setTimeout as delay } from 'node:timers/promises'

import { TOTP_STEP_SECONDS, TOTP_WINDOW_STEPS } from '@/modules/auth/domain/auth.constants.js'
import {
  decodeBase32,
  generateHotpForStep,
} from '@/modules/auth/infrastructure/adapters/rfc6238-totp.adapter.js'

const STEP_MS = TOTP_STEP_SECONDS * 1000

/**
 * Time a code must stay valid after it is issued: covers the request, bcrypt-12 and the
 * TOTP check on a slow CI runner.
 */
const SAFETY_MARGIN_MS = 5000

/** Lands just past the next step boundary, so that step is unambiguously current. */
const BOUNDARY_PADDING_MS = 50

export interface TotpCodeIssuerOptions {
  readonly now?: () => number
  readonly wait?: (ms: number) => Promise<unknown>
}

export type TotpCodeIssuer = (userId: string, base32Secret: string) => Promise<string>

function pickStep(nowMs: number, usedSteps: ReadonlySet<number>): number | null {
  const currentStep = Math.floor(nowMs / STEP_MS)
  for (
    let step = currentStep - TOTP_WINDOW_STEPS;
    step <= currentStep + TOTP_WINDOW_STEPS;
    step++
  ) {
    // The server stops accepting `step` once `step + TOTP_WINDOW_STEPS + 1` becomes current.
    const validUntilMs = (step + TOTP_WINDOW_STEPS + 1) * STEP_MS
    if (validUntilMs - nowMs >= SAFETY_MARGIN_MS && !usedSteps.has(step)) {
      return step
    }
  }
  return null
}

/**
 * Issues TOTP codes for E2E tests (#145).
 *
 * The server accepts steps `current ± TOTP_WINDOW_STEPS` and accepts each step once per user
 * (`auth:totp:used:<userId>:<step>`), whatever the secret. So used steps are tracked per user:
 * a user who re-enrols after MFA recovery has still spent the steps used with the old secret.
 *
 * Each call returns the oldest unused step the server accepts now and still accepts
 * `SAFETY_MARGIN_MS` later. Picking `Date.now() - 30_000` by hand fails whenever a step
 * boundary passes before the server checks the code.
 *
 * Only three steps are valid at once, and near a boundary only two are safe. When a user has
 * used all of them, the issuer waits for the next step (at most `SAFETY_MARGIN_MS`): that wait
 * is the TOTP protocol's own one-code-per-step limit, measured from the clock, not a guess.
 */
export function createTotpCodeIssuer(options: TotpCodeIssuerOptions = {}): TotpCodeIssuer {
  const now = options.now ?? Date.now
  const wait = options.wait ?? delay
  const usedStepsByUser = new Map<string, Set<number>>()

  return async (userId: string, base32Secret: string): Promise<string> => {
    const usedSteps = usedStepsByUser.get(userId) ?? new Set<number>()
    usedStepsByUser.set(userId, usedSteps)

    let nowMs = now()
    let step = pickStep(nowMs, usedSteps)
    if (step === null) {
      const nextBoundaryMs = (Math.floor(nowMs / STEP_MS) + 1) * STEP_MS
      await wait(nextBoundaryMs - nowMs + BOUNDARY_PADDING_MS)
      nowMs = now()
      step = pickStep(nowMs, usedSteps)
    }
    if (step === null) {
      throw new Error('No unused TOTP step for this user after waiting for the next step.')
    }

    usedSteps.add(step)
    return generateHotpForStep(decodeBase32(base32Secret), step)
  }
}
