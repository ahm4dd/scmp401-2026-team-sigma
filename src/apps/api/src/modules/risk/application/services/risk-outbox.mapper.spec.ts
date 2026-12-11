import { describe, expect, it } from 'vitest'

import {
  RISK_OUTBOX_EVENT_TYPE,
  toAccountOpeningApprovedOutboxMessage,
  toAccountOpeningRejectedOutboxMessage,
  toRiskOutboxMessages,
} from '@/modules/risk/application/services/risk-outbox.mapper.js'
import { OverdraftSuspendedEvent } from '@/modules/risk/domain/events/overdraft-suspended.event.js'
import { RiskEvaluatedEvent } from '@/modules/risk/domain/events/risk-evaluated.event.js'
import { RiskTier } from '@/modules/risk/domain/value-objects/risk-tier.vo.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

const PROFILE_ID = 'a1111111-1111-4111-8111-111111111111'
const USER_ID = '11111111-1111-4111-8111-111111111111'
const ACCOUNT_ID = '550e8400-e29b-41d4-a716-446655440000'
const EVENT_ID = 'e1111111-1111-4111-8111-111111111111'
const REQUEST_ID = 'job_risk_2026-11_0001'
const EVALUATED_AT = new Date('2026-11-30T23:59:59.000Z')

class UnmappedRiskEvent extends DomainEvent {}

