/**
 * Pure domain clock contract (F21). Keeps domain aggregates and events deterministic
 * without calling ambient `new Date()`.
 */
export interface Clock {
  now(): Date
}
