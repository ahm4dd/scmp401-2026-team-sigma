import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'

import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import canonicalize from 'canonicalize'

import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { Env } from '@/app/config/env.schema.js'
import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type { StepUpPayload } from '@/modules/auth/application/ports/step-up-mfa.port.js'

const ENVELOPE_VERSION = 'v1'
const AES_GCM_IV_BYTES = 12
const AES_GCM_TAG_BYTES = 16
const AES_KEY_BYTES = 32

@Injectable()
export class Aes256GcmCryptoAdapter implements FieldCryptoPort {
  readonly #mfaKey: Buffer | null
  readonly #backupCodePepper: string | undefined

  constructor(private readonly configService: ConfigService<Env, true>) {
    const rawKey = this.configService.get('MFA_ENCRYPTION_KEY', { infer: true })
    this.#mfaKey = rawKey ? Buffer.from(rawKey, 'base64') : null
    this.#backupCodePepper = this.configService.get('BACKUP_CODE_PEPPER', { infer: true })
  }

  #requireAesKey(): Buffer {
    if (this.#mfaKey === null || this.#mfaKey.length !== AES_KEY_BYTES) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    return this.#mfaKey
  }

  #requirePepper(): string {
    if (!this.#backupCodePepper || this.#backupCodePepper.trim().length < 32) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    return this.#backupCodePepper
  }

  encrypt(plaintext: string): string {
    const key = this.#requireAesKey()
    const iv = randomBytes(AES_GCM_IV_BYTES)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    const tag = cipher.getAuthTag()
    return `${ENVELOPE_VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`
  }

  decrypt(envelope: string): string {
    const key = this.#requireAesKey()
    const parts = envelope.split(':')
    if (parts.length !== 4) {
      throw new RangeError('Invalid AES-256-GCM envelope format.')
    }
    const [version, ivBase64, tagBase64, ciphertextBase64] = parts
    if (version !== ENVELOPE_VERSION || !ivBase64 || !tagBase64 || !ciphertextBase64) {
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

    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  }

  hmacBackupCode(code: string): string {
    const pepper = this.#requirePepper()
    return createHmac('sha256', pepper).update(code.trim().toUpperCase(), 'utf8').digest('hex')
  }

  sha256Hex(raw: string): string {
    return createHash('sha256').update(raw, 'utf8').digest('hex')
  }

  generateRandomHex(byteLength: number): string {
    return randomBytes(byteLength).toString('hex')
  }

  canonicalStepUpPayloadHash(payload: StepUpPayload): string {
    const normalizedPayload =
      payload.action === 'TRANSFER'
        ? {
            action: payload.action,
            fromAccountId: payload.fromAccountId,
            toAccountId: payload.toAccountId,
            amount: Money.fromDb(payload.amount).toDb(),
          }
        : payload.action === 'ACCOUNT_FREEZE'
          ? {
              action: payload.action,
              accountId: payload.accountId,
              reasonCode: payload.reasonCode.trim(),
            }
          : {
              action: payload.action,
              userId: payload.userId,
              reasonCode: payload.reasonCode.trim(),
            }

    const canonical = canonicalize(normalizedPayload)
    if (canonical === undefined) {
      throw new TypeError('Unable to canonicalize step-up payload.')
    }
    return this.sha256Hex(canonical)
  }
}
