import {
  normalizeAuditAmount,
  normalizeAuditTimestamp,
} from '@/modules/outbox/domain/audit-canonical-payload.js'

import type {
  AuditHashInput,
  AuditOutcome,
} from '@/modules/outbox/domain/audit-canonical-payload.js'

/** Version of the `{ schemaVersion: 1, audit, data }` payload envelope (ADR 0005). */
export const OUTBOX_PAYLOAD_SCHEMA_VERSION = 1

/** Constant PostgreSQL advisory lock key serializing appends to `audit_schema.audit_logs` (ADR 0005). */
export const AUDIT_CHAIN_ADVISORY_LOCK_KEY = 401_005

export const OUTBOX_COLUMN_LIMITS = {
  aggregateTypeMaxLength: 48,
  eventTypeMaxLength: 64,
  actionMaxLength: 64,
  resourceTypeMaxLength: 48,
  reasonCodeMaxLength: 64,
  requestIdMaxLength: 64,
  roleMaxLength: 32,
} as const

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu
const VALID_ROLES: ReadonlySet<string> = new Set(['CUSTOMER', 'BANK_STAFF', 'ADMIN_AUDITOR'])
const VALID_OUTCOMES: ReadonlySet<string> = new Set(['SUCCESS', 'FAILURE'])

/** Non-retryable payload structure/format failure inside the outbox worker (ADR 0005). */
export class OutboxPoisonPayloadError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OutboxPoisonPayloadError'
  }
}

export interface ProducerOutboxValidationInput {
  readonly eventId: string
  readonly eventType: string
  readonly aggregateType: string
  readonly aggregateId: string
  readonly audit: {
    readonly actorId: string | null
    readonly role: string | null
    readonly accountId: string | null
    readonly action: string
    readonly resourceType: string | null
    readonly resourceId: string | null
    readonly amount: string | null
    readonly outcome: AuditOutcome
    readonly reasonCode: string | null
    readonly requestId: string
    readonly occurredAt: string
  }
}

export interface ParsedOutboxWorkerEnvelope {
  readonly schemaVersion: typeof OUTBOX_PAYLOAD_SCHEMA_VERSION
  readonly audit: AuditHashInput
  readonly data: Readonly<Record<string, unknown>>
}

function assertNonEmptyBoundedString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string') {
    throw new RangeError(`${field} must be a string.`)
  }
  const trimmed = value.trim()
  if (trimmed.length === 0 || value.length > maxLength) {
    throw new RangeError(`${field} must be 1..${maxLength} characters.`)
  }
  return value
}

function assertOptionalBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === null) {
    return null
  }
  return assertNonEmptyBoundedString(value, field, maxLength)
}

function assertUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_REGEX.test(value)) {
    throw new RangeError(`${field} must be a valid UUID.`)
  }
  return value
}

function assertOptionalUuid(value: unknown, field: string): string | null {
  if (value === null) {
    return null
  }
  return assertUuid(value, field)
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readNullableString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null
  }
  if (typeof value !== 'string') {
    throw new OutboxPoisonPayloadError(`Outbox audit.${field} must be a string or null.`)
  }
  return value
}

function readRequiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new OutboxPoisonPayloadError(`Outbox audit.${field} must be a non-empty string.`)
  }
  return value
}

/**
 * Producer-side pre-validation of column widths and formats before writing `audit_schema.outbox_events`
 * (ADR 0005). Prevents malformed application messages from becoming poison rows in the queue.
 */
