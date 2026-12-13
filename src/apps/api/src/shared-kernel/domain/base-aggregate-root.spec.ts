import { describe, expect, it } from 'vitest'

import { BaseAggregateRoot } from '@/shared-kernel/domain/base-aggregate-root.js'

import type { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

class TestAggregate extends BaseAggregateRoot {
  record(event: DomainEvent): void {
    this.addDomainEvent(event)
  }
}

function fakeEvent(eventId: string, occurredAt: Date): DomainEvent {
  return { eventId, occurredAt, eventName: 'FakeEvent' }
}

describe('base aggregate root (shared-kernel)', () => {
  it('records, defensively copies, and clears pending domain events', () => {
    const aggregate = new TestAggregate()
    const first = fakeEvent('evt-1', new Date('2026-12-01T00:00:00.000Z'))
    const second = fakeEvent('evt-2', new Date('2026-12-01T00:01:00.000Z'))

    expect(aggregate.getDomainEvents()).toEqual([])

    aggregate.record(first)
    aggregate.record(second)

    const snapshot = aggregate.getDomainEvents()
    expect(snapshot).toEqual([first, second])
    expect(snapshot).not.toBe(aggregate.getDomainEvents())

    aggregate.clearDomainEvents()
    expect(aggregate.getDomainEvents()).toEqual([])
  })
})
