export abstract class DomainEvent {
  readonly occurredAt: Date
  readonly eventId: string

  constructor() {
    this.occurredAt = new Date()
    this.eventId = globalThis.crypto.randomUUID()
  }

  get eventName(): string {
    return this.constructor.name
  }
}
