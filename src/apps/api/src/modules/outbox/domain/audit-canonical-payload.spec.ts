import { describe, expect, it } from 'vitest'

import {
  AUDIT_CHAIN_GENESIS_PREV_HASH,
  buildAuditHashPreimage,
  canonicalizeAuditEntry,
  normalizeAuditAmount,
  normalizeAuditTimestamp,
  verifyAuditChainWith,
} from './audit-canonical-payload.js'

import type { AuditChainEntry, AuditHashInput } from './audit-canonical-payload.js'

const GENESIS_INPUT: AuditHashInput = {
  accountId: null,
  action: 'system.seeded',
  actorId: '33333333-3333-4333-8333-333333333333',
  amount: null,
  eventId: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
  occurredAt: '2026-12-01T00:00:00.000Z',
  outcome: 'SUCCESS',
  reasonCode: 'DEMO_BASELINE_INIT',
  requestId: 'req_seed_genesis_0001',
  resourceId: null,
  resourceType: 'system',
  role: 'ADMIN_AUDITOR',
}

/** Deterministic fake 64-hex hash for pure domain tests (no node:crypto import). */
function fakeHash(input: string): string {
  let acc = 0n
  for (let i = 0; i < input.length; i++) {
    acc = (acc * 131n + BigInt(input.codePointAt(i) ?? 0)) % (1n << 256n)
  }
  return acc.toString(16).padStart(64, '0')
}

describe('audit-canonical-payload (DR-4, ADR 0005)', () => {
  it('canonicalizes the exact 12 fields in alphabetical order with explicit nulls', () => {
    const canonical = canonicalizeAuditEntry(GENESIS_INPUT)

    expect(canonical).toBe(
      '{"accountId":null,"action":"system.seeded","actorId":"33333333-3333-4333-8333-333333333333","amount":null,"eventId":"cccccccc-cccc-4ccc-8ccc-ccccccccccc1","occurredAt":"2026-12-01T00:00:00.000Z","outcome":"SUCCESS","reasonCode":"DEMO_BASELINE_INIT","requestId":"req_seed_genesis_0001","resourceId":null,"resourceType":"system","role":"ADMIN_AUDITOR"}',
    )
  })

  it('normalizes Date instances and timezone-offset ISO strings to UTC milliseconds', () => {
    expect(normalizeAuditTimestamp(new Date('2026-12-01T00:00:00Z'))).toBe(
      '2026-12-01T00:00:00.000Z',
    )
    expect(normalizeAuditTimestamp('2026-12-01T02:00:00+02:00')).toBe('2026-12-01T00:00:00.000Z')
    expect(() => normalizeAuditTimestamp('not-a-timestamp')).toThrow(RangeError)
  })

  it('validates 4-decimal-place monetary strings and rejects malformed amounts', () => {
    expect(normalizeAuditAmount(null)).toBeNull()
    expect(normalizeAuditAmount('0.0000')).toBe('0.0000')
    expect(normalizeAuditAmount('1250.5000')).toBe('1250.5000')
    expect(normalizeAuditAmount('-100.0000')).toBe('-100.0000')
    expect(() => normalizeAuditAmount('1250.50')).toThrow(RangeError)
    expect(() => normalizeAuditAmount('01.0000')).toThrow(RangeError)
    expect(() => normalizeAuditAmount('abc')).toThrow(RangeError)
  })

  it('builds prev_hash || canonicalJson and rejects non-hex prevHash', () => {
    const preimage = buildAuditHashPreimage(AUDIT_CHAIN_GENESIS_PREV_HASH, GENESIS_INPUT)
    expect(preimage.startsWith(`${AUDIT_CHAIN_GENESIS_PREV_HASH}{"accountId":null,`)).toBe(true)

    expect(() => buildAuditHashPreimage('not-hex', GENESIS_INPUT)).toThrow(RangeError)
    expect(() => buildAuditHashPreimage('A'.repeat(64), GENESIS_INPUT)).toThrow(RangeError)
  })

  it('verifies empty and multi-entry chains with non-contiguous chainSeq values', () => {
    expect(verifyAuditChainWith([], fakeHash)).toEqual({ valid: true, verifiedCount: 0 })

    const firstHash = fakeHash(buildAuditHashPreimage(AUDIT_CHAIN_GENESIS_PREV_HASH, GENESIS_INPUT))
    const secondInput: AuditHashInput = {
      ...GENESIS_INPUT,
      accountId: '550e8400-e29b-41d4-a716-446655440000',
      action: 'transfer.completed',
      amount: '250.0000',
      eventId: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2',
      occurredAt: new Date('2026-12-01T00:05:00.000Z'),
      reasonCode: null,
      requestId: 'req_transfer_0002',
      resourceId: '550e8400-e29b-41d4-a716-446655440000',
      resourceType: 'account',
      role: 'CUSTOMER',
    }
    const secondHash = fakeHash(buildAuditHashPreimage(firstHash, secondInput))

    // chainSeq jumps from 1 to 3 (rolled-back append consumed seq 2 per ADR 0005).
    const chain: AuditChainEntry[] = [
      {
        ...GENESIS_INPUT,
        auditId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
        chainSeq: 1n,
        prevHash: AUDIT_CHAIN_GENESIS_PREV_HASH,
        entryHash: firstHash,
      },
      {
        ...secondInput,
        auditId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2',
        chainSeq: 3n,
        prevHash: firstHash,
        entryHash: secondHash,
      },
    ]

    expect(verifyAuditChainWith(chain, fakeHash)).toEqual({ valid: true, verifiedCount: 2 })
  })

  it('reports every failure mode with the exact index and reason', () => {
    const firstHash = fakeHash(buildAuditHashPreimage(AUDIT_CHAIN_GENESIS_PREV_HASH, GENESIS_INPUT))
    const validEntry: AuditChainEntry = {
      ...GENESIS_INPUT,
      auditId: 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
      prevHash: AUDIT_CHAIN_GENESIS_PREV_HASH,
      entryHash: firstHash,
    }

    expect(verifyAuditChainWith([{ ...validEntry, prevHash: 'bad' }], fakeHash)).toMatchObject({
      valid: false,
      brokenAtIndex: 0,
      reason: 'INVALID_PREV_HASH_FORMAT',
    })

    expect(verifyAuditChainWith([{ ...validEntry, entryHash: 'BAD' }], fakeHash)).toMatchObject({
      valid: false,
      brokenAtIndex: 0,
      reason: 'INVALID_ENTRY_HASH_FORMAT',
    })

    expect(
      verifyAuditChainWith([{ ...validEntry, prevHash: 'f'.repeat(64) }], fakeHash),
    ).toMatchObject({
      valid: false,
      brokenAtIndex: 0,
      reason: 'PREV_HASH_MISMATCH',
    })

    expect(verifyAuditChainWith([{ ...validEntry, amount: '10.5' }], fakeHash)).toMatchObject({
      valid: false,
      brokenAtIndex: 0,
      reason: 'INVALID_PAYLOAD',
    })

    expect(
      verifyAuditChainWith([{ ...validEntry, action: 'tampered.action' }], fakeHash),
    ).toMatchObject({
      valid: false,
      brokenAtIndex: 0,
      reason: 'ENTRY_HASH_MISMATCH',
    })
  })
})
