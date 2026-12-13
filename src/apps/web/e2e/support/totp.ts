import { createHmac } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import type { Persona } from './personas.js'

/** RFC 6238 parameters of the API adapter (`auth.constants.ts`): SHA-1, 6 digits, 30 s, ±1 step. */
const STEP_MS = 30_000
const WINDOW_STEPS = 1
const DIGITS = 6
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const BYTE_MASK = 255
const LOW_NIBBLE_MASK = 15

/**
 * A code must stay valid this long after it is issued: it covers typing it into the page,
 * bcrypt-12 and the server-side check (the step-boundary lesson of #145).
 */
const SAFETY_MARGIN_MS = 5000

/** Lands just past the next step boundary, so that step is unambiguously current. */
const BOUNDARY_PADDING_MS = 250

/** The server remembers a used step for 90 s (`TOTP_REPLAY_TTL_SECONDS`); keep a little longer. */
const STEP_MEMORY = 4

/**
 * Steps already spent, per persona, shared by every worker process of this checkout. A Playwright
 * retry starts a new worker, and a re-run can start inside the 90 s replay window of the last
 * run; both would otherwise reuse a step the server rejects as a replay. The ledger lives in the
 * package's own gitignored `node_modules/.cache`, never the shared OS temp directory, where a
 * predictable name could be pre-created or symlinked by another user (CodeQL
 * `js/insecure-temporary-file`). Playwright empties `test-results/` per run, so it cannot go there.
 */
const LEDGER_DIR = fileURLToPath(
  new URL('../../node_modules/.cache/sigma-web-e2e/', import.meta.url),
)
const LEDGER_FILE = join(LEDGER_DIR, 'totp-steps.json')

type Ledger = Record<string, number[]>

function decodeBase32(secret: string): Buffer {
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const char of secret.replaceAll('=', '').toUpperCase()) {
    const index = BASE32_ALPHABET.indexOf(char)
    if (index === -1) {
      throw new RangeError('TOTP secret is not Base32.')
    }
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & BYTE_MASK)
      bits -= 8
    }
  }
  return Buffer.from(bytes)
}

/** HOTP (RFC 4226) for one TOTP step, as `generateHotpForStep` in the API adapter. */
export function totpForStep(secret: string, step: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const digest = createHmac('sha1', decodeBase32(secret)).update(counter).digest()
  const offset = (digest.at(-1) ?? 0) & LOW_NIBBLE_MASK
  // RFC 4226 dynamic truncation: 31 bits, the sign bit dropped.
  const binary = digest.readUInt32BE(offset) % 2 ** 31
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0')
}

function currentStep(nowMs: number): number {
  return Math.floor(nowMs / STEP_MS)
}

function readLedger(): Ledger {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(LEDGER_FILE, 'utf8'))
  } catch {
    return {}
  }
  if (typeof raw !== 'object' || raw === null) {
    return {}
  }
  const ledger: Ledger = {}
  for (const [key, steps] of Object.entries(raw)) {
    if (Array.isArray(steps)) {
      ledger[key] = steps.filter((step): step is number => Number.isSafeInteger(step))
    }
  }
  return ledger
}

function pickStep(nowMs: number, used: ReadonlySet<number>): number | null {
  const now = currentStep(nowMs)
  for (let step = now - WINDOW_STEPS; step <= now + WINDOW_STEPS; step++) {
    // The server stops accepting `step` once `step + WINDOW_STEPS + 1` becomes current.
    const validUntilMs = (step + WINDOW_STEPS + 1) * STEP_MS
    if (validUntilMs - nowMs >= SAFETY_MARGIN_MS && !used.has(step)) {
      return step
    }
  }
  return null
}

/**
 * Issues a TOTP code the server accepts now and still accepts `SAFETY_MARGIN_MS` later, and
 * never a step this persona has already spent (the server accepts each step once per user).
 * When every acceptable step is spent, it waits for the next step: the protocol's own
 * one-code-per-step limit, read from the clock, not a guess.
 */
export async function nextTotpCode(persona: Persona): Promise<string> {
  let ledger = readLedger()
  let used = new Set(ledger[persona.email] ?? [])
  let nowMs = Date.now()
  let step = pickStep(nowMs, used)
  if (step === null) {
    const nextBoundaryMs = (currentStep(nowMs) + 1) * STEP_MS
    await delay(nextBoundaryMs - nowMs + BOUNDARY_PADDING_MS)
    ledger = readLedger()
    used = new Set(ledger[persona.email] ?? [])
    nowMs = Date.now()
    step = pickStep(nowMs, used)
  }
  if (step === null) {
    throw new Error(`No unused TOTP step for ${persona.email} after waiting for the next step.`)
  }

  const oldestRemembered = currentStep(nowMs) - STEP_MEMORY
  ledger[persona.email] = [...used, step].filter((spent) => spent >= oldestRemembered)
  mkdirSync(LEDGER_DIR, { recursive: true, mode: 0o700 })
  writeFileSync(LEDGER_FILE, JSON.stringify(ledger), { mode: 0o600 })
  return totpForStep(persona.totpSecret, step)
}

/** A six-digit code that matches none of the steps the server could accept in the next minute. */
export function invalidTotpCode(persona: Persona): string {
  const now = currentStep(Date.now())
  const nearby = new Set<string>()
  for (let step = now - 2; step <= now + 3; step++) {
    nearby.add(totpForStep(persona.totpSecret, step))
  }
  let candidate = 0
  while (nearby.has(String(candidate).padStart(DIGITS, '0'))) {
    candidate += 1
  }
  return String(candidate).padStart(DIGITS, '0')
}
