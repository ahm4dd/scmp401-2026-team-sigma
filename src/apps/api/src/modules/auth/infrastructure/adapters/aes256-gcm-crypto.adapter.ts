import { createHash, createHmac, randomBytes } from 'node:crypto'

import { Inject, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import canonicalize from 'canonicalize'

import { PII_CIPHER_PORT_TOKEN } from '@/shared-kernel/application/ports/pii-cipher.port.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { Env } from '@/app/config/env.schema.js'
import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type { StepUpPayload } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import type { PiiCipherPort } from '@/shared-kernel/application/ports/pii-cipher.port.js'

@Injectable()
export class Aes256GcmCryptoAdapter implements FieldCryptoPort {
  readonly #backupCodePepper: string | undefined

  constructor(
    private readonly configService: ConfigService<Env, true>,
    @Inject(PII_CIPHER_PORT_TOKEN)
    private readonly piiCipher: PiiCipherPort,
  ) {
    this.#backupCodePepper = this.configService.get('BACKUP_CODE_PEPPER', { infer: true })
  }

  #requirePepper(): string {
    if (!this.#backupCodePepper || this.#backupCodePepper.trim().length < 32) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    return this.#backupCodePepper
  }

  encrypt(plaintext: string): string {
    return this.piiCipher.encrypt(plaintext)
  }

  decrypt(envelope: string): string {
    return this.piiCipher.decrypt(envelope)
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
        ? payload.toAccountId !== undefined
          ? {
              action: payload.action,
              fromAccountId: payload.fromAccountId,
              toAccountId: payload.toAccountId,
              amount: Money.fromDb(payload.amount).toDb(),
            }
          : {
              action: payload.action,
              fromAccountId: payload.fromAccountId,
              toAccountNumber: payload.toAccountNumber,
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
