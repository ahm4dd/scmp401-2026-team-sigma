import canonicalize from 'canonicalize'
import { describe, expect, it } from 'vitest'

import {
  AUDIT_CHAIN_GENESIS_PREV_HASH,
  canonicalizeAuditEntry,
  computeAuditEntryHash,
  verifyAuditChain,
} from './audit-hash-chain.js'

import type { AuditChainEntry, AuditHashInput } from './audit-hash-chain.js'

const SEEDED_GENESIS_ENTRY: AuditHashInput = {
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

const SEEDED_GENESIS_HASH = 'e9a58bf36faa1415b3938661d4897f84f674381b3cc2e47d024b242fb1d58148'

describe('audit-hash-chain infrastructure verifier (DR-4, ADR 0005)', () => {
  it('matches RFC 8785 canonicalize() output byte-for-byte including Unicode and escaped chars', () => {
    const entry: AuditHashInput = {
      accountId: '550e8400-e29b-41d4-a716-446655440000',
      action: 'auth.lockout',
      actorId: '11111111-1111-4111-8111-111111111111',
      amount: '10000.0000',
      eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      occurredAt: '2026-12-11T12:34:56.789Z',
      outcome: 'FAILURE',
      reasonCode: 'ERR_ACCOUNT_LOCKED "3/5m" \\ café',
      requestId: 'req_rfc8785_test',
      resourceId: '11111111-1111-4111-8111-111111111111',
      resourceType: 'user',
      role: 'CUSTOMER',
    }

    const rfc8785 = canonicalize({
      role: entry.role,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      requestId: entry.requestId,
      reasonCode: entry.reasonCode,
      outcome: entry.outcome,
      occurredAt: entry.occurredAt,
      eventId: entry.eventId,
      amount: entry.amount,
      actorId: entry.actorId,
      action: entry.action,
      accountId: entry.accountId,
    })

    expect(canonicalizeAuditEntry(entry)).toBe(rfc8785)
  })

  it('computes the exact seeded genesis entry_hash from docs/database/seed.sql', () => {
    expect(computeAuditEntryHash(AUDIT_CHAIN_GENESIS_PREV_HASH, SEEDED_GENESIS_ENTRY)).toBe(
      SEEDED_GENESIS_HASH,
    )
  })

  it('verifies a multi-entry hash chain and detects tampering at any link', () => {
    const secondInput: AuditHashInput = {
      accountId: '550e8400-e29b-41d4-a716-446655440000',
      action: 'transfer.completed',
      actorId: '11111111-1111-4111-8111-111111111111',
      amount: '125.5000',
      eventId: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2',
      occurredAt: new Date('2026-12-01T00:10:00.000Z'),
      outcome: 'SUCCESS',
      reasonCode: null,
      requestId: 'req_transfer_0002',
      resourceId: '550e8400-e29b-41d4-a716-446655440000',
      resourceType: 'account',
      role: 'CUSTOMER',
    }
    const secondHash = computeAuditEntryHash(SEEDED_GENESIS_HASH, secondInput)

    const thirdInput: AuditHashInput = {
      accountId: null,
      action: 'auth.lockout',
      actorId: '22222222-2222-4222-8222-222222222222',
      amount: null,
      eventId: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3',
      occurredAt: new Date('2026-12-01T00:15:00.000Z'),
      outcome: 'FAILURE',
      reasonCode: 'ERR_ACCOUNT_LOCKED',
      requestId: 'req_lockout_0003',
      resourceId: '22222222-2222-4222-8222-222222222222',
      resourceType: 'user',
      role: 'CUSTOMER',
    }
    const thirdHash = computeAuditEntryHash(secondHash, thirdInput)

    const chain: AuditChainEntry[] = [
      {
        ...SEEDED_GENESIS_ENTRY,
        prevHash: AUDIT_CHAIN_GENESIS_PREV_HASH,
        entryHash: SEEDED_GENESIS_HASH,
      },
      { ...secondInput, prevHash: SEEDED_GENESIS_HASH, entryHash: secondHash },
      { ...thirdInput, prevHash: secondHash, entryHash: thirdHash },
    ]

    expect(verifyAuditChain(chain)).toEqual({ valid: true, verifiedCount: 3 })

    // Tamper amount in entry 1
    const tamperedAmount = [chain[0]!, { ...chain[1]!, amount: '125.5001' }, chain[2]!]
    expect(verifyAuditChain(tamperedAmount)).toMatchObject({
      valid: false,
      brokenAtIndex: 1,
      reason: 'ENTRY_HASH_MISMATCH',
    })

    // Recompute entry 1 after tampering without updating entry 2's prevHash
    const forgedSecondHash = computeAuditEntryHash(SEEDED_GENESIS_HASH, {
      ...secondInput,
      amount: '125.5001',
    })
    const brokenLink = [
      chain[0]!,
      { ...chain[1]!, amount: '125.5001', entryHash: forgedSecondHash },
      chain[2]!,
    ]
    expect(verifyAuditChain(brokenLink)).toMatchObject({
      valid: false,
      brokenAtIndex: 2,
      reason: 'PREV_HASH_MISMATCH',
    })
  })
})
