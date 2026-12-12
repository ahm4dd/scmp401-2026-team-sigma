import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

/**
 * Cross-context port allowing `admin` (SR-4.4) and `auth` recovery workflows (SR-1.3, SR-1.4)
 * to immediately revoke every active DB and Redis session for a user.
 */
export const AUTH_SESSION_REVOCATION_PORT_TOKEN = Symbol('AUTH_SESSION_REVOCATION_PORT_TOKEN')

export interface SessionRevocationPort {
  /**
   * Self-contained revocation: revokes all active sessions for `userId` in a single
   * database transaction and evicts their JTIs from Redis strictly after commit (ADR 0007).
   */
  revokeAllUserSessions(userId: string): Promise<number>

  /**
   * Database-only revocation inside a caller's active transaction (zero Redis/network I/O).
   * Callers MUST pass the returned JTIs to `evictRevokedSessionsFromCache` after commit.
   */
  revokeSessionsInTx(tx: TransactionContext, userId: string): Promise<readonly string[]>

  /**
   * Post-commit Redis cache eviction for JTIs revoked by `revokeSessionsInTx`.
   */
  evictRevokedSessionsFromCache(userId: string, revokedJtis: readonly string[]): Promise<number>
}
