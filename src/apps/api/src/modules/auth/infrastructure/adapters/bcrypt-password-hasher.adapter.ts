import { Injectable } from '@nestjs/common'
import bcrypt from 'bcrypt'

import { BCRYPT_COST, MAX_PASSWORD_UTF8_BYTES } from '@/modules/auth/domain/auth.constants.js'

import type { PasswordHasherPort } from '@/modules/auth/application/ports/password-hasher.port.js'

@Injectable()
export class BcryptPasswordHasherAdapter implements PasswordHasherPort {
  #dummyHashPromise: Promise<string> | null = null

  async hash(password: string): Promise<string> {
    if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_UTF8_BYTES) {
      throw new RangeError('Password exceeds maximum 72 UTF-8 byte BCrypt input limit.')
    }
    return bcrypt.hash(password, BCRYPT_COST)
  }

  async compare(password: string, hash: string): Promise<boolean> {
    if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_UTF8_BYTES) {
      return false
    }
    return bcrypt.compare(password, hash)
  }

  async dummyCompare(password: string): Promise<void> {
    this.#dummyHashPromise ??= bcrypt.hash('sigma-timing-equalizer-secret', BCRYPT_COST)
    const dummyHash = await this.#dummyHashPromise
    const safePassword =
      Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_UTF8_BYTES ? 'x' : password
    await bcrypt.compare(safePassword, dummyHash)
  }
}