describe('risk domain event to outbox mapping (ADR 0005, DR-4, SR-2.1, SR-2.4)', () => {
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
      evaluatedAt: EVALUATED_AT,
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

  it('maps RiskEvaluatedEvent to a risk.profile_evaluated audit envelope and data', () => {
    const event = new RiskEvaluatedEvent({
      eventId: EVENT_ID,
      riskProfileId: PROFILE_ID,
      userId: USER_ID,
      trustScore: 88,
      riskTier: RiskTier.LOW,
      probabilityOfDefault: '0.0200',
      evaluatedAt: EVALUATED_AT,
    })

    const [message] = toRiskOutboxMessages([event], {
      requestId: REQUEST_ID,
      actorId: USER_ID,
      role: Role.CUSTOMER,
    })

    expect(message).toEqual({
      eventId: EVENT_ID,
      eventType: RISK_OUTBOX_EVENT_TYPE.PROFILE_EVALUATED,
      aggregateType: 'risk_profile',
      aggregateId: PROFILE_ID,
      audit: {
        actorId: USER_ID,
        role: Role.CUSTOMER,
        accountId: null,
        action: RISK_OUTBOX_EVENT_TYPE.PROFILE_EVALUATED,
        resourceType: 'risk_profile',
        resourceId: PROFILE_ID,
        amount: null,
        outcome: 'SUCCESS',
        reasonCode: null,
        requestId: REQUEST_ID,
        occurredAt: EVALUATED_AT.toISOString(),
      },
      data: {
        userId: USER_ID,
        riskProfileId: PROFILE_ID,
        trustScore: 88,
        riskTier: RiskTier.LOW,
        probabilityOfDefault: '0.0200',
        evaluatedAt: EVALUATED_AT.toISOString(),
      },
    })
  })

  it('builds risk.account_opening_approved outbox envelope with SUCCESS outcome', () => {
    const message = toAccountOpeningApprovedOutboxMessage({
      eventId: EVENT_ID,
      userId: USER_ID,
      riskProfileId: PROFILE_ID,
      accountId: ACCOUNT_ID,
      accountType: 'SAVINGS',
      openingDeposit: Money.fromDb('250.0000'),
      decision: {
        eligible: true,
        trustScore: 65,
        riskTier: RiskTier.MEDIUM,
        overdraftLimit: Money.zero(),
        overdraftSuspended: false,
      },
      actorId: USER_ID,
      role: Role.CUSTOMER,
      requestId: REQUEST_ID,
      occurredAt: EVALUATED_AT,
    })

    expect(message).toEqual({
      eventId: EVENT_ID,
      eventType: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_APPROVED,
      aggregateType: 'risk_profile',
      aggregateId: PROFILE_ID,
      audit: {
        actorId: USER_ID,
        role: Role.CUSTOMER,
        accountId: ACCOUNT_ID,
        action: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_APPROVED,
        resourceType: 'risk_profile',
        resourceId: PROFILE_ID,
        amount: '250.0000',
        outcome: 'SUCCESS',
        reasonCode: null,
        requestId: REQUEST_ID,
        occurredAt: EVALUATED_AT.toISOString(),
      },
      data: {
        userId: USER_ID,
        riskProfileId: PROFILE_ID,
        accountId: ACCOUNT_ID,
        accountType: 'SAVINGS',
        trustScore: 65,
        riskTier: RiskTier.MEDIUM,
        overdraftLimit: '0.0000',
        overdraftSuspended: false,
        openingDeposit: '250.0000',
        evaluatedAt: EVALUATED_AT.toISOString(),
      },
    })
  })

  it('builds risk.kyc_manual_review_required and risk.account_opening_rejected envelopes with FAILURE outcome', () => {
    const missingProfileKyc = toAccountOpeningRejectedOutboxMessage({
      eventId: EVENT_ID,
      userId: USER_ID,
      riskProfileId: null,
      accountId: null,
      accountType: 'CURRENT',
      kycVerified: false,
      trustScore: null,
      riskTier: null,
      reasonCode: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED,
      actorId: USER_ID,
      role: Role.CUSTOMER,
      requestId: REQUEST_ID,
      occurredAt: EVALUATED_AT,
    })

    expect(missingProfileKyc).toMatchObject({
      eventType: RISK_OUTBOX_EVENT_TYPE.KYC_MANUAL_REVIEW_REQUIRED,
      aggregateType: 'user',
      aggregateId: USER_ID,
      audit: {
        action: RISK_OUTBOX_EVENT_TYPE.KYC_MANUAL_REVIEW_REQUIRED,
        resourceType: 'user',
        resourceId: USER_ID,
        outcome: 'FAILURE',
        reasonCode: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED,
        requestId: REQUEST_ID,
      },
      data: {
        userId: USER_ID,
        riskProfileId: null,
        manualReviewRequired: true,
        reasonCode: ErrorCode.ERR_KYC_MANUAL_REVIEW_REQUIRED,
      },
    })

    const riskThreshold = toAccountOpeningRejectedOutboxMessage({
      eventId: EVENT_ID,
      userId: USER_ID,
      riskProfileId: PROFILE_ID,
      accountId: ACCOUNT_ID,
      accountType: 'CURRENT',
      kycVerified: true,
      trustScore: 42,
      riskTier: RiskTier.HIGH,
      reasonCode: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED,
      actorId: USER_ID,
      role: Role.BANK_STAFF,
      requestId: REQUEST_ID,
      occurredAt: EVALUATED_AT,
    })

    expect(riskThreshold).toMatchObject({
      eventType: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_REJECTED,
      aggregateType: 'risk_profile',
      aggregateId: PROFILE_ID,
      audit: {
        action: RISK_OUTBOX_EVENT_TYPE.ACCOUNT_OPENING_REJECTED,
        resourceType: 'risk_profile',
        resourceId: PROFILE_ID,
        outcome: 'FAILURE',
        reasonCode: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED,
        requestId: REQUEST_ID,
      },
      data: {
        userId: USER_ID,
        riskProfileId: PROFILE_ID,
        trustScore: 42,
        riskTier: RiskTier.HIGH,
        manualReviewRequired: false,
        reasonCode: ErrorCode.ERR_RISK_THRESHOLD_EXCEEDED,
      },
    })
  })

  it('returns no messages for no events', () => {
    expect(toRiskOutboxMessages([], REQUEST_ID)).toEqual([])
  })

  it('fails closed with ERR_INTERNAL on an event it cannot publish, so nothing is dropped', () => {
    const unmapped = new UnmappedRiskEvent({ eventId: EVENT_ID, occurredAt: EVALUATED_AT })

    expect(() => toRiskOutboxMessages([unmapped], REQUEST_ID)).toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INTERNAL }),
    )
  })
})
