export interface DomainEventMetadata {
  readonly eventId: string
  readonly occurredAt: Date
}

export abstract class DomainEvent {
  readonly occurredAt: Date
  readonly eventId: string

  constructor(metadata: DomainEventMetadata) {
    if (metadata.eventId.trim().length === 0) {
      throw new RangeError('DomainEvent eventId must be a non-empty identifier.')
    }
    this.eventId = metadata.eventId
    this.occurredAt = metadata.occurredAt
  }

  get eventName(): string {
    return this.constructor.name
  }
}
