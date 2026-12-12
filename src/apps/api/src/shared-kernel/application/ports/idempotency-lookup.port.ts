export const IDEMPOTENCY_LOOKUP_PORT_TOKEN = Symbol('IDEMPOTENCY_LOOKUP_PORT_TOKEN')

export interface IdempotencyScope {
  readonly userId: string
  readonly method: string
  readonly path: string
  readonly idempotencyKey: string
}

export interface IdempotencyStoredResponse {
  readonly requestHash: string
  readonly responseStatus: number
  readonly responseBody: Record<string, unknown>
  readonly expiresAt: Date
}

export type IdempotencyLookupResult =
  | { readonly found: false }
  | ({ readonly found: true } & IdempotencyStoredResponse)

/**
 * Read-only port exported by `AccountsModule` so HTTP-layer idempotency enforcement
 * in `src/app/` can look up committed idempotency records without importing `modules/accounts/`
 * or `@workspace/database/ledger` (ADR 0003, ADR 0004, Rule 01).
 */
export interface IdempotencyLookupPort {
  findActiveRecordOutsideTx(scope: IdempotencyScope, now: Date): Promise<IdempotencyLookupResult>
}
