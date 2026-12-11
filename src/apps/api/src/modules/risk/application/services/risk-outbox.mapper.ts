import { OverdraftSuspendedEvent } from '@/modules/risk/domain/events/overdraft-suspended.event.js'
import { RiskEvaluatedEvent } from '@/modules/risk/domain/events/risk-evaluated.event.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { OutboxMessage } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type {
  AccountEligibilityDecision,
  RiskAccountType,
} from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'
import type { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

/** Outbox `event_type` / audit `action` values produced by the risk context (ADR 0005). */
export const RISK_OUTBOX_EVENT_TYPE = {
  OVERDRAFT_SUSPENDED: 'risk.overdraft_suspended',
  PROFILE_EVALUATED: 'risk.profile_evaluated',
  ACCOUNT_OPENING_APPROVED: 'risk.account_opening_approved',
  ACCOUNT_OPENING_REJECTED: 'risk.account_opening_rejected',
  KYC_MANUAL_REVIEW_REQUIRED: 'risk.kyc_manual_review_required',
} as const

const RISK_PROFILE_RESOURCE = 'risk_profile'
const USER_RESOURCE = 'user'

export interface RiskOutboxContext {
  readonly requestId: string
  readonly actorId?: string | null
  readonly role?: RoleValue | null
}

export interface AccountOpeningApprovedOutboxInput {
  readonly eventId: string
  readonly userId: string
  readonly riskProfileId: string
  readonly accountId: string | null
  readonly accountType: RiskAccountType
  readonly openingDeposit?: Money
  readonly decision: AccountEligibilityDecision
  readonly actorId: string | null
  readonly role: RoleValue | null
  readonly requestId: string
  readonly occurredAt: Date
}

export type AccountOpeningRejectionCode =
  | typeof ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED
  | typeof ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED

export interface AccountOpeningRejectedOutboxInput {
  readonly eventId: string
  readonly userId: string
  readonly riskProfileId: string | null
  readonly accountId: string | null
  readonly accountType: RiskAccountType
  readonly kycVerified: boolean
  readonly openingDeposit?: Money
  readonly trustScore: number | null
  readonly riskTier: RiskTierValue | null
  readonly reasonCode: AccountOpeningRejectionCode
  readonly actorId: string | null
  readonly role: RoleValue | null
  readonly requestId: string
  readonly occurredAt: Date
}

function normalizeContext(context: string | RiskOutboxContext): {
  readonly requestId: string
  readonly actorId: string | null
  readonly role: RoleValue | null
} {
  if (typeof context === 'string') {
    return { requestId: context, actorId: null, role: null }
  }
  return {
    requestId: context.requestId,
    actorId: context.actorId ?? null,
    role: context.role ?? null,
  }
}

function overdraftSuspendedMessage(
  event: OverdraftSuspendedEvent,
  requestId: string,
): OutboxMessage {
  return {
    eventId: event.eventId,
    eventType: RISK_OUTBOX_EVENT_TYPE.OVERDRAFT_SUSPENDED,
    aggregateType: RISK_PROFILE_RESOURCE,
    aggregateId: event.riskProfileId,
    audit: {
      // Raised by the month-end evaluation job, not by an authenticated user.
      actorId: null,
      role: null,
      // Per-customer decision: it applies to every Current Account of `data.userId`.
      accountId: null,
      action: RISK_OUTBOX_EVENT_TYPE.OVERDRAFT_SUSPENDED,
      resourceType: RISK_PROFILE_RESOURCE,
      resourceId: event.riskProfileId,
      amount: null,
      outcome: 'SUCCESS',
      reasonCode: 'NEGATIVE_NRP_CONSECUTIVE_CYCLES',
      requestId,
      occurredAt: event.occurredAt.toISOString(),
    },
    data: {
      userId: event.userId,
      riskProfileId: event.riskProfileId,
      billingCycle: event.billingCycle,
      consecutiveNegativeCycles: event.consecutiveNegativeCycles,
      // SR-2.4: L_max -> $0.00 for every Current Account of the customer.
      overdraftLimit: Money.zero().toDb(),
      exposureAtDefault: event.exposureAtDefault.toDb(),
      expectedLoss: event.expectedLoss.toDb(),
      grossProfit: event.grossProfit.toDb(),
      netRiskAdjustedProfit: event.netRiskAdjustedProfit.toDb(),
      evaluatedAt: event.evaluatedAt.toISOString(),
    },
  }
}

function profileEvaluatedMessage(
  event: RiskEvaluatedEvent,
  context: {
    readonly requestId: string
    readonly actorId: string | null
    readonly role: RoleValue | null
  },
): OutboxMessage {
  return {
    eventId: event.eventId,
    eventType: RISK_OUTBOX_EVENT_TYPE.PROFILE_EVALUATED,
    aggregateType: RISK_PROFILE_RESOURCE,
    aggregateId: event.riskProfileId,
    audit: {
      actorId: context.actorId,
      role: context.role,
      accountId: null,
      action: RISK_OUTBOX_EVENT_TYPE.PROFILE_EVALUATED,
      resourceType: RISK_PROFILE_RESOURCE,
      resourceId: event.riskProfileId,
      amount: null,
      outcome: 'SUCCESS',
      reasonCode: null,
      requestId: context.requestId,
      occurredAt: event.occurredAt.toISOString(),
    },
    data: {
      userId: event.userId,
      riskProfileId: event.riskProfileId,
      trustScore: event.trustScore,
      riskTier: event.riskTier,
      probabilityOfDefault: event.probabilityOfDefault,
      evaluatedAt: event.evaluatedAt.toISOString(),
    },
  }
}

export function toAccountOpeningApprovedOutboxMessage(
  input: AccountOpeningApprovedOutboxInput,
): OutboxMessage {
  return {
    eventId: input.eventId,
    eventType: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_APPROVED,
    aggregateType: RISK_PROFILE_RESOURCE,
    aggregateId: input.riskProfileId,
    audit: {
      actorId: input.actorId,
      role: input.role,
      accountId: input.accountId,
      action: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_APPROVED,
      resourceType: RISK_PROFILE_RESOURCE,
      resourceId: input.riskProfileId,
      amount: input.openingDeposit?.toDb() ?? null,
      outcome: 'SUCCESS',
      reasonCode: null,
      requestId: input.requestId,
      occurredAt: input.occurredAt.toISOString(),
    },
    data: {
      userId: input.userId,
      riskProfileId: input.riskProfileId,
      accountId: input.accountId,
      accountType: input.accountType,
      trustScore: input.decision.trustScore,
      riskTier: input.decision.riskTier,
      overdraftLimit: input.decision.overdraftLimit.toDb(),
      overdraftSuspended: input.decision.overdraftSuspended,
      openingDeposit: input.openingDeposit?.toDb() ?? null,
      evaluatedAt: input.occurredAt.toISOString(),
    },
  }
}

/**
 * Builds the transactional audit/staff-routing outbox message for an account-opening risk
 * rejection (`ERR_KYC_MANUAL_REVIEW_REQUIRED` or `ERR_RISK_THRESHOLD_EXCEEDED`).
 * Uses `outcome: 'FAILURE'` to match `audit_schema.audit_outcome_enum`.
 */
export function toAccountOpeningRejectedOutboxMessage(
  input: AccountOpeningRejectedOutboxInput,
): OutboxMessage {
  const manualReviewRequired = input.reasonCode === ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED
  const eventType = manualReviewRequired
    ? RISK_OUTBOX_EVENT_TYPE.KYC_MANUAL_REVIEW_REQUIRED
    : RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_REJECTED
  const aggregateType = input.riskProfileId === null ? USER_RESOURCE : RISK_PROFILE_RESOURCE
  const aggregateId = input.riskProfileId ?? input.userId

  return {
    eventId: input.eventId,
    eventType,
    aggregateType,
    aggregateId,
    audit: {
      actorId: input.actorId,
      role: input.role,
      accountId: input.accountId,
      action: eventType,
      resourceType: aggregateType,
      resourceId: aggregateId,
      amount: input.openingDeposit?.toDb() ?? null,
      outcome: 'FAILURE',
      reasonCode: input.reasonCode,
      requestId: input.requestId,
      occurredAt: input.occurredAt.toISOString(),
    },
    data: {
      userId: input.userId,
      riskProfileId: input.riskProfileId,
      accountId: input.accountId,
      accountType: input.accountType,
      kycVerified: input.kycVerified,
      trustScore: input.trustScore,
      riskTier: input.riskTier,
      openingDeposit: input.openingDeposit?.toDb() ?? null,
      reasonCode: input.reasonCode,
      manualReviewRequired,
      evaluatedAt: input.occurredAt.toISOString(),
    },
  }
}

/**
 * Maps the risk aggregate's pending domain events to outbox messages. An event without a mapping
 * fails the whole transaction (ERR_INTERNAL) instead of being dropped silently.
 */
export function toRiskOutboxMessages(
  events: readonly DomainEvent[],
  context: string | RiskOutboxContext,
): OutboxMessage[] {
  const normalized = normalizeContext(context)
  return events.map((event) => {
    if (event instanceof OverdraftSuspendedEvent) {
      return overdraftSuspendedMessage(event, normalized.requestId)
    }
    if (event instanceof RiskEvaluatedEvent) {
      return profileEvaluatedMessage(event, normalized)
    }
    throw new DomainError(ErrorCode.ERR_INTERNAL)
  })
}