export function assertProducerOutboxMessageValid(message: ProducerOutboxValidationInput): void {
  assertUuid(message.eventId, 'outbox.eventId')
  assertNonEmptyBoundedString(
    message.eventType,
    'outbox.eventType',
    OUTBOX_COLUMN_LIMITS.eventTypeMaxLength,
  )
  assertNonEmptyBoundedString(
    message.aggregateType,
    'outbox.aggregateType',
    OUTBOX_COLUMN_LIMITS.aggregateTypeMaxLength,
  )
  assertUuid(message.aggregateId, 'outbox.aggregateId')

  const { audit } = message
  assertOptionalUuid(audit.actorId, 'audit.actorId')
  assertOptionalUuid(audit.accountId, 'audit.accountId')
  assertOptionalUuid(audit.resourceId, 'audit.resourceId')

  if (audit.role !== null) {
    assertNonEmptyBoundedString(audit.role, 'audit.role', OUTBOX_COLUMN_LIMITS.roleMaxLength)
    if (!VALID_ROLES.has(audit.role)) {
      throw new RangeError(`audit.role must be one of CUSTOMER, BANK_STAFF, ADMIN_AUDITOR.`)
    }
  }

  assertNonEmptyBoundedString(audit.action, 'audit.action', OUTBOX_COLUMN_LIMITS.actionMaxLength)
  assertOptionalBoundedString(
    audit.resourceType,
    'audit.resourceType',
    OUTBOX_COLUMN_LIMITS.resourceTypeMaxLength,
  )
  assertOptionalBoundedString(
    audit.reasonCode,
    'audit.reasonCode',
    OUTBOX_COLUMN_LIMITS.reasonCodeMaxLength,
  )
  assertNonEmptyBoundedString(
    audit.requestId,
    'audit.requestId',
    OUTBOX_COLUMN_LIMITS.requestIdMaxLength,
  )

  if (!VALID_OUTCOMES.has(audit.outcome)) {
    throw new RangeError(`audit.outcome must be SUCCESS or FAILURE.`)
  }

  normalizeAuditAmount(audit.amount)
  normalizeAuditTimestamp(audit.occurredAt)
}

/**
 * Parses a persisted `audit_schema.outbox_events.payload` JSONB object into its typed worker envelope.
 * Structural/type defects raise `OutboxPoisonPayloadError` (immediate non-retryable FAILED transition).
 */
export function parseOutboxWorkerPayload(
  eventId: string,
  payload: unknown,
): ParsedOutboxWorkerEnvelope {
  if (!isPlainRecord(payload)) {
    throw new OutboxPoisonPayloadError('Outbox payload must be a JSON object.')
  }

  if (payload['schemaVersion'] !== OUTBOX_PAYLOAD_SCHEMA_VERSION) {
    throw new OutboxPoisonPayloadError(
      `Unsupported outbox payload schemaVersion: ${String(payload['schemaVersion'])}.`,
    )
  }

  const rawAudit = payload['audit']
  const rawData = payload['data']
  if (!isPlainRecord(rawAudit)) {
    throw new OutboxPoisonPayloadError('Outbox payload.audit must be a JSON object.')
  }
  if (!isPlainRecord(rawData)) {
    throw new OutboxPoisonPayloadError('Outbox payload.data must be a JSON object.')
  }

  const outcome = rawAudit['outcome']
  if (typeof outcome !== 'string' || !VALID_OUTCOMES.has(outcome)) {
    throw new OutboxPoisonPayloadError('Outbox audit.outcome must be SUCCESS or FAILURE.')
  }

  let normalizedOccurredAt: string
  let normalizedAmount: string | null
  try {
    const rawOccurredAt = rawAudit['occurredAt']
    if (typeof rawOccurredAt !== 'string' && !(rawOccurredAt instanceof Date)) {
      throw new RangeError('Outbox audit.occurredAt must be an ISO timestamp string.')
    }
    normalizedOccurredAt = normalizeAuditTimestamp(rawOccurredAt)
    normalizedAmount = normalizeAuditAmount(readNullableString(rawAudit['amount'], 'amount'))
  } catch (error) {
    if (error instanceof OutboxPoisonPayloadError) {
      throw error
    }
    throw new OutboxPoisonPayloadError(
      error instanceof Error ? error.message : 'Invalid outbox audit timestamp or amount.',
    )
  }

  return {
    schemaVersion: OUTBOX_PAYLOAD_SCHEMA_VERSION,
    audit: {
      eventId,
      actorId: readNullableString(rawAudit['actorId'], 'actorId'),
      role: readNullableString(rawAudit['role'], 'role'),
      accountId: readNullableString(rawAudit['accountId'], 'accountId'),
      action: readRequiredString(rawAudit['action'], 'action'),
      resourceType: readNullableString(rawAudit['resourceType'], 'resourceType'),
      resourceId: readNullableString(rawAudit['resourceId'], 'resourceId'),
      amount: normalizedAmount,
      outcome: outcome as AuditOutcome,
      reasonCode: readNullableString(rawAudit['reasonCode'], 'reasonCode'),
      requestId: readRequiredString(rawAudit['requestId'], 'requestId'),
      occurredAt: normalizedOccurredAt,
    },
    data: rawData,
  }
}
