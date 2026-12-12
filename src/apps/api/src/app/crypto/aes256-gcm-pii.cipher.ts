import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Env } from '@/app/config/env.schema.js'
import type {
  PiiCipherOptions,
  PiiCipherPort,
} from '@/shared-kernel/application/ports/pii-cipher.port.js'

const ENVELOPE_VERSION = 'v1'
const AES_GCM_IV_BYTES = 12
const AES_GCM_TAG_BYTES = 16
const AES_KEY_BYTES = 32
const CANONICAL_BASE64_PATTERN = /^[A-Za-z0-9+/]+=*$/u

function assertKey(key: Buffer): void {
  if (key.length !== AES_KEY_BYTES) {
    throw new DomainError(ErrorCode.ERR_INTERNAL)
  }
}

export function encryptAes256Gcm(
  plaintext: string,
  key: Buffer,
  options?: PiiCipherOptions,
): string {
  assertKey(key)
  const iv = randomBytes(AES_GCM_IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  if (options?.aad !== undefined) {
    cipher.setAAD(Buffer.from(options.aad, 'utf8'))
  }
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${ENVELOPE_VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`
}

export function decryptAes256Gcm(
  envelope: string,
  key: Buffer,
  options?: PiiCipherOptions,
): string {
  assertKey(key)
  const parts = envelope.split(':')
  if (parts.length !== 4) {
    throw new RangeError('Invalid AES-256-GCM envelope format.')
  }

  const [version, ivBase64, tagBase64, ciphertextBase64] = parts
  if (version !== ENVELOPE_VERSION || !ivBase64 || !tagBase64 || ciphertextBase64 === undefined) {
    throw new RangeError('Unsupported AES-256-GCM envelope version.')
  }

  const iv = Buffer.from(ivBase64, 'base64')
  const tag = Buffer.from(tagBase64, 'base64')
  const ciphertext = Buffer.from(ciphertextBase64, 'base64')

  if (
    iv.length !== AES_GCM_IV_BYTES ||
    tag.length !== AES_GCM_TAG_BYTES ||
    iv.toString('base64') !== ivBase64 ||
    tag.toString('base64') !== tagBase64 ||
    ciphertext.toString('base64') !== ciphertextBase64
  ) {
    throw new RangeError('Invalid AES-256-GCM envelope encoding.')
  }

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    if (options?.aad !== undefined) {
      decipher.setAAD(Buffer.from(options.aad, 'utf8'))
    }
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    throw new RangeError('Failed to authenticate AES-256-GCM envelope.')
  }
}

function decodeAesKey(rawKey: string | undefined): Buffer | null {
  if (!rawKey || !CANONICAL_BASE64_PATTERN.test(rawKey) || rawKey.length % 4 !== 0) {
    return null
  }
  const decoded = Buffer.from(rawKey, 'base64')
  if (decoded.length !== AES_KEY_BYTES || decoded.toString('base64') !== rawKey) {
    return null
  }
  return decoded
}

/**
 * Reusable AES-256-GCM PII cipher backed by `MFA_ENCRYPTION_KEY` (SR-1, NFR Security-Storage).
 * Uses a fresh 96-bit CSPRNG IV per encryption and rejects corrupted envelopes with sanitized RangeError.
 *
 * Envelope `v1:` preserves compatibility with seeded `auth_schema` ciphertexts (no AAD).
 * Pass `{ aad }` on new PII fields to bind row/column context; future HKDF key derivation and
 * zero-downtime key rotation will introduce a versioned `v2:` keyring format.
 */
@Injectable()
export class Aes256GcmPiiCipher implements PiiCipherPort {
  readonly #key: Buffer | null

  constructor(private readonly configService: ConfigService<Env, true>) {
    const rawKey = this.configService.get('MFA_ENCRYPTION_KEY', { infer: true })
    this.#key = decodeAesKey(rawKey)
  }

  #requireKey(): Buffer {
    if (this.#key === null) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    return this.#key
  }

  encrypt(plaintext: string, options?: PiiCipherOptions): string {
    return encryptAes256Gcm(plaintext, this.#requireKey(), options)
  }

  decrypt(envelope: string, options?: PiiCipherOptions): string {
    return decryptAes256Gcm(envelope, this.#requireKey(), options)
  }
}
