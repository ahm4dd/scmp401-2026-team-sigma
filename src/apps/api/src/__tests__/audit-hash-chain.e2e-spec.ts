import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  AUDIT_CHAIN_GENESIS_PREV_HASH,
  computeAuditEntryHash,
  verifyAuditChain,
} from '@/modules/outbox/infrastructure/audit-hash-chain.js'

import { withRolledBackTransaction } from './support/pg-probe.js'

import type {
  AuditChainEntry,
  AuditHashInput,
} from '@/modules/outbox/infrastructure/audit-hash-chain.js'

const SEED_SQL_URL = new URL('../../../../../docs/database/seed.sql', import.meta.url)
const GENESIS_EVENT_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1'

interface AuditLogDbRow {
  readonly audit_id: string
  readonly chain_seq: string
  readonly event_id: string
  readonly actor_id: string | null
  readonly account_id: string | null
  readonly occurred_at: Date
  readonly role: string | null
  readonly action: string
  readonly resource_type: string | null
  readonly resource_id: string | null
  readonly amount: string | null
  readonly outcome: 'SUCCESS' | 'FAILURE'
  readonly reason_code: string | null
  readonly request_id: string
  readonly prev_hash: string
  readonly entry_hash: string
}

function toChainEntry(row: AuditLogDbRow): AuditChainEntry {
  return {
    auditId: row.audit_id,
    chainSeq: BigInt(row.chain_seq),
    eventId: row.event_id,
    actorId: row.actor_id,
    accountId: row.account_id,
    occurredAt: row.occurred_at,
    role: row.role,
    action: row.action,
    resourceType: row.resource_type,
    resourceId: row.resource_id,
    amount: row.amount,
    outcome: row.outcome,
    reasonCode: row.reason_code,
    requestId: row.request_id,
    prevHash: row.prev_hash,
    entryHash: row.entry_hash,
  }
}

