export const TOTP_PORT_TOKEN = Symbol('TOTP_PORT_TOKEN')

export interface TotpVerificationResult {
  readonly valid: boolean
  readonly matchedStep: number | null
}

export interface TotpPort {
  generateSecret(): string
  verifyCode(base32Secret: string, code: string, now: Date): TotpVerificationResult
}
