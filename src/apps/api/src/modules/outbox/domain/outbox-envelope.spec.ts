import { describe, expect, it } from 'vitest'

import {
  OUTBOX_PAYLOAD_SCHEMA_VERSION,
  OutboxPoisonPayloadError,
  assertProducerOutboxMessageValid,
  parseOutboxWorkerPayload,
} from '@/modules/outbox/domain/outbox-envelope.js'

const VALID_UUID_1 = '11111111-1111-4111-8111-111111111111'
const VALID_UUID_2 = '22222222-2222-4222-8222-222222222222'

const VALID_AUDIT = {
  actorId: VALID_UUID_1,
  role: 'CUSTOMER' as const,
  accountId: VALID_UUID_2,
  action: 'payment.completed',
  resourceType: 'payment',
  resourceId: VALID_UUID_2,
  amount: '150.0000',
  outcome: 'SUCCESS' as const,
  reasonCode: null,
  requestId: 'req_valid_001',
  occurredAt: '2026-12-12T10:00:00.000Z',
}

describe('outbox envelope domain validation (ADR 0005)', () => {
  it('accepts a valid producer message within schema bounds', () => {
    expect(() =>
      assertProducerOutboxMessageValid({
        eventId: VALID_UUID_1,
        eventType: 'payment.completed',
        aggregateType: 'payment_hold',
        aggregateId: VALID_UUID_2,
        audit: VALID_AUDIT,
      }),
    ).not.toThrow()
  })

  it('rejects oversized producer fields before hitting database constraints', () => {
    expect(() =>
      assertProducerOutboxMessageValid({
        eventId: VALID_UUID_1,
        eventType: 'e'.repeat(65),
        aggregateType: 'payment_hold',
        aggregateId: VALID_UUID_2,
        audit: VALID_AUDIT,
      }),
    ).toThrow(RangeError)

    expect(() =>
      assertProducerOutboxMessageValid({
        eventId: VALID_UUID_1,
        eventType: 'payment.completed',
        aggregateType: 'a'.repeat(49),
        aggregateId: VALID_UUID_2,
        audit: VALID_AUDIT,
      }),
    ).toThrow(RangeError)

    expect(() =>
      assertProducerOutboxMessageValid({
        eventId: VALID_UUID_1,
        eventType: 'payment.completed',
        aggregateType: 'payment_hold',
        aggregateId: VALID_UUID_2,
        audit: { ...VALID_AUDIT, requestId: 'r'.repeat(65) },
      }),
    ).toThrow(RangeError)

    expect(() =>
      assertProducerOutboxMessageValid({
        eventId: VALID_UUID_1,
        eventType: 'payment.completed',
        aggregateType: 'payment_hold',
        aggregateId: VALID_UUID_2,
        audit: { ...VALID_AUDIT, role: 'SUPERADMIN' },
      }),
    ).toThrow(RangeError)
  })

  it('parses a well-formed schemaVersion=1 envelope for the worker', () => {
    const parsed = parseOutboxWorkerPayload(VALID_UUID_1, {
      schemaVersion: OUTBOX_PAYLOAD_SCHEMA_VERSION,
      audit: VALID_AUDIT,
      data: { userId: VALID_UUID_1 },
    })

    expect(parsed.schemaVersion).toBe(1)
    expect(parsed.audit.eventId).toBe(VALID_UUID_1)
    expect(parsed.audit.amount).toBe('150.0000')
    expect(parsed.data['userId']).toBe(VALID_UUID_1)
  })

  it('throws OutboxPoisonPayloadError on malformed worker envelopes', () => {
    expect(() => parseOutboxWorkerPayload(VALID_UUID_1, null)).toThrow(OutboxPoisonPayloadError)
    expect(() =>
      parseOutboxWorkerPayload(VALID_UUID_1, { schemaVersion: 2, audit: VALID_AUDIT, data: {} }),
    ).toThrow(OutboxPoisonPayloadError)
    expect(() =>
      parseOutboxWorkerPayload(VALID_UUID_1, { schemaVersion: 1, audit: null, data: {} }),
    ).toThrow(OutboxPoisonPayloadError)
    expect(() =>
      parseOutboxWorkerPayload(VALID_UUID_1, { schemaVersion: 1, audit: VALID_AUDIT, data: [] }),
    ).toThrow(OutboxPoisonPayloadError)
    expect(() =>
      parseOutboxWorkerPayload(VALID_UUID_1, {
        schemaVersion: 1,
        audit: { ...VALID_AUDIT, outcome: 'UNKNOWN' },
        data: {},
      }),
    ).toThrow(OutboxPoisonPayloadError)
    expect(() =>
      parseOutboxWorkerPayload(VALID_UUID_1, {
        schemaVersion: 1,
        audit: { ...VALID_AUDIT, occurredAt: 12_345 },
        data: {},
      }),
    ).toThrow(OutboxPoisonPayloadError)
    expect(() =>
      parseOutboxWorkerPayload(VALID_UUID_1, {
        schemaVersion: 1,
        audit: { ...VALID_AUDIT, amount: 150 },
        data: {},
      }),
    ).toThrow(OutboxPoisonPayloadError)
    expect(() =>
      parseOutboxWorkerPayload(VALID_UUID_1, {
        schemaVersion: 1,
        audit: { ...VALID_AUDIT, amount: '12.34' },
        data: {},
      }),
    ).toThrow(OutboxPoisonPayloadError)
    expect(() =>
      parseOutboxWorkerPayload(VALID_UUID_1, {
        schemaVersion: 1,
        audit: { ...VALID_AUDIT, action: '' },
        data: {},
      }),
    ).toThrow(OutboxPoisonPayloadError)
  })

  it('validates nullable fields, Date occurredAt, and producer column limits', () => {
    const parsedWithDate = parseOutboxWorkerPayload(VALID_UUID_1, {
      schemaVersion: 1,
      audit: {
        actorId: null,
        role: null,
        accountId: null,
        action: 'risk.overdraft_suspended',
        resourceType: null,
        resourceId: null,
        amount: null,
        outcome: 'FAILURE',
        reasonCode: 'NEGATIVE_NRP',
        requestId: 'req_date_01',
        occurredAt: new Date('2026-12-12T10:00:00.000Z'),
      },
      data: { userId: VALID_UUID_1 },
    })
    expect(parsedWithDate.audit.occurredAt).toBe('2026-12-12T10:00:00.000Z')
    expect(parsedWithDate.audit.amount).toBeNull()

    expect(() =>
      assertProducerOutboxMessageValid({
        eventId: 'bad-uuid',
        eventType: 'payment.completed',
        aggregateType: 'payment_hold',
        aggregateId: VALID_UUID_2,
        audit: VALID_AUDIT,
      }),
    ).toThrow(RangeError)

    expect(() =>
      assertProducerOutboxMessageValid({
        eventId: VALID_UUID_1,
        eventType: 'payment.completed',
        aggregateType: 'payment_hold',
        aggregateId: VALID_UUID_2,
        audit: {
          ...VALID_AUDIT,
          actorId: null,
          role: null,
          accountId: null,
          resourceType: null,
          resourceId: null,
          reasonCode: null,
          outcome: 'INVALID' as unknown as 'SUCCESS',
        },
      }),
    ).toThrow(RangeError)

    expect(() =>
      assertProducerOutboxMessageValid({
        eventId: VALID_UUID_1,
        eventType: 42 as unknown as string,
        aggregateType: 'payment_hold',
        aggregateId: VALID_UUID_2,
        audit: VALID_AUDIT,
      }),
    ).toThrow(RangeError)
  })
})
