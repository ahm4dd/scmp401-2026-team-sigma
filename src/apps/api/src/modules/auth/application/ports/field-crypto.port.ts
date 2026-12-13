import type { StepUpPayload } from '@/modules/auth/application/ports/step-up-mfa.port.js'

export const FIELD_CRYPTO_TOKEN = Symbol('FIELD_CRYPTO_TOKEN')

export interface FieldCryptoPort {
  encrypt(plaintext: string): string
  decrypt(envelope: string): string
  hmacBackupCode(code: string): string
  sha256Hex(raw: string): string
  generateRandomHex(byteLength: number): string
  canonicalStepUpPayloadHash(payload: StepUpPayload): string
}
