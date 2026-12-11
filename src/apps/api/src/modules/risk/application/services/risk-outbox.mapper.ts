import { OverdraftSuspendedEvent } from '@/modules/risk/domain/events/overdraft-suspended.event.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { OutboxMessage } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

/** Outbox `event_type` / audit `action` values produced by the risk context (ADR 0005). */
export const RISK_OUTBOX_EVENT_TYPE = {
  OVERDRAFT_SUSPENDED: 'risk.overdraft_suspended',
} as const

const RISK_PROFILE_RESOURCE = 'risk_profile'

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

/**
 * Maps the risk aggregate's pending domain events to outbox messages. An event without a mapping
 * fails the whole transaction (ERR_INTERNAL) instead of being dropped silently.
 */
export function toRiskOutboxMessages(
  events: readonly DomainEvent[],
  requestId: string,
): OutboxMessage[] {
  return events.map((event) => {
    if (event instanceof OverdraftSuspendedEvent) {
      return overdraftSuspendedMessage(event, requestId)
    }
    throw new DomainError(ErrorCode.ERR_INTERNAL)
  })
}
