/**
 * Pure canonical serialization and chain-verification logic for `audit_schema.audit_logs`
 * (DR-4, ADR 0005).
 *
 * Lives in `outbox/domain/` with zero external or Node built-in imports so domain purity
 * (`domain-no-external-libs`) holds; `outbox/infrastructure/audit-hash-chain.ts` binds the
 * SHA-256 primitive via `node:crypto`.
 */

/** Genesis `prev_hash` for the first entry in the audit hash chain (ADR 0005). */
export const AUDIT_CHAIN_GENESIS_PREV_HASH = '0'.repeat(64)

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/u
const FOUR_DP_AMOUNT_REGEX = /^-?(0|[1-9]\d*)\.\d{4}$/u

export type AuditOutcome = 'SUCCESS' | 'FAILURE'

/**
 * The exact 12 business fields hashed into `audit_schema.audit_logs.entry_hash` (ADR 0005).
 * Database surrogate identifiers (`audit_id`, `chain_seq`) are excluded; `eventId` uniquely
 * binds the record to its originating event.
 */
export interface AuditHashInput {
  readonly accountId: string | null
  readonly action: string
  readonly actorId: string | null
  readonly amount: string | null
  readonly eventId: string
  readonly occurredAt: Date | string
  readonly outcome: AuditOutcome
  readonly reasonCode: string | null
  readonly requestId: string
  readonly resourceId: string | null
  readonly resourceType: string | null
  readonly role: string | null
}

/** One persisted audit chain row to verify. */
export interface AuditChainEntry extends AuditHashInput {
  readonly auditId?: string
  readonly chainSeq?: bigint | number | string
  readonly prevHash: string
  readonly entryHash: string
}

export type AuditChainFailureReason =
  | 'INVALID_PREV_HASH_FORMAT'
  | 'INVALID_ENTRY_HASH_FORMAT'
  | 'PREV_HASH_MISMATCH'
  | 'ENTRY_HASH_MISMATCH'
  | 'INVALID_PAYLOAD'

export type AuditChainVerificationResult =
  | { readonly valid: true; readonly verifiedCount: number }
  | {
      readonly valid: false
      readonly brokenAtIndex: number
      readonly auditId?: string
      readonly eventId: string
      readonly reason: AuditChainFailureReason
      readonly detail: string
    }

export type Sha256HexFn = (input: string) => string

/**
 * Normalizes a timestamp to an ISO 8601 UTC millisecond string (`YYYY-MM-DDTHH:mm:ss.sssZ`).
 */
export function normalizeAuditTimestamp(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`Invalid audit occurredAt timestamp: ${String(value)}`)
  }
  return date.toISOString()
}

/**
 * Validates that a non-null monetary amount is a 4-decimal-place string (ADR 0006, ADR 0005).
 */
export function normalizeAuditAmount(value: string | null): string | null {
  if (value === null) {
    return null
  }
  if (!FOUR_DP_AMOUNT_REGEX.test(value)) {
    throw new RangeError(`Audit amount must be a 4-decimal-place string or null, got: ${value}`)
  }
  return value
}

/**
 * Serializes an audit entry into its pinned RFC 8785 (JCS) canonical JSON string (ADR 0005).
 *
 * The 12 fields are emitted in strict UTF-16 lexicographical key order with explicit `null`
 * for every nullable field and no insignificant whitespace. Because every value is a JSON
 * string or `null`, `JSON.stringify` on each key and scalar value is byte-for-byte identical
 * to RFC 8785 JCS.
 */
export function canonicalizeAuditEntry(entry: AuditHashInput): string {
  const occurredAt = normalizeAuditTimestamp(entry.occurredAt)
  const amount = normalizeAuditAmount(entry.amount)

  const fields: readonly (readonly [string, string | null])[] = [
    ['accountId', entry.accountId],
    ['action', entry.action],
    ['actorId', entry.actorId],
    ['amount', amount],
    ['eventId', entry.eventId],
    ['occurredAt', occurredAt],
    ['outcome', entry.outcome],
    ['reasonCode', entry.reasonCode],
    ['requestId', entry.requestId],
    ['resourceId', entry.resourceId],
    ['resourceType', entry.resourceType],
    ['role', entry.role],
  ]

  const parts = fields.map(([key, val]) => `${JSON.stringify(key)}:${JSON.stringify(val)}`)
  return `{${parts.join(',')}}`
}

/**
 * Builds the exact UTF-8 preimage hashed by SHA-256: `prev_hash || canonicalJson` (ADR 0005).
 */
export function buildAuditHashPreimage(prevHash: string, entry: AuditHashInput): string {
  if (!SHA256_HEX_REGEX.test(prevHash)) {
    throw new RangeError('prevHash must be a 64-character lowercase hexadecimal SHA-256 digest.')
  }
  return `${prevHash}${canonicalizeAuditEntry(entry)}`
}

/**
 * Verifies an ordered sequence of `audit_logs` rows (ordered by `chain_seq ASC`) using the
 * injected SHA-256 function. Follows `prev_hash` links without assuming gap-free `chain_seq`
 * values (ADR 0005 poison-message amendment).
 */
export function verifyAuditChainWith(
  entries: readonly AuditChainEntry[],
  sha256Hex: Sha256HexFn,
  expectedInitialPrevHash: string = AUDIT_CHAIN_GENESIS_PREV_HASH,
): AuditChainVerificationResult {
  let expectedPrevHash = expectedInitialPrevHash

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (entry === undefined) {
      continue
    }

    const baseFailure = {
      valid: false as const,
      brokenAtIndex: index,
      ...(entry.auditId === undefined ? {} : { auditId: entry.auditId }),
      eventId: entry.eventId,
    }

    if (!SHA256_HEX_REGEX.test(entry.prevHash)) {
      return {
        ...baseFailure,
        reason: 'INVALID_PREV_HASH_FORMAT',
        detail: `Entry ${index} has malformed prevHash.`,
      }
    }

    if (!SHA256_HEX_REGEX.test(entry.entryHash)) {
      return {
        ...baseFailure,
        reason: 'INVALID_ENTRY_HASH_FORMAT',
        detail: `Entry ${index} has malformed entryHash.`,
      }
    }

    if (entry.prevHash !== expectedPrevHash) {
      return {
        ...baseFailure,
        reason: 'PREV_HASH_MISMATCH',
        detail: `Entry ${index} prevHash does not match previous entryHash.`,
      }
    }

    let preimage: string
    try {
      preimage = buildAuditHashPreimage(entry.prevHash, entry)
    } catch (error) {
      return {
        ...baseFailure,
        reason: 'INVALID_PAYLOAD',
        detail: error instanceof Error ? error.message : 'Invalid canonical audit entry.',
      }
    }

    const computedHash = sha256Hex(preimage)
    if (entry.entryHash !== computedHash) {
      return {
        ...baseFailure,
        reason: 'ENTRY_HASH_MISMATCH',
        detail: `Entry ${index} entryHash does not match computed SHA-256 digest.`,
      }
    }

    expectedPrevHash = entry.entryHash
  }

  return { valid: true, verifiedCount: entries.length }
}
