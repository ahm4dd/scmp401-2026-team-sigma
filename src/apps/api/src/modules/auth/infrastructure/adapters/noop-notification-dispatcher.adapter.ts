import { Injectable } from '@nestjs/common'

import type {
  LockoutNoticeDispatchInput,
  MfaRecoveryNoticeDispatchInput,
  NotificationDispatcherPort,
  PasswordResetDispatchInput,
} from '@/modules/auth/application/ports/notification-dispatcher.port.js'

/**
 * Safe default notification dispatcher (Rule 02: never log reset tokens, OTPs, or raw PII).
 * Overridden in tests to capture dispatched recovery tokens without exposing them in logs.
 */
@Injectable()
export class NoopNotificationDispatcherAdapter implements NotificationDispatcherPort {
  async dispatchPasswordResetToken(_input: PasswordResetDispatchInput): Promise<void> {
    return undefined
  }

  async dispatchLockoutNotice(_input: LockoutNoticeDispatchInput): Promise<void> {
    return undefined
  }

  async dispatchMfaRecoveryNotice(_input: MfaRecoveryNoticeDispatchInput): Promise<void> {
    return undefined
  }
}
