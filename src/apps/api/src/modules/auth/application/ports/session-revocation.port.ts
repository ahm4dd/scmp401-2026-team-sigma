import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

/**
 * Cross-context port allowing `admin` (SR-4.4) and `auth` recovery workflows (SR-1.3, SR-1.4)
 * to immediately revoke every active DB and Redis session for a user.
 */
export const AUTH_SESSION_REVOCATION_PORT_TOKEN = Symbol('AUTH_SESSION_REVOCATION_PORT_TOKEN')

export interface SessionRevocationPort {
  /**
   * Revokes all active sessions for `userId` in `auth_schema.sessions` (using `tx` if supplied,
   * or opening a transaction otherwise) and immediately removes active JTIs from Redis.
   * Returns the count of revoked session JTIs.
   */
  revokeAllUserSessions(userId: string, tx?: TransactionContext): Promise<number>
}
