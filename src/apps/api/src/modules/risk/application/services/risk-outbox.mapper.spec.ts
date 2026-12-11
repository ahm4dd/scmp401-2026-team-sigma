import { describe, expect, it } from 'vitest'

import {
  RISK_OUTBOX_EVENT_TYPE,
  toRiskOutboxMessages,
} from '@/modules/risk/application/services/risk-outbox.mapper.js'
import { OverdraftSuspendedEvent } from '@/modules/risk/domain/events/overdraft-suspended.event.js'
import { RiskEvaluatedEvent } from '@/modules/risk/domain/events/risk-evaluated.event.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

const PROFILE_ID = 'a1111111-1111-4111-8111-111111111111'
const USER_ID = '11111111-1111-4111-8111-111111111111'
const EVENT_ID = 'e1111111-1111-4111-8111-111111111111'
const REQUEST_ID = 'job_risk_2026-11_0001'

describe('risk domain event to outbox mapping (ADR 0005, DR-4, SR-2.4)', () => {
  it('maps OverdraftSuspendedEvent to a risk.overdraft_suspended audit envelope and data', () => {
    const event = new OverdraftSuspendedEvent({
      eventId: EVENT_ID,
      riskProfileId: PROFILE_ID,
      userId: USER_ID,
      billingCycle: '2026-11',
      consecutiveNegativeCycles: 2,
      exposureAtDefault: Money.fromDb('200.0000'),
      expectedLoss: Money.fromDb('15.0000'),
      grossProfit: Money.fromDb('10.0000'),
      netRiskAdjustedProfit: Money.fromDb('-5.0000'),
      evaluatedAt: new Date('2026-11-30T23:59:59.000Z'),
    })

    const [message, ...rest] = toRiskOutboxMessages([event], REQUEST_ID)

    expect(rest).toHaveLength(0)
    expect(message).toEqual({
      eventId: event.eventId,
      eventType: 'risk.overdraft_suspended',
      aggregateType: 'risk_profile',
      aggregateId: PROFILE_ID,
      audit: {
        actorId: null,
        role: null,
        accountId: null,
        action: RISK_OUTBOX_EVENT_TYPE.OVERDRAFT_SUSPENDED,
        resourceType: 'risk_profile',
        resourceId: PROFILE_ID,
        amount: null,
        outcome: 'SUCCESS',
        reasonCode: 'NEGATIVE_NRP_CONSECUTIVE_CYCLES',
        requestId: REQUEST_ID,
        occurredAt: event.occurredAt.toISOString(),
      },
      data: {
        userId: USER_ID,
        riskProfileId: PROFILE_ID,
        billingCycle: '2026-11',
        consecutiveNegativeCycles: 2,
        overdraftLimit: '0.0000',
        exposureAtDefault: '200.0000',
        expectedLoss: '15.0000',
        grossProfit: '10.0000',
        netRiskAdjustedProfit: '-5.0000',
        evaluatedAt: '2026-11-30T23:59:59.000Z',
      },
    })
  })

  it('returns no messages for no events', () => {
    expect(toRiskOutboxMessages([], REQUEST_ID)).toEqual([])
  })

  it('fails closed with ERR_INTERNAL on an event it cannot publish, so nothing is dropped', () => {
    const unmapped = new RiskEvaluatedEvent({
      eventId: EVENT_ID,
      riskProfileId: PROFILE_ID,
      userId: USER_ID,
      trustScore: 88,
      riskTier: RiskTier.LOW,
      probabilityOfDefault: '0.0200',
      evaluatedAt: new Date('2026-11-30T23:59:59.000Z'),
    })

    expect(() => toRiskOutboxMessages([unmapped], REQUEST_ID)).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })
})
