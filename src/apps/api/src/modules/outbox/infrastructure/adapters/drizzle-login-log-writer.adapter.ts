import { isIP } from 'node:net'

import { Injectable } from '@nestjs/common'
import { loginLogs } from '@workspace/database/audit'

import { drizzleExecutorOf, toPersistenceError } from '@/app/database/drizzle-transaction.js'

import type {
  LoginLogEntry,
  LoginLogWriterPort,
} from '@/modules/outbox/application/ports/login-log-writer.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

const MAX_EMAIL_LENGTH = 255
const MAX_FAILURE_REASON_LENGTH = 64
const MAX_USER_AGENT_LENGTH = 255
const MAX_REQUEST_ID_LENGTH = 64
const FALLBACK_IP_ADDRESS = '0.0.0.0'

function normalizeIpAddress(raw: string): string {
  const trimmed = raw.trim()
  const withoutMappedPrefix = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed
  return isIP(withoutMappedPrefix) === 0 ? FALLBACK_IP_ADDRESS : withoutMappedPrefix
}

function truncateOptional(value: string | null, maxLength: number): string | null {
  if (value === null) {
    return null
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return null
  }
  return trimmed.slice(0, maxLength)
}

/**
 * Drizzle `LoginLogWriterPort` (ADR 0003). Lives in `outbox/infrastructure` because only
 * `outbox` may import `@workspace/database/audit`.
 */
@Injectable()
export class DrizzleLoginLogWriter implements LoginLogWriterPort {
  async append(tx: TransactionContext, entry: LoginLogEntry): Promise<void> {
    const executor = drizzleExecutorOf(tx)
    try {
      await executor.insert(loginLogs).values({
        userId: entry.userId,
        emailAttempted: entry.emailAttempted.trim().toLowerCase().slice(0, MAX_EMAIL_LENGTH),
        outcome: entry.outcome,
        failureReason: truncateOptional(entry.failureReason, MAX_FAILURE_REASON_LENGTH),
        ipAddress: normalizeIpAddress(entry.ipAddress),
        userAgent: truncateOptional(entry.userAgent, MAX_USER_AGENT_LENGTH),
        requestId: entry.requestId.slice(0, MAX_REQUEST_ID_LENGTH),
        occurredAt: entry.occurredAt,
      })
    } catch (error) {
      throw toPersistenceError(error)
    }
  }
}
