export const RECOVERY_COOLDOWN_PORT_TOKEN = Symbol('RECOVERY_COOLDOWN_PORT_TOKEN')

/**
 * Cross-context boundary port for checking the 24-hour $200.00/day outbound cap
 * following MFA recovery (SR-1.4, ADR 0003). Replaced by AuthModule in S3-14.
 */
export interface RecoveryCooldownPort {
  isInRecoveryCooldown(userId: string, now: Date): Promise<boolean>
}
