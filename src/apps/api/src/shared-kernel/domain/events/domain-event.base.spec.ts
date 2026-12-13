import { describe, expect, it } from 'vitest'

import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

class SampleDomainEvent extends DomainEvent {}

describe('domain event base class (shared-kernel, F21)', () => {
  it('stores deterministic eventId, occurredAt, and exposes the subclass eventName', () => {
    const occurredAt = new Date('2026-12-11T12:00:00.000Z')
    const event = new SampleDomainEvent({
      eventId: 'e1111111-1111-4111-8111-111111111111',
      occurredAt,
    })

    expect(event.eventId).toBe('e1111111-1111-4111-8111-111111111111')
    expect(event.occurredAt).toBe(occurredAt)
    expect(event.eventName).toBe('SampleDomainEvent')
  })

  it('rejects empty or whitespace-only eventId values', () => {
    const occurredAt = new Date('2026-12-11T12:00:00.000Z')
    expect(() => new SampleDomainEvent({ eventId: '', occurredAt })).toThrowError(RangeError)
    expect(() => new SampleDomainEvent({ eventId: '   ', occurredAt })).toThrowError(RangeError)
  })
})
