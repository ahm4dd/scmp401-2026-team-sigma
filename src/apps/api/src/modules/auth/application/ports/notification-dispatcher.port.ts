export const NOTIFICATION_DISPATCHER_TOKEN = Symbol('NOTIFICATION_DISPATCHER_TOKEN')

export interface PasswordResetDispatchInput {
  readonly userId: string
  readonly email: string
  readonly resetToken: string
  readonly expiresAt: Date
  readonly requestId: string
}

export interface LockoutNoticeDispatchInput {
  readonly userId: string
  readonly email: string
  readonly lockedUntil: Date
  readonly requestId: string
}

export interface MfaRecoveryNoticeDispatchInput {
  readonly userId: string
  readonly email: string
  readonly cooldownUntil: Date
  readonly requestId: string
}

export interface NotificationDispatcherPort {
  dispatchPasswordResetToken(input: PasswordResetDispatchInput): Promise<void>
  dispatchLockoutNotice(input: LockoutNoticeDispatchInput): Promise<void>
  dispatchMfaRecoveryNotice(input: MfaRecoveryNoticeDispatchInput): Promise<void>
}
