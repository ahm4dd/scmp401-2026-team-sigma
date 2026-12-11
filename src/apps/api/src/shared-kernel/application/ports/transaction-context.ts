declare const TRANSACTION_CONTEXT_BRAND: unique symbol

/**
 * Opaque handle to one open database transaction (ADR 0003, ADR 0005, ADR 0007).
 *
 * Application services never see the database client: a context-owned unit-of-work port opens
 * the transaction and passes this handle to every port call that must commit atomically with it
 * (the context's own repositories and the outbox `OutboxWriterPort`). Only infrastructure can
 * create or unwrap a handle (`src/app/database/drizzle-transaction.ts`), and a handle is rejected
 * once its transaction has committed or rolled back, so a write can never silently fall outside
 * the caller's transaction.
 *
 * Shared-kernel admission (Rule 01): a cross-context port type with more than one consumer
 * (every producer context's unit of work, plus the outbox writer).
 */
export interface TransactionContext {
  readonly [TRANSACTION_CONTEXT_BRAND]: 'TransactionContext'
}
