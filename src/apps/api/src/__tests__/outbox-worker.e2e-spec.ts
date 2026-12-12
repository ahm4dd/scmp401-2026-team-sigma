import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { Test } from '@nestjs/testing'
import { accounts } from '@workspace/database/accounts'
import { auditLogs, outboxEvents } from '@workspace/database/audit'
import { asc, eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { DB_TOKEN } from '@/app/database/database.tokens.js'
import { configureApp } from '@/create-app.js'
import { FIELD_CRYPTO_TOKEN } from '@/modules/auth/application/ports/field-crypto.port.js'
import { PASSWORD_HASHER_TOKEN } from '@/modules/auth/application/ports/password-hasher.port.js'
import { OutboxWorkerService } from '@/modules/outbox/application/services/outbox-worker.service.js'
import {
  AUDIT_CHAIN_GENESIS_PREV_HASH,
  verifyAuditChain,
} from '@/modules/outbox/infrastructure/audit-hash-chain.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

import { connectTestDatabase } from './support/database.js'

import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type { PasswordHasherPort } from '@/modules/auth/application/ports/password-hasher.port.js'
import type { AuditChainEntry } from '@/modules/outbox/infrastructure/audit-hash-chain.js'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { Client } from 'pg'

const SEED_SQL_URL = new URL('../../../../../docs/database/seed.sql', import.meta.url)

async function loadAllChainEntries(
  db: NodePgDatabase<Record<string, unknown>>,
): Promise<AuditChainEntry[]> {
  const rows = await db.select().from(auditLogs).orderBy(asc(auditLogs.chainSeq))

  return rows.map((row) => ({
    auditId: row.auditId,
    chainSeq: row.chainSeq,
    eventId: row.eventId,
    actorId: row.actorId,
    accountId: row.accountId,
    occurredAt: row.occurredAt,
    role: row.role,
    action: row.action,
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    amount: row.amount,
    outcome: row.outcome,
    reasonCode: row.reasonCode,
    requestId: row.requestId,
    prevHash: row.prevHash,
    entryHash: row.entryHash,
  }))
}

async function drainEventsUntilSeen(
  worker: OutboxWorkerService,
  db: NodePgDatabase<Record<string, unknown>>,
  expectedEventIds: readonly string[],
): Promise<void> {
  for (let round = 0; round < 30; round++) {
    // oxlint-disable-next-line no-await-in-loop
    const batch = await worker.processBatch(100)
    // oxlint-disable-next-line no-await-in-loop
    const existingRows = await db.select({ eventId: auditLogs.eventId }).from(auditLogs)
    const present = new Set(existingRows.map((r) => r.eventId))
    if (expectedEventIds.every((id) => present.has(id)) || batch.stoppedEarly) {
      break
    }
  }
}

describe('outbox worker, audit hash chain, poison isolation & overdraft suspension E2E (DR-4, SR-2.4, ADR 0005)', () => {
  let app: NestExpressApplication
  let seedClient: Client
  let db: NodePgDatabase<Record<string, unknown>>
  let outboxWorker: OutboxWorkerService

  beforeAll(async () => {
    process.env['JWT_SECRET'] ??= 'test-secret-key-min-32-characters-long'
    process.env['COOKIE_SECRET'] ??= 'test-cookie-secret-min-32-characters-long'
    process.env['MFA_ENCRYPTION_KEY'] ??= 'dGVzdC1tZmEtZW5jcnlwdGlvbi1rZXktMzItYnl0ZXM='
    process.env['BACKUP_CODE_PEPPER'] ??= 'test-backup-code-pepper-min-32-chars'

    seedClient = await connectTestDatabase(
      process.env['MIGRATOR_DATABASE_URL'] ? 'MIGRATOR_DATABASE_URL' : 'DATABASE_URL',
    )
    await seedClient.query('SELECT pg_advisory_lock(401001)')
    try {
      await seedClient.query(readFileSync(fileURLToPath(SEED_SQL_URL), 'utf8'))
    } finally {
      await seedClient.query('SELECT pg_advisory_unlock(401001)').catch(() => undefined)
    }

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile()

    app = moduleRef.createNestApplication<NestExpressApplication>()
    configureApp(app)
    await app.init()

    db = app.get<NodePgDatabase<Record<string, unknown>>>(DB_TOKEN)
    outboxWorker = app.get(OutboxWorkerService)
  })

  afterAll(async () => {
    if (app) {
      await app.close()
    }
    if (seedClient) {
      await seedClient.end()
    }
  })

  it('appends valid outbox events into hash-chained audit_logs idempotently and verifies full DB chain', async () => {
    const validEventId1 = randomUUID()
    const validEventId2 = randomUUID()
    const accountId = randomUUID()
    const actorId = randomUUID()
    const occurredAt1 = '2026-12-12T10:15:00.000Z'
    const occurredAt2 = '2026-12-12T10:16:00.000Z'

    await db.insert(outboxEvents).values([
      {
        eventId: validEventId1,
        aggregateType: 'account',
        aggregateId: accountId,
        eventType: 'deposit.completed',
        payload: {
          schemaVersion: 1,
          audit: {
            actorId,
            role: Role.CUSTOMER,
            accountId,
            action: 'deposit.completed',
            resourceType: 'account',
            resourceId: accountId,
            amount: '150.0000',
            outcome: 'SUCCESS',
            reasonCode: null,
            requestId: `${globalThis.e2ePrefix}_ob_1`.slice(0, 64),
            occurredAt: occurredAt1,
          },
          data: { amount: '150.0000' },
        },
      },
      {
        eventId: validEventId2,
        aggregateType: 'account',
        aggregateId: accountId,
        eventType: 'withdrawal.completed',
        payload: {
          schemaVersion: 1,
          audit: {
            actorId,
            role: Role.CUSTOMER,
            accountId,
            action: 'withdrawal.completed',
            resourceType: 'account',
            resourceId: accountId,
            amount: '50.0000',
            outcome: 'SUCCESS',
            reasonCode: null,
            requestId: `${globalThis.e2ePrefix}_ob_2`.slice(0, 64),
            occurredAt: occurredAt2,
          },
          data: { amount: '50.0000' },
        },
      },
    ])

    await drainEventsUntilSeen(outboxWorker, db, [validEventId1, validEventId2])

    // Second invocation is idempotent and does not duplicate audit_logs
    await outboxWorker.processBatch(50)

    const row1 = await db.select().from(outboxEvents).where(eq(outboxEvents.eventId, validEventId1))
    const row2 = await db.select().from(outboxEvents).where(eq(outboxEvents.eventId, validEventId2))
    expect(row1[0]?.status).toBe('PROCESSED')
    expect(row1[0]?.processedAt).not.toBeNull()
    expect(row2[0]?.status).toBe('PROCESSED')

    const auditRows1 = await db.select().from(auditLogs).where(eq(auditLogs.eventId, validEventId1))
    expect(auditRows1).toHaveLength(1)

    const fullChain = await loadAllChainEntries(db)
    const verification = verifyAuditChain(fullChain, AUDIT_CHAIN_GENESIS_PREV_HASH)
    expect(verification.valid).toBe(true)
  })

  it('isolates malformed JSON & SQLSTATE 23xxx poison rows to FAILED and maintains chain continuity across chain_seq gaps', async () => {
    const brokenJsonEventId = randomUUID()
    const sqlPoisonEventId = randomUUID()
    const healthySiblingEventId = randomUUID()
    const aggId = randomUUID()

    await db.insert(outboxEvents).values([
      {
        eventId: brokenJsonEventId,
        aggregateType: 'account',
        aggregateId: aggId,
        eventType: 'account.broken_json',
        payload: { schemaVersion: 99, broken: true },
      },
      {
        eventId: sqlPoisonEventId,
        aggregateType: 'user',
        aggregateId: aggId,
        eventType: 'auth.bad_role',
        payload: {
          schemaVersion: 1,
          audit: {
            actorId: aggId,
            // Triggers chk_audit_logs_role_valid (SQLSTATE 23514) and consumes a chain_seq identity gap
            role: 'SUPERADMIN',
            accountId: null,
            action: 'auth.bad_role',
            resourceType: 'user',
            resourceId: aggId,
            amount: null,
            outcome: 'FAILURE',
            reasonCode: 'INVALID_ROLE',
            requestId: `${globalThis.e2ePrefix}_poison`.slice(0, 64),
            occurredAt: '2026-12-12T10:20:00.000Z',
          },
          data: {},
        },
      },
      {
        eventId: healthySiblingEventId,
        aggregateType: 'account',
        aggregateId: aggId,
        eventType: 'account.sibling_ok',
        payload: {
          schemaVersion: 1,
          audit: {
            actorId: aggId,
            role: Role.BANK_STAFF,
            accountId: aggId,
            action: 'account.sibling_ok',
            resourceType: 'account',
            resourceId: aggId,
            amount: null,
            outcome: 'SUCCESS',
            reasonCode: null,
            requestId: `${globalThis.e2ePrefix}_ok`.slice(0, 64),
            occurredAt: '2026-12-12T10:21:00.000Z',
          },
          data: {},
        },
      },
    ])

    await drainEventsUntilSeen(outboxWorker, db, [healthySiblingEventId])

    const [brokenOutbox] = await db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventId, brokenJsonEventId))
    const [sqlPoisonOutbox] = await db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventId, sqlPoisonEventId))
    const [siblingOutbox] = await db
      .select()
      .from(outboxEvents)
      .where(eq(outboxEvents.eventId, healthySiblingEventId))

    expect(brokenOutbox?.status).toBe('FAILED')
    expect(brokenOutbox?.processedAt).not.toBeNull()
    expect(brokenOutbox?.retryCount).toBe(1)

    expect(sqlPoisonOutbox?.status).toBe('FAILED')
    expect(sqlPoisonOutbox?.processedAt).not.toBeNull()
    expect(sqlPoisonOutbox?.retryCount).toBe(1)

    expect(siblingOutbox?.status).toBe('PROCESSED')

    const failedList = await outboxWorker.listFailedEvents(200)
    expect(failedList.some((f) => f.eventId === brokenJsonEventId)).toBe(true)
    expect(failedList.some((f) => f.eventId === sqlPoisonEventId)).toBe(true)

    const fullChain = await loadAllChainEntries(db)
    expect(fullChain.some((entry) => entry.eventId === healthySiblingEventId)).toBe(true)
    expect(verifyAuditChain(fullChain, AUDIT_CHAIN_GENESIS_PREV_HASH)).toMatchObject({
      valid: true,
    })
  })

  it('delivers risk.overdraft_suspended consumer to zero out Current Account overdraft_limit and records audit entry', async () => {
    const fieldCrypto = app.get<FieldCryptoPort>(FIELD_CRYPTO_TOKEN)
    const passwordHasher = app.get<PasswordHasherPort>(PASSWORD_HASHER_TOKEN)
    const passwordHash = await passwordHasher.hash('SigmaBankPassword123!')

    const userId = randomUUID()
    const accountId = randomUUID()
    const riskProfileId = randomUUID()
    const suspensionEventId = randomUUID()
    const email = `${globalThis.e2ePrefix}_ovd_${userId.slice(0, 6)}@sigma.test`.toLowerCase()

    await seedClient.query(
      `INSERT INTO auth_schema.users
         (user_id, email, full_name, phone_number, password_hash, role, auth_status, mfa_enabled, kyc_verified, kyc_id_encrypted)
       VALUES ($1, $2, 'Overdraft User', $3, $4, 'CUSTOMER', 'ACTIVE', false, true, $5)`,
      [
        userId,
        email,
        fieldCrypto.encrypt('+15550100009'),
        passwordHash,
        fieldCrypto.encrypt(`KYC-${userId.slice(0, 8)}`),
      ],
    )

    await seedClient.query(
      `INSERT INTO accounts_schema.accounts
         (account_id, account_number, user_id, account_type, status, currency, balance, overdraft_limit, min_balance_floor, interest_rate, version)
       VALUES ($1, $2, $3, 'CURRENT', 'ACTIVE', 'USD', '0.0000', '500.0000', '0.0000', '0.0000', 1)`,
      [accountId, `99${userId.replaceAll('-', '').slice(0, 8)}`, userId],
    )

    await db.insert(outboxEvents).values({
      eventId: suspensionEventId,
      aggregateType: 'risk_profile',
      aggregateId: riskProfileId,
      eventType: 'risk.overdraft_suspended',
      payload: {
        schemaVersion: 1,
        audit: {
          actorId: null,
          role: null,
          accountId: null,
          action: 'risk.overdraft_suspended',
          resourceType: 'risk_profile',
          resourceId: riskProfileId,
          amount: null,
          outcome: 'SUCCESS',
          reasonCode: 'NEGATIVE_NRP_CONSECUTIVE_CYCLES',
          requestId: `${globalThis.e2ePrefix}_ovd_job`.slice(0, 64),
          occurredAt: '2026-12-12T23:59:59.000Z',
        },
        data: {
          userId,
          riskProfileId,
          overdraftLimit: '0.0000',
        },
      },
    })

    await drainEventsUntilSeen(outboxWorker, db, [suspensionEventId])

    const [updatedAccount] = await db
      .select({ overdraftLimit: accounts.overdraftLimit, version: accounts.version })
      .from(accounts)
      .where(eq(accounts.accountId, accountId))
    expect(updatedAccount?.overdraftLimit).toBe('0.0000')
    expect(updatedAccount?.version).toBe(2)

    const [outboxRow] = await db
      .select({ status: outboxEvents.status })
      .from(outboxEvents)
      .where(eq(outboxEvents.eventId, suspensionEventId))
    expect(outboxRow?.status).toBe('PROCESSED')

    const fullChain = await loadAllChainEntries(db)
    expect(verifyAuditChain(fullChain, AUDIT_CHAIN_GENESIS_PREV_HASH)).toMatchObject({
      valid: true,
    })
  })
})