describe('audit hash chain & outbox pruning invariants (DR-4, ADR 0005, F14)', () => {
  let appPool: Pool
  let migratorPool: Pool

  beforeAll(async () => {
    const appUrl = process.env['DATABASE_URL']
    const migratorUrl = process.env['MIGRATOR_DATABASE_URL']
    if (!appUrl || !migratorUrl) {
      throw new Error('DATABASE_URL and MIGRATOR_DATABASE_URL are required for this suite.')
    }

    appPool = new Pool({ connectionString: appUrl, max: 2 })
    migratorPool = new Pool({ connectionString: migratorUrl, max: 2 })

    // Ensure the idempotent seed (including the genesis audit row) is present even on an unseeded CI DB.
    // Serialize with seed-ledger-reconciliation.e2e-spec.ts when Vitest runs workers in parallel.
    const seedClient = await migratorPool.connect()
    try {
      await seedClient.query('SELECT pg_advisory_lock(401001)')
      const seedSql = readFileSync(fileURLToPath(SEED_SQL_URL), 'utf8')
      await seedClient.query(seedSql)
    } finally {
      await seedClient.query('SELECT pg_advisory_unlock(401001)').catch(() => {})
      seedClient.release()
    }
  })

  afterAll(async () => {
    await appPool?.end()
    await migratorPool?.end()
  })

  it('verifies the seeded genesis audit_logs entry_hash against the pinned canonical verifier', async () => {
    const { rows } = await appPool.query<AuditLogDbRow>(
      `SELECT audit_id, chain_seq::text, event_id, actor_id, account_id, occurred_at,
              role, action, resource_type, resource_id, amount::text, outcome,
              reason_code, request_id, prev_hash, entry_hash
         FROM audit_schema.audit_logs
        WHERE event_id = $1`,
      [GENESIS_EVENT_ID],
    )

    expect(rows).toHaveLength(1)
    const genesis = toChainEntry(rows[0]!)
    expect(genesis.prevHash).toBe(AUDIT_CHAIN_GENESIS_PREV_HASH)
    expect(verifyAuditChain([genesis])).toEqual({ valid: true, verifiedCount: 1 })
  })

  it('verifies a multi-entry database chain across chain_seq gaps and catches tampering', async () => {
    const entries = await withRolledBackTransaction(appPool, async (client) => {
      const { rows: headRows } = await client.query<AuditLogDbRow>(
        `SELECT audit_id, chain_seq::text, event_id, actor_id, account_id, occurred_at,
                role, action, resource_type, resource_id, amount::text, outcome,
                reason_code, request_id, prev_hash, entry_hash
           FROM audit_schema.audit_logs AS al
          ORDER BY al.chain_seq DESC
          LIMIT 1`,
      )
      const head = headRows[0]!

      const firstInput: AuditHashInput = {
        accountId: '550e8400-e29b-41d4-a716-446655440000',
        action: 'transfer.completed',
        actorId: '11111111-1111-4111-8111-111111111111',
        amount: '250.0000',
        eventId: randomUUID(),
        occurredAt: '2026-12-11T10:00:00.000Z',
        outcome: 'SUCCESS',
        reasonCode: null,
        requestId: `${globalThis.e2ePrefix}_chain_1`.slice(0, 64),
        resourceId: '550e8400-e29b-41d4-a716-446655440000',
        resourceType: 'account',
        role: 'CUSTOMER',
      }
      const firstHash = computeAuditEntryHash(head.entry_hash, firstInput)

      await client.query(
        `INSERT INTO audit_schema.audit_logs
           (event_id, actor_id, account_id, occurred_at, role, action, resource_type,
            resource_id, amount, outcome, reason_code, request_id, prev_hash, entry_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          firstInput.eventId,
          firstInput.actorId,
          firstInput.accountId,
          firstInput.occurredAt,
          firstInput.role,
          firstInput.action,
          firstInput.resourceType,
          firstInput.resourceId,
          firstInput.amount,
          firstInput.outcome,
          firstInput.reasonCode,
          firstInput.requestId,
          head.entry_hash,
          firstHash,
        ],
      )

      // Simulate a rolled-back poison append that consumes a chain_seq identity value (ADR 0005).
      await client.query('SAVEPOINT poison_gap')
      await client.query(
        `INSERT INTO audit_schema.audit_logs
           (event_id, actor_id, account_id, occurred_at, role, action, resource_type,
            resource_id, amount, outcome, reason_code, request_id, prev_hash, entry_hash)
         VALUES ($1, NULL, NULL, '2026-12-11T10:01:00.000Z', NULL, 'auth.lockout', 'user',
                 NULL, NULL, 'FAILURE', 'ERR_ACCOUNT_LOCKED', 'req_rolled_back', $2, $3)`,
        [randomUUID(), firstHash, 'a'.repeat(64)],
      )
      await client.query('ROLLBACK TO SAVEPOINT poison_gap')

      const secondInput: AuditHashInput = {
        accountId: null,
        action: 'auth.lockout',
        actorId: '22222222-2222-4222-8222-222222222222',
        amount: null,
        eventId: randomUUID(),
        occurredAt: '2026-12-11T10:02:00.000Z',
        outcome: 'FAILURE',
        reasonCode: 'ERR_ACCOUNT_LOCKED',
        requestId: `${globalThis.e2ePrefix}_chain_2`.slice(0, 64),
        resourceId: '22222222-2222-4222-8222-222222222222',
        resourceType: 'user',
        role: 'CUSTOMER',
      }
      const secondHash = computeAuditEntryHash(firstHash, secondInput)

      await client.query(
        `INSERT INTO audit_schema.audit_logs
           (event_id, actor_id, account_id, occurred_at, role, action, resource_type,
            resource_id, amount, outcome, reason_code, request_id, prev_hash, entry_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          secondInput.eventId,
          secondInput.actorId,
          secondInput.accountId,
          secondInput.occurredAt,
          secondInput.role,
          secondInput.action,
          secondInput.resourceType,
          secondInput.resourceId,
          secondInput.amount,
          secondInput.outcome,
          secondInput.reasonCode,
          secondInput.requestId,
          firstHash,
          secondHash,
        ],
      )

      const { rows } = await client.query<AuditLogDbRow>(
        `SELECT audit_id, chain_seq::text, event_id, actor_id, account_id, occurred_at,
                role, action, resource_type, resource_id, amount::text, outcome,
                reason_code, request_id, prev_hash, entry_hash
           FROM audit_schema.audit_logs AS al
          WHERE event_id IN ($1, $2, $3)
          ORDER BY al.chain_seq ASC`,
        [head.event_id, firstInput.eventId, secondInput.eventId],
      )
      return {
        initialPrevHash: head.prev_hash,
        chain: rows.map(toChainEntry),
      }
    })

    expect(entries.chain).toHaveLength(3)
    // Confirm chain_seq has a gap between index 1 and index 2, yet chain verification succeeds.
    expect(
      BigInt(entries.chain[2]!.chainSeq!) - BigInt(entries.chain[1]!.chainSeq!),
    ).toBeGreaterThan(1n)
    expect(verifyAuditChain(entries.chain, entries.initialPrevHash)).toEqual({
      valid: true,
      verifiedCount: 3,
    })

    // Confirm tampering any field is caught at the exact tampered index.
    const tampered = [
      entries.chain[0]!,
      { ...entries.chain[1]!, amount: '250.0001' },
      entries.chain[2]!,
    ]
    expect(verifyAuditChain(tampered, entries.initialPrevHash)).toMatchObject({
      valid: false,
      brokenAtIndex: 1,
      reason: 'ENTRY_HASH_MISMATCH',
    })
  })

  it('keeps UNIQUE(event_id) on audit_logs with NO foreign key to outbox_events so processed outbox rows can be pruned', async () => {
    const { rows: constraints } = await appPool.query<{ conname: string; contype: string }>(
      `SELECT c.conname, c.contype::text
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = 'audit_schema'
          AND t.relname = 'audit_logs'
          AND c.contype IN ('u', 'f')
        ORDER BY c.conname`,
    )

    expect(constraints.filter((c) => c.contype === 'f')).toEqual([])
    expect(constraints).toContainEqual({ conname: 'uq_audit_logs_event_id', contype: 'u' })

    // Functional proof: prune a processed outbox_events row while its audit_logs row stays intact.
    const survivingAuditCount = await withRolledBackTransaction(migratorPool, async (client) => {
      const eventId = randomUUID()
      const aggregateId = randomUUID()

      await client.query(
        `INSERT INTO audit_schema.outbox_events
           (event_id, aggregate_type, aggregate_id, event_type, payload, status, processed_at)
         VALUES ($1, 'auth', $2, 'auth.lockout', '{"schemaVersion":1}'::jsonb, 'PROCESSED', now())`,
        [eventId, aggregateId],
      )

      const auditInput: AuditHashInput = {
        accountId: null,
        action: 'auth.lockout',
        actorId: aggregateId,
        amount: null,
        eventId,
        occurredAt: '2026-12-11T11:00:00.000Z',
        outcome: 'FAILURE',
        reasonCode: 'ERR_ACCOUNT_LOCKED',
        requestId: `${globalThis.e2ePrefix}_prune`.slice(0, 64),
        resourceId: aggregateId,
        resourceType: 'user',
        role: 'CUSTOMER',
      }
      const entryHash = computeAuditEntryHash(AUDIT_CHAIN_GENESIS_PREV_HASH, auditInput)

      await client.query(
        `INSERT INTO audit_schema.audit_logs
           (event_id, actor_id, account_id, occurred_at, role, action, resource_type,
            resource_id, amount, outcome, reason_code, request_id, prev_hash, entry_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          auditInput.eventId,
          auditInput.actorId,
          auditInput.accountId,
          auditInput.occurredAt,
          auditInput.role,
          auditInput.action,
          auditInput.resourceType,
          auditInput.resourceId,
          auditInput.amount,
          auditInput.outcome,
          auditInput.reasonCode,
          auditInput.requestId,
          AUDIT_CHAIN_GENESIS_PREV_HASH,
          entryHash,
        ],
      )

      // Prune the processed outbox row — must succeed without FK RESTRICT violation!
      const deleted = await client.query(
        'DELETE FROM audit_schema.outbox_events WHERE event_id = $1',
        [eventId],
      )
      expect(deleted.rowCount).toBe(1)

      const remaining = await client.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM audit_schema.audit_logs WHERE event_id = $1',
        [eventId],
      )
      return remaining.rows[0]?.count
    })

    expect(survivingAuditCount).toBe('1')
  })
})
