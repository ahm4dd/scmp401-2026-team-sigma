import { describe, expect, it } from 'vitest'

import {
  decodeBase32,
  generateHotpForStep,
} from '@/modules/auth/infrastructure/adapters/rfc6238-totp.adapter.js'

import { createTotpCodeIssuer } from './totp-codes.js'

const USER = 'user-1'
const SECRET = 'JBSWY3DPEHPK3PXP'
const OTHER_SECRET = 'KRSXG5CTMVRXEZLU'
const STEP_MS = 30_000

function codeFor(secret: string, step: number): string {
  return generateHotpForStep(decodeBase32(secret), step)
}

function fakeClock(startMs: number) {
  let nowMs = startMs
  const waits: number[] = []
  return {
    waits,
    advance: (ms: number) => {
      nowMs += ms
    },
    options: {
      now: () => nowMs,
      wait: async (ms: number) => {
        waits.push(ms)
        nowMs += ms
      },
    },
  }
}

describe('createTotpCodeIssuer (test support)', () => {
  it('issues the previous step first when it stays valid past the safety margin', async () => {
    const clock = fakeClock(100 * STEP_MS + 1000)
    const nextCode = createTotpCodeIssuer(clock.options)

    await expect(nextCode(USER, SECRET)).resolves.toBe(codeFor(SECRET, 99))
    await expect(nextCode(USER, SECRET)).resolves.toBe(codeFor(SECRET, 100))
    await expect(nextCode(USER, SECRET)).resolves.toBe(codeFor(SECRET, 101))
    expect(clock.waits).toEqual([])
  })

  it('skips the previous step when the boundary is inside the safety margin', async () => {
    const clock = fakeClock(101 * STEP_MS - 1000)
    const nextCode = createTotpCodeIssuer(clock.options)

    await expect(nextCode(USER, SECRET)).resolves.toBe(codeFor(SECRET, 100))
    await expect(nextCode(USER, SECRET)).resolves.toBe(codeFor(SECRET, 101))
  })

  it('never reuses a step for the same user as time moves on', async () => {
    const clock = fakeClock(100 * STEP_MS + 1000)
    const nextCode = createTotpCodeIssuer(clock.options)

    await expect(nextCode(USER, SECRET)).resolves.toBe(codeFor(SECRET, 99))
    clock.advance(STEP_MS)
    await expect(nextCode(USER, SECRET)).resolves.toBe(codeFor(SECRET, 100))
    await expect(nextCode(USER, SECRET)).resolves.toBe(codeFor(SECRET, 101))
    await expect(nextCode(USER, SECRET)).resolves.toBe(codeFor(SECRET, 102))
  })

  it('keeps used steps per user when the secret changes, like the server replay guard', async () => {
    const clock = fakeClock(100 * STEP_MS + 1000)
    const nextCode = createTotpCodeIssuer(clock.options)

    await expect(nextCode(USER, SECRET)).resolves.toBe(codeFor(SECRET, 99))
    await expect(nextCode(USER, OTHER_SECRET)).resolves.toBe(codeFor(OTHER_SECRET, 100))
  })

  it('tracks users separately', async () => {
    const clock = fakeClock(100 * STEP_MS + 1000)
    const nextCode = createTotpCodeIssuer(clock.options)

    await expect(nextCode(USER, SECRET)).resolves.toBe(codeFor(SECRET, 99))
    await expect(nextCode('user-2', SECRET)).resolves.toBe(codeFor(SECRET, 99))
  })

  it('waits for the next step when every safe step is used, then issues it', async () => {
    const clock = fakeClock(101 * STEP_MS - 1000)
    const nextCode = createTotpCodeIssuer(clock.options)
    await nextCode(USER, SECRET)
    await nextCode(USER, SECRET)

    await expect(nextCode(USER, SECRET)).resolves.toBe(codeFor(SECRET, 102))
    expect(clock.waits).toHaveLength(1)
    expect(clock.waits[0]).toBeLessThanOrEqual(1000 + 50)
  })
})
