export const TOTP_PORT_TOKEN = Symbol('TOTP_PORT_TOKEN')

export interface TotpVerificationResult {
  readonly valid: boolean
  readonly matchedStep: number | null
}

export interface TotpPort {
  generateSecret(): string
  verifyCode(base32Secret: string, code: string, now: Date): TotpVerificationResult
  /**
   * `otpauth://totp/...` URI that authenticator apps import (Key Uri Format). It contains the
   * raw secret: return it to the user once and never log, audit, or persist it (#124).
   */
  buildProvisioningUri(base32Secret: string, accountName: string): string
}
