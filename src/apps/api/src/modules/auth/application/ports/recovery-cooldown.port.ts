/**
 * Cross-context port exposing a user's active 24-hour MFA-recovery outbound cooldown status
 * ($200.00/day combined outbound transfer & payment cap, SR-1.4, UC-08) to `transfers` and `payments`.
 */
export const RECOVERY_COOLDOWN_PORT_TOKEN = Symbol('RECOVERY_COOLDOWN_PORT_TOKEN')

export interface RecoveryCooldownStatus {
  readonly active: boolean
  readonly cooldownUntil: Date | null
  readonly dailyOutboundCap: string
}

export interface RecoveryCooldownPort {
  getCooldownStatus(userId: string): Promise<RecoveryCooldownStatus>
}
