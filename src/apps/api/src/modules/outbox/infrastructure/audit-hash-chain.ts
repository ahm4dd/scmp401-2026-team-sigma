import { createHash } from 'node:crypto'

import {
  AUDIT_CHAIN_GENESIS_PREV_HASH,
  buildAuditHashPreimage,
  canonicalizeAuditEntry,
  verifyAuditChainWith,
} from '@/modules/outbox/domain/audit-canonical-payload.js'

import type {
  AuditChainEntry,
  AuditChainVerificationResult,
  AuditHashInput,
} from '@/modules/outbox/domain/audit-canonical-payload.js'

export {
  AUDIT_CHAIN_GENESIS_PREV_HASH,
  buildAuditHashPreimage,
  canonicalizeAuditEntry,
  verifyAuditChainWith,
}
export type { AuditChainEntry, AuditChainVerificationResult, AuditHashInput }

/** Computes a lowercase 64-char hex SHA-256 digest over a UTF-8 string. */
export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex')
}

/**
 * Computes `entry_hash = SHA-256(prev_hash || canonicalJson)` for an audit log row (ADR 0005).
 */
export function computeAuditEntryHash(prevHash: string, entry: AuditHashInput): string {
  return sha256Hex(buildAuditHashPreimage(prevHash, entry))
}

/**
 * Independently verifies an ordered sequence of `audit_schema.audit_logs` rows (DR-4, ADR 0005).
 */
export function verifyAuditChain(
  entries: readonly AuditChainEntry[],
  expectedInitialPrevHash: string = AUDIT_CHAIN_GENESIS_PREV_HASH,
): AuditChainVerificationResult {
  return verifyAuditChainWith(entries, sha256Hex, expectedInitialPrevHash)
}
