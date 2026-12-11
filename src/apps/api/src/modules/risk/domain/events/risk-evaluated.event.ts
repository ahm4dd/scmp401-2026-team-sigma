import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

import type { RiskTierValue } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'

export interface RiskEvaluatedEventPayload {
  readonly eventId: string
  readonly occurredAt?: Date
  readonly riskProfileId: string
  readonly userId: string
  readonly trustScore: number
  readonly riskTier: RiskTierValue
  readonly probabilityOfDefault: string
  readonly evaluatedAt: Date
}

export class RiskEvaluatedEvent extends DomainEvent {
  readonly riskProfileId: string
  readonly userId: string
  readonly trustScore: number
  readonly riskTier: RiskTierValue
  readonly probabilityOfDefault: string
  readonly evaluatedAt: Date

  constructor(payload: RiskEvaluatedEventPayload) {
    super({
      eventId: payload.eventId,
      occurredAt: payload.occurredAt ?? payload.evaluatedAt,
    })
    this.riskProfileId = payload.riskProfileId
    this.userId = payload.userId
    this.trustScore = payload.trustScore
    this.riskTier = payload.riskTier
    this.probabilityOfDefault = payload.probabilityOfDefault
    this.evaluatedAt = payload.evaluatedAt
  }
}
