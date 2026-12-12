import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

import { Injectable } from '@nestjs/common'

import {
  TOTP_DIGITS,
  TOTP_ISSUER,
  TOTP_STEP_SECONDS,
  TOTP_WINDOW_STEPS,
} from '@/modules/auth/domain/auth.constants.js'

import type {
  TotpPort,
  TotpVerificationResult,
} from '@/modules/auth/application/ports/totp.port.js'

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const TOTP_PATTERN = /^\d{6}$/u
const SECRET_BYTE_LENGTH = 20
const BYTE_MASK = 255
const LOW_NIBBLE_MASK = 15
const SIGN_BIT_MASK = 127

export function encodeBase32(bytes: Uint8Array): string {
  let bits = 0
  let value = 0
  let output = ''

  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31] ?? ''
      bits -= 5
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31] ?? ''
  }

  return output
}

export function decodeBase32(rawSecret: string): Buffer {
  const normalized = rawSecret.trim().replaceAll(/=+$/gu, '').toUpperCase()
  if (normalized.length === 0) {
    throw new RangeError('TOTP Base32 secret cannot be empty.')
  }

  let bits = 0
  let value = 0
  const bytes: number[] = []

  for (const char of normalized) {
    const idx = BASE32_ALPHABET.indexOf(char)
    if (idx === -1) {
      throw new RangeError('TOTP secret contains invalid Base32 characters.')
    }
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & BYTE_MASK)
      bits -= 8
    }
  }

  return Buffer.from(bytes)
}

export function generateHotpForStep(secretKey: Buffer, stepCounter: number): string {
  const counterBuf = Buffer.alloc(8)
  counterBuf.writeBigUInt64BE(BigInt(stepCounter), 0)

  const hmac = createHmac('sha1', secretKey).update(counterBuf).digest()
  const lastByte = hmac.at(-1)
  if (lastByte === undefined) {
    throw new RangeError('Unexpected empty HMAC digest.')
  }
  const offset = lastByte & LOW_NIBBLE_MASK
  const b0 = hmac[offset] ?? 0
  const b1 = hmac[offset + 1] ?? 0
  const b2 = hmac[offset + 2] ?? 0
  const b3 = hmac[offset + 3] ?? 0

  const binary =
    ((b0 & SIGN_BIT_MASK) << 24) |
    ((b1 & BYTE_MASK) << 16) |
    ((b2 & BYTE_MASK) << 8) |
    (b3 & BYTE_MASK)
  const otp = binary % 10 ** TOTP_DIGITS
  return String(otp).padStart(TOTP_DIGITS, '0')
}

export function generateTotpCode(base32Secret: string, timestampMs: number = Date.now()): string {
  const key = decodeBase32(base32Secret)
  const step = Math.floor(timestampMs / 1000 / TOTP_STEP_SECONDS)
  return generateHotpForStep(key, step)
}

@Injectable()
export class Rfc6238TotpAdapter implements TotpPort {
  generateSecret(): string {
    return encodeBase32(randomBytes(SECRET_BYTE_LENGTH))
  }

  verifyCode(base32Secret: string, code: string, now: Date): TotpVerificationResult {
    if (!TOTP_PATTERN.test(code)) {
      return { valid: false, matchedStep: null }
    }

    let key: Buffer
    try {
      key = decodeBase32(base32Secret)
    } catch {
      return { valid: false, matchedStep: null }
    }

    const currentStep = Math.floor(now.getTime() / 1000 / TOTP_STEP_SECONDS)
    const candidateBuf = Buffer.from(code, 'utf8')

    const offsets = [0]
    for (let i = 1; i <= TOTP_WINDOW_STEPS; i += 1) {
      offsets.push(-i, i)
    }

    for (const offset of offsets) {
      const step = currentStep + offset
      if (step < 0) {
        continue
      }
      const expectedBuf = Buffer.from(generateHotpForStep(key, step), 'utf8')
      if (timingSafeEqual(candidateBuf, expectedBuf)) {
        return { valid: true, matchedStep: step }
      }
    }

    return { valid: false, matchedStep: null }
  }

  buildProvisioningUri(base32Secret: string, accountName: string): string {
    const issuer = encodeURIComponent(TOTP_ISSUER)
    const label = `${issuer}:${encodeURIComponent(accountName)}`
    return (
      `otpauth://totp/${label}?secret=${base32Secret}&issuer=${issuer}` +
      `&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`
    )
  }
}
