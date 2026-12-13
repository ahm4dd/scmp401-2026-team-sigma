import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

/**
 * Port through which `auth` records operational login telemetry in `audit_schema.login_logs`
 * (ADR 0003 schema ownership: only `outbox/infrastructure` imports `@workspace/database/audit`).
 */
export const LOGIN_LOG_WRITER_PORT_TOKEN = Symbol('LOGIN_LOG_WRITER_PORT_TOKEN')

export interface LoginLogEntry {
  readonly userId: string | null
  readonly emailAttempted: string
  readonly outcome: 'SUCCESS' | 'FAILURE'
  readonly failureReason: string | null
  readonly ipAddress: string
  readonly userAgent: string | null
  readonly requestId: string
  readonly occurredAt: Date
}

export interface LoginLogWriterPort {
  /**
   * Inserts a login telemetry entry on the caller's open transaction `tx`.
   * Fails closed if `tx` is not an open transaction.
   */
  append(tx: TransactionContext, entry: LoginLogEntry): Promise<void>
}
