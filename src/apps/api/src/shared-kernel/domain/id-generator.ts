/**
 * Pure domain identifier generator contract (F21). Keeps domain aggregates and events
 * deterministic without calling ambient `crypto.randomUUID()`.
 */
export interface IdGenerator {
  nextId(): string
}
