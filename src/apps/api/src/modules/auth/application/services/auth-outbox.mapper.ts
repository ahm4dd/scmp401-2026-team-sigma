import type { StepUpActionValue } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import type {
  OutboxJsonValue,
  OutboxMessage,
} from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

export const AUTH_OUTBOX_EVENT_TYPE = {
  LOGIN_SUCCEEDED: 'auth.login_succeeded',
  LOGIN_FAILED: 'auth.login_failed',
  LOGIN_BLOCKED_FROZEN: 'auth.login_blocked_frozen',
  LOGIN_BLOCKED_LOCKED: 'auth.login_blocked_locked',
  LOCKOUT_EXPIRED: 'auth.lockout_expired',
  ACCOUNT_LOCKED: 'auth.account_locked',
  LOGOUT_COMPLETED: 'auth.logout_completed',
  FORBIDDEN_ROLE: 'auth.forbidden_role',
  STEP_UP_ISSUED: 'auth.step_up_issued',
  STEP_UP_FAILED: 'auth.step_up_failed',
  PASSWORD_RECOVERY_REQUESTED: 'auth.password_recovery_requested',
  PASSWORD_RECOVERY_FAILED: 'auth.password_recovery_failed',
  PASSWORD_RESET_COMPLETED: 'auth.password_reset_completed',
  MFA_RECOVERY_FAILED: 'auth.mfa_recovery_failed',
  MFA_RECOVERY_COMPLETED: 'auth.mfa_recovery_completed',
  STAFF_KYC_REFERENCE_ISSUED: 'auth.staff_kyc_reference_issued',
  RECOVERY_LIMIT_EXCEEDED: 'auth.recovery_limit_exceeded',
  ACCOUNT_UNLOCKED: 'auth.account_unlocked',
  UNLOCK_REJECTED_FROZEN: 'auth.unlock_rejected_frozen',
  SESSIONS_REVOKED: 'auth.sessions_revoked',
} as const

export type AuthOutboxEventType =
  (typeof AUTH_OUTBOX_EVENT_TYPE)[keyof typeof AUTH_OUTBOX_EVENT_TYPE]

export interface AuthAuditOutboxInput {
  readonly eventId: string
  readonly eventType: AuthOutboxEventType
  readonly aggregateType: 'user' | 'session'
  readonly aggregateId?: string | null
  readonly actorId: string | null
  readonly role: RoleValue | null
  readonly resourceType: 'user' | 'session' | 'recovery_token' | null
  readonly resourceId: string | null
  readonly outcome: 'SUCCESS' | 'FAILURE'
  readonly reasonCode: string | null
  readonly requestId: string
  readonly occurredAt: Date
  readonly data?: Readonly<Record<string, OutboxJsonValue>>
}

export function toAuthOutboxMessage(input: AuthAuditOutboxInput): OutboxMessage {
  return {
    eventId: input.eventId,
    eventType: input.eventType,
    aggregateType: input.aggregateType,
    // `outbox_events.aggregate_id` is `uuid NOT NULL`; use eventId when target user is unknown.
    aggregateId: input.aggregateId ?? input.eventId,
    audit: {
      actorId: input.actorId,
      role: input.role,
      accountId: null,
      action: input.eventType,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      amount: null,
      outcome: input.outcome,
      reasonCode: input.reasonCode,
      requestId: input.requestId,
      occurredAt: input.occurredAt.toISOString(),
    },
    data: input.data ?? {},
  }
}

export function toStepUpIssuedOutboxMessage(input: {
  readonly eventId: string
  readonly userId: string
  readonly role: RoleValue
  readonly action: StepUpActionValue
  readonly expiresAt: Date
  readonly requestId: string
  readonly occurredAt: Date
}): OutboxMessage {
  return toAuthOutboxMessage({
    eventId: input.eventId,
    eventType: AUTH_OUTBOX_EVENT_TYPE.STEP_UP_ISSUED,
    aggregateType: 'user',
    aggregateId: input.userId,
    actorId: input.userId,
    role: input.role,
    resourceType: 'user',
    resourceId: input.userId,
    outcome: 'SUCCESS',
    reasonCode: input.action,
    requestId: input.requestId,
    occurredAt: input.occurredAt,
    data: {
      action: input.action,
      expiresAt: input.expiresAt.toISOString(),
    },
  })
}
