/**
 * RTM suite 10: SecurityAndResilience (SRS section 6 NFRs, DR-4, SR-1.1; ADR 0002, 0003, 0004,
 * 0005, 0007). Scenario S17 plus the cross-cutting concurrency proofs of S8 and S10
 * (personas.md section 4): opposing-transfer deadlock freedom, concurrent idempotent replay and a
 * withdrawal/transfer race on one account.
 *
 * Concurrency proofs run against the real HTTP stack and PostgreSQL; they assert invariants, not
 * timings. They hold as long as every row-lock wait stays under `lock_timeout`
 * (`DB_LOCK_TIMEOUT_MS`, 2000 ms in the e2e environment); a wait longer than that is a legitimate
 * `ERR_CONCURRENT_TX_CONFLICT` and not an invariant breach. Each one ends with `expectLedgerConserved`.
 */
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { SESSION_IDLE_TTL_SECONDS } from '@/modules/auth/domain/auth.constants.js'
import {
  AUDIT_CHAIN_GENESIS_PREV_HASH,
  computeAuditEntryHash,
  verifyAuditChain,
} from '@/modules/outbox/infrastructure/audit-hash-chain.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { bootApp } from './support/app-harness.js'
import {
  expectLedgerConserved,
  expectNoSideEffects,
  expectProblem,
  head,
  ledgerTransactionsFor,
  previousAuditEntryHash,
  readBalance,
  responseBody,
  single,
  snapshotAccount,
  stringField,
} from './support/assertions.js'
import {
  createCustomerSession,
  createUser,
  openAccount,
  TRUST_COMPONENTS,
} from './support/fixtures.js'
import { authedGet, authedPost, expireRedisKey, login } from './support/session.js'

import type { RtmHarness } from './support/app-harness.js'
import type { Session } from './support/session.js'
import type {
  AuditChainEntry,
  AuditHashInput,
} from '@/modules/outbox/infrastructure/audit-hash-chain.js'
import type { Pool } from 'pg'
import type { Response } from 'supertest'

const PG_INSUFFICIENT_PRIVILEGE = '42501'
const PRODUCTION_AUTH_MAX = '5'
const PRODUCTION_DEFAULT_MAX = '100'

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

const AUDIT_COLUMNS = `audit_id::text AS audit_id, chain_seq::text AS chain_seq, event_id::text AS event_id,
  actor_id::text AS actor_id, account_id::text AS account_id, occurred_at, role, action,
  resource_type, resource_id::text AS resource_id, amount::text AS amount, outcome::text AS outcome,
  reason_code, request_id, prev_hash, entry_hash`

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

function toHashInput(row: AuditLogDbRow): AuditHashInput {
  return {
    accountId: row.account_id,
    action: row.action,
    actorId: row.actor_id,
    amount: row.amount,
    eventId: row.event_id,
    occurredAt: row.occurred_at.toISOString(),
    outcome: row.outcome,
    reasonCode: row.reason_code,
    requestId: row.request_id,
    resourceId: row.resource_id,
    resourceType: row.resource_type,
    role: row.role,
  }
}

/** Runs a statement that must be refused for the application role, and always rolls back. */
async function expectDeniedAndRolledBack(pool: Pool, statement: string, params: unknown[] = []) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await expect(client.query(statement, params)).rejects.toMatchObject({
      code: PG_INSUFFICIENT_PRIVILEGE,
    })
  } finally {
    // If the statement was unexpectedly allowed, the rollback undoes it (TRUNCATE is transactional).
    await client.query('ROLLBACK')
    client.release()
  }
}

describe('security and resilience (SRS section 6 NFRs, SR-1.1, DR-4, ADR 0004, ADR 0005, ADR 0007)', () => {
  // nestjs-cls keeps one process-wide plugin host, so two Nest apps must never be alive at once:
  // the shared-instance groups and the throttle groups each boot and close their own app, in turn.
  describe('on one shared application instance', () => {
    let harness: RtmHarness
    let alice: Session
    let carol: Session
    const touchedAccounts: string[] = []

    async function openFunded(session: Session, openingDeposit?: string): Promise<string> {
      const { accountId } = await openAccount(harness, session, 'CURRENT', openingDeposit)
      touchedAccounts.push(accountId)
      return accountId
    }

    function transfer(session: Session, from: string, to: string, amount: string, key?: string) {
      return authedPost(
        harness,
        session,
        '/api/v1/transfers',
        { fromAccountId: from, toAccountId: to, amount },
        key === undefined ? {} : { idempotencyKey: key },
      )
    }

    beforeAll(async () => {
      harness = await bootApp({ suite: 'security' })
      alice = await createCustomerSession(harness, { tag: 'sr-alice', trust: TRUST_COMPONENTS.LOW })
      carol = await createCustomerSession(harness, { tag: 'sr-carol', trust: TRUST_COMPONENTS.LOW })
    })

    afterAll(async () => {
      if (touchedAccounts.length > 0) {
        await expectLedgerConserved(harness.pool, touchedAccounts)
      }
      await harness.close()
    })

    describe('S17 CSRF double-submit (api_contract.md 3.1, SR-1.1 session transport, ADR 0002)', () => {
      it('S17 api_contract 3.1 rejects an unsafe cookie-authenticated POST with a missing, wrong or foreign X-CSRF-Token as 403 ERR_CSRF_INVALID', async () => {
        const from = await openFunded(alice, '500.00')
        const to = await openFunded(carol)
        const before = await snapshotAccount(harness.pool, from, alice.user.userId)
        const body = { fromAccountId: from, toAccountId: to, amount: '10.00' }

        const attempts: Response[] = [
          await harness
            .http()
            .post('/api/v1/transfers')
            .set('Cookie', alice.cookieHeader)
            .set('X-Idempotency-Key', randomUUID())
            .send(body),
          await harness
            .http()
            .post('/api/v1/transfers')
            .set('Cookie', alice.cookieHeader)
            .set('X-CSRF-Token', `${alice.csrfToken}x`)
            .set('X-Idempotency-Key', randomUUID())
            .send(body),
          await harness
            .http()
            .post('/api/v1/transfers')
            .set('Cookie', alice.cookieHeader)
            .set('X-CSRF-Token', carol.csrfToken)
            .set('X-Idempotency-Key', randomUUID())
            .send(body),
        ]

        for (const res of attempts) {
          expectProblem(res, 403, ErrorCode.ERR_CSRF_INVALID)
        }
        await expectNoSideEffects(harness.pool, from, alice.user.userId, before)
      })

      it('S17 api_contract 3.1 does not require the CSRF token for a safe GET but still requires the session cookie', async () => {
        await authedGet(harness, alice, '/api/v1/accounts/me').expect(200)
        expectProblem(
          await harness.http().get('/api/v1/accounts/me'),
          401,
          ErrorCode.ERR_UNAUTHORIZED_ACCESS,
        )
      })
    })

    describe('S17 server-enforced idle session (SR-1.1, 15 minutes)', () => {
      it('S17 SR-1.1 keeps a 15-minute sliding Redis session and answers 401 ERR_UNAUTHORIZED_ACCESS once it has expired', async () => {
        const customer = await createCustomerSession(harness, {
          tag: 'sr-idle',
          trust: TRUST_COMPONENTS.LOW,
        })
        const accountId = await openFunded(customer, '100.00')
        await authedGet(harness, customer, '/api/v1/auth/me').expect(200)

        const jtis = await harness.redis.smembers(`auth:user_sessions:${customer.user.userId}`)
        expect(jtis).toHaveLength(1)
        const sessionKey = `auth:session:${jtis[0]}`
        // SR-1.1: the idle window is 15 minutes = 900 s, right after sign-in and after every refresh.
        expect(SESSION_IDLE_TTL_SECONDS).toBe(900)
        const ttl = await harness.redis.ttl(sessionKey)
        expect(ttl).toBeGreaterThanOrEqual(895)
        expect(ttl).toBeLessThanOrEqual(900)

        // Idle time elapsing is simulated on the Redis key itself: shorten it to 600 s, which is
        // visibly below the window, then see the next authenticated request slide it back to 900 s.
        await harness.redis.expire(sessionKey, 600)
        expect(await harness.redis.ttl(sessionKey)).toBeLessThanOrEqual(600)
        await authedGet(harness, customer, '/api/v1/auth/me').expect(200)
        const refreshed = await harness.redis.ttl(sessionKey)
        expect(refreshed).toBeGreaterThanOrEqual(895)
        expect(refreshed).toBeLessThanOrEqual(900)

        // Expire it for real (1 ms) and wait for Redis to report it gone, polling instead of sleeping.
        await expireRedisKey(harness.redis, sessionKey)

        const before = await snapshotAccount(harness.pool, accountId, customer.user.userId)
        expectProblem(
          await authedGet(harness, customer, '/api/v1/auth/me'),
          401,
          ErrorCode.ERR_UNAUTHORIZED_ACCESS,
        )
        expectProblem(
          await authedPost(harness, customer, `/api/v1/accounts/${accountId}/withdrawals`, {
            amount: '10.00',
          }),
          401,
          ErrorCode.ERR_UNAUTHORIZED_ACCESS,
        )
        await expectNoSideEffects(harness.pool, accountId, customer.user.userId, before)
      })
    })

    describe('S17 RFC 9457 on every error (ADR 0002, Rule 02)', () => {
      it('S17 ADR 0002 answers each class of failure with problem+json, no-store, a catalog errorCode and a matching requestId, never echoing input', async () => {
        const wrongPassword = `Wrong!${randomUUID()}`
        const customer = await createCustomerSession(harness, {
          tag: 'sr-errors',
          trust: TRUST_COMPONENTS.LOW,
        })
        const accountId = await openFunded(customer, '50.00')

        expectProblem(
          await harness.http().get('/api/v1/accounts/me'),
          401,
          ErrorCode.ERR_UNAUTHORIZED_ACCESS,
        )
        expectProblem(
          await harness
            .http()
            .post('/api/v1/auth/login')
            .send({ email: customer.user.email, password: wrongPassword }),
          401,
          ErrorCode.ERR_INVALID_CREDENTIALS,
          { neverEchoes: [wrongPassword, customer.user.email] },
        )
        expectProblem(
          await harness.http().post('/api/v1/auth/login').send({}),
          422,
          ErrorCode.ERR_VALIDATION_FAILED,
        )
        expectProblem(
          await authedGet(harness, customer, '/api/v1/no-such-resource'),
          404,
          ErrorCode.ERR_NOT_FOUND,
        )
        expectProblem(
          await authedPost(harness, customer, '/api/v1/auth/recover/unlock', {}),
          403,
          ErrorCode.ERR_FORBIDDEN_ROLE,
        )
        expectProblem(
          await authedPost(
            harness,
            customer,
            `/api/v1/accounts/${accountId}/withdrawals`,
            { amount: '1.00' },
            { idempotencyKey: null },
          ),
          400,
          ErrorCode.ERR_IDEMPOTENCY_KEY_INVALID,
        )
        expectProblem(
          await authedPost(harness, customer, `/api/v1/accounts/${accountId}/withdrawals`, {
            amount: '9999.00',
          }),
          422,
          ErrorCode.ERR_DAILY_LIMIT_EXCEEDED,
        )
        // The customer's own failed login above must not have created a session for that attempt.
        expect(await harness.redis.scard(`auth:user_sessions:${customer.user.userId}`)).toBe(1)
      })
    })

    describe('S17 tamper-evident audit trail (DR-4, ADR 0003, ADR 0005)', () => {
      it('S17 DR-4 verifies a contiguous window of audit_logs: every prev_hash links to the prior entry_hash and every entry_hash recomputes', async () => {
        const customer = await createCustomerSession(harness, {
          tag: 'sr-audit',
          trust: TRUST_COMPONENTS.LOW,
        })
        const accountId = await openFunded(customer, '300.00')
        const withdrawal = await authedPost(
          harness,
          customer,
          `/api/v1/accounts/${accountId}/withdrawals`,
          {
            amount: '25.00',
          },
        ).expect(201)
        const transactionId = stringField(responseBody(withdrawal), 'transactionId')
        await harness.drainOutbox({ accountIds: [accountId] })

        // The outbox event of this very withdrawal must now be in the hash-chained audit log.
        const mine = await harness.pool.query<AuditLogDbRow>(
          `SELECT ${AUDIT_COLUMNS} FROM audit_schema.audit_logs
          WHERE resource_id = $1 AND action = 'account.withdrawal_completed'`,
          [transactionId],
        )
        expect(mine.rows).toHaveLength(1)
        const auditedEventId = head(mine.rows, 'withdrawal audit row').event_id
        expect(mine.rows[0]).toMatchObject({
          amount: '25.0000',
          outcome: 'SUCCESS',
          account_id: accountId,
        })

        // One statement = one consistent snapshot, replayed oldest first. The window starts at
        // 100 entries before this test's own audit row, but strictly after the latest genesis row
        // (prev_hash = 0...0, the seeded `system.seeded` entry): on a fresh database the specs that
        // do not seed can write audit rows before the seed runs, which leaves the genesis row in
        // the middle of the chain with a prev_hash that does not link to its predecessor.
        // Everything after it chains from it. Anchoring on this test's row (not on "the newest
        // 200") keeps it inside the window while other files keep appending audit rows.
        const window = await harness.pool.query<AuditLogDbRow>(
          `SELECT ${AUDIT_COLUMNS} FROM audit_schema.audit_logs AS al
            WHERE al.chain_seq > GREATEST(
              COALESCE((SELECT max(g.chain_seq) FROM audit_schema.audit_logs AS g WHERE g.prev_hash = $1), 0),
              $2::bigint - 100)
            ORDER BY al.chain_seq ASC LIMIT 200`,
          [AUDIT_CHAIN_GENESIS_PREV_HASH, head(mine.rows, 'withdrawal audit row').chain_seq],
        )
        const rows = window.rows
        expect(rows.map((row) => row.event_id)).toContain(auditedEventId)
        const first = head(rows, 'audit row')

        expect(verifyAuditChain(rows.map(toChainEntry), first.prev_hash)).toEqual({
          valid: true,
          verifiedCount: rows.length,
        })
        // Every row links to its predecessor, and every stored hash recomputes from its own fields.
        const links = rows.slice(1).map((row, index) => ({
          chainSeq: row.chain_seq,
          prevHash: row.prev_hash,
          predecessorEntryHash: rows[index]?.entry_hash,
        }))
        expect(links.map((link) => link.prevHash)).toEqual(
          links.map((link) => link.predecessorEntryHash),
        )
        expect(rows.map((row) => computeAuditEntryHash(row.prev_hash, toHashInput(row)))).toEqual(
          rows.map((row) => row.entry_hash),
        )

        // The window joins the rest of the chain: its first prev_hash is the preceding row's
        // entry_hash, or the genesis value when the window starts at the very first entry.
        expect(first.prev_hash).toBe(await previousAuditEntryHash(harness.pool, first.chain_seq))
      })

      it('S17 DR-4 refuses UPDATE, DELETE and TRUNCATE on audit_logs and journal_entries for the application role', async () => {
        const privileges = await harness.pool.query<{
          role: string
          table_name: string
          privilege: string
          allowed: boolean
        }>(
          `SELECT current_user AS role, t.table_name, p.privilege,
                has_table_privilege(current_user, t.table_name, p.privilege) AS allowed
           FROM (VALUES ('audit_schema.audit_logs'), ('ledger_schema.journal_entries')) AS t(table_name)
          CROSS JOIN (VALUES ('UPDATE'), ('DELETE'), ('TRUNCATE')) AS p(privilege)`,
        )
        expect(privileges.rows).toHaveLength(6)
        expect(new Set(privileges.rows.map((row) => row.role))).toEqual(
          new Set(['sigma_app_login']),
        )
        for (const row of privileges.rows) {
          expect(row.allowed, `${row.privilege} on ${row.table_name}`).toBe(false)
        }

        const audit = await harness.pool.query<{ audit_id: string; action: string }>(
          'SELECT audit_id::text AS audit_id, action FROM audit_schema.audit_logs LIMIT 1',
        )
        const auditRow = head(audit.rows, 'audit row from the previous test')
        await expectDeniedAndRolledBack(
          harness.pool,
          "UPDATE audit_schema.audit_logs SET action = 'tampered' WHERE audit_id = $1",
          [auditRow.audit_id],
        )
        await expectDeniedAndRolledBack(
          harness.pool,
          'DELETE FROM audit_schema.audit_logs WHERE audit_id = $1',
          [auditRow.audit_id],
        )
        await expectDeniedAndRolledBack(harness.pool, 'TRUNCATE audit_schema.audit_logs')
        await expectDeniedAndRolledBack(
          harness.pool,
          'UPDATE ledger_schema.journal_entries SET amount = amount + 1 WHERE journal_entry_id = (SELECT journal_entry_id FROM ledger_schema.journal_entries LIMIT 1)',
        )
        await expectDeniedAndRolledBack(
          harness.pool,
          'DELETE FROM ledger_schema.journal_entries WHERE journal_entry_id = (SELECT journal_entry_id FROM ledger_schema.journal_entries LIMIT 1)',
        )

        const unchanged = await harness.pool.query<{ action: string }>(
          'SELECT action FROM audit_schema.audit_logs WHERE audit_id = $1',
          [auditRow.audit_id],
        )
        expect(unchanged.rows).toEqual([{ action: auditRow.action }])
      })
    })

    describe('S10 deadlock freedom under opposing transfers (SR-3.4, DR-2, ADR 0007)', () => {
      it('S10 SR-3.4 completes 16 simultaneous opposing transfers between two accounts: all 201, no deadlock, no ERR_TX_ROLLBACK, totals conserved', async () => {
        const accountX = await openFunded(alice, '3000.00')
        const accountY = await openFunded(carol, '3000.00')
        const pairs = 8

        const responses = await Promise.all(
          Array.from({ length: pairs }, () => [
            transfer(alice, accountX, accountY, '10.00'),
            transfer(carol, accountY, accountX, '15.00'),
          ]).flat(),
        )

        expect(responses.map((res) => res.status)).toEqual(
          Array.from({ length: pairs * 2 }, () => 201),
        )
        // X: 3000 - 8 x 10 + 8 x 15; Y: the mirror image; the sum is untouched.
        expect(await readBalance(harness.pool, accountX)).toBe('3040.0000')
        expect(await readBalance(harness.pool, accountY)).toBe('2960.0000')
        const transfers = await ledgerTransactionsFor(harness.pool, accountX)
        expect(
          transfers
            .filter((tx) => tx.transactionType === 'TRANSFER')
            .filter((tx) => tx.status === 'COMPLETED'),
        ).toHaveLength(pairs * 2)
        await expectLedgerConserved(harness.pool, [accountX, accountY])
      })
    })

    describe('S10 concurrent idempotent replay (SR-3, ADR 0004)', () => {
      it('S10 ADR 0004 serves 5 simultaneous requests with one key and one body as one debit: five 201s, exactly one original, four Idempotent-Replayed', async () => {
        const accountId = await openFunded(alice, '1000.00')
        const key = randomUUID()
        const before = await snapshotAccount(harness.pool, accountId, alice.user.userId)

        // IdempotencyInterceptor defines no in-flight 409: the duplicates queue on the account row
        // lock and then find the committed record, so every response is the original 201 or its replay.
        const responses = await Promise.all(
          Array.from({ length: 5 }, () =>
            authedPost(
              harness,
              alice,
              `/api/v1/accounts/${accountId}/withdrawals`,
              { amount: '100.00' },
              { idempotencyKey: key },
            ),
          ),
        )

        expect(responses.map((res) => res.status)).toEqual([201, 201, 201, 201, 201])
        const replayed = responses.filter((res) => res.headers['idempotent-replayed'] === 'true')
        expect(replayed).toHaveLength(4)
        const transactionIds = new Set(
          responses.map((res) => stringField(responseBody(res), 'transactionId')),
        )
        expect(transactionIds.size).toBe(1)
        for (const res of responses) {
          expect(responseBody(res)['balanceAfter']).toBe('900.0000')
        }

        expect(await readBalance(harness.pool, accountId)).toBe('900.0000')
        const after = await snapshotAccount(harness.pool, accountId, alice.user.userId)
        expect(after.ledgerTransactions).toBe(before.ledgerTransactions + 1)
        expect(after.journalRows).toBe(before.journalRows + 1)
        expect(after.idempotencyRows).toBe(before.idempotencyRows + 1)
        expect(after.version).toBe(before.version + 1)
        await expectLedgerConserved(harness.pool, [accountId])
      })

      it('S10 ADR 0004 answers a same-key request with a different body as 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH even while the original races it', async () => {
        const accountId = await openFunded(alice, '1000.00')
        const key = randomUUID()

        const [original, different] = await Promise.all([
          authedPost(
            harness,
            alice,
            `/api/v1/accounts/${accountId}/withdrawals`,
            { amount: '100.00' },
            { idempotencyKey: key },
          ),
          authedPost(
            harness,
            alice,
            `/api/v1/accounts/${accountId}/withdrawals`,
            { amount: '100.01' },
            { idempotencyKey: key },
          ),
        ])

        // Whichever commits first owns the key; the other is a mismatch, never a second debit.
        const statuses = [original.status, different.status].toSorted()
        expect(statuses).toEqual([201, 409])
        const loser = single(
          [original, different].filter((res) => res.status === 409),
          'mismatch response',
        )
        expectProblem(loser, 409, ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
        const winnerBody = responseBody(
          single(
            [original, different].filter((res) => res.status === 201),
            'winning response',
          ),
        )
        const expectedBalance = new Map([
          ['100.0000', '900.0000'],
          ['100.0100', '899.9900'],
        ]).get(String(winnerBody['amount']))
        expect(await readBalance(harness.pool, accountId)).toBe(expectedBalance)
        await expectLedgerConserved(harness.pool, [accountId])
      })
    })

    describe('S8 cross-type race on one account (SR-2.2, SR-3.1, SR-3.4, ADR 0007)', () => {
      it('S8 SR-2.2 lets exactly one of 3 withdrawals and 3 transfers of 800.00 win a 1000.0000 / L_max 500.0000 account: balance never below -500.0000', async () => {
        const source = await openFunded(alice, '1000.00')
        const destination = await openFunded(carol)

        const attempts = await Promise.all([
          ...Array.from({ length: 3 }, () =>
            authedPost(harness, alice, `/api/v1/accounts/${source}/withdrawals`, {
              amount: '800.00',
            }),
          ),
          ...Array.from({ length: 3 }, () => transfer(alice, source, destination, '800.00')),
        ])

        const winners = attempts.filter((res) => res.status === 201)
        const losers = attempts.filter((res) => res.status !== 201)
        expect(winners).toHaveLength(1)
        for (const loser of losers) {
          expectProblem(loser, 422, ErrorCode.ERR_INSUFFICIENT_FUNDS)
        }
        // 1000 - 800 = 200; a second 800 would reach -600, below -L_max.
        expect(await readBalance(harness.pool, source)).toBe('200.0000')
        const winnerType = responseBody(single(winners, 'winning response'))['transactionType']
        expect(await readBalance(harness.pool, destination)).toBe(
          { TRANSFER: '800.0000', WITHDRAWAL: '0.0000' }[String(winnerType)],
        )
        await expectLedgerConserved(harness.pool, [source, destination])
      })
    })

    describe('S17 session fixation guard (SR-1.1: every login issues a new session)', () => {
      it('S17 SR-1.1 issues distinct session and CSRF tokens on every login', async () => {
        const user = await createUser(harness, { tag: 'sr-relogin' })
        const first = await login(harness, user)
        const second = await login(harness, user)

        expect(second.cookieHeader).not.toBe(first.cookieHeader)
        expect(second.csrfToken).not.toBe(first.csrfToken)
      })
    })
  })

  describe('S17 rate limiting (SRS section 6, Rule 02 pipeline step 3)', () => {
    it('S17 SRS section 6 throttles POST /auth/login at the 6th request within a minute with 429 ERR_RATE_LIMITED and an integer Retry-After', async () => {
      const probe = await bootApp({
        suite: 'security-auth-throttle',
        env: { RATE_LIMIT_AUTH_MAX: PRODUCTION_AUTH_MAX },
      })
      try {
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          // Unknown e-mails: no user is locked out by this probe (SR-1.2 counts per account).
          // oxlint-disable-next-line no-await-in-loop -- the 5 requests are sequential on purpose
          const res = await probe
            .http()
            .post('/api/v1/auth/login')
            .send({
              email: `${globalThis.e2ePrefix}_nobody_${attempt}@sigma.test`,
              password: 'x'.repeat(12),
            })
          expectProblem(res, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
          expect(res.headers['x-ratelimit-limit']).toBe('5')
          expect(res.headers['x-ratelimit-remaining']).toBe(String(5 - attempt))
        }

        const blocked = await probe
          .http()
          .post('/api/v1/auth/login')
          .send({ email: `${globalThis.e2ePrefix}_nobody_6@sigma.test`, password: 'x'.repeat(12) })

        expectProblem(blocked, 429, ErrorCode.ERR_RATE_LIMITED)
        const retryAfter = blocked.headers['retry-after']
        expect(retryAfter).toMatch(/^\d+$/u)
        expect(Number(retryAfter)).toBeGreaterThanOrEqual(1)
        expect(Number(retryAfter)).toBeLessThanOrEqual(60)
      } finally {
        await probe.close()
      }
    })

    it('S17 SRS section 6 throttles POST /auth/recover/password/request at the 6th request within a minute with 429 ERR_RATE_LIMITED and an integer Retry-After', async () => {
      const probe = await bootApp({
        suite: 'security-recover-throttle',
        env: { RATE_LIMIT_AUTH_MAX: PRODUCTION_AUTH_MAX },
      })
      try {
        for (let attempt = 1; attempt <= 5; attempt += 1) {
          // Unknown e-mails: the 202 is identical for known and unknown ones (no user enumeration).
          // oxlint-disable-next-line no-await-in-loop -- the 5 requests are sequential on purpose
          const res = await probe
            .http()
            .post('/api/v1/auth/recover/password/request')
            .send({ email: `${globalThis.e2ePrefix}_recover_nobody_${attempt}@sigma.test` })
          expect(res.status).toBe(202)
          expect(res.headers['x-ratelimit-limit']).toBe('5')
          expect(res.headers['x-ratelimit-remaining']).toBe(String(5 - attempt))
        }

        const blocked = await probe
          .http()
          .post('/api/v1/auth/recover/password/request')
          .send({ email: `${globalThis.e2ePrefix}_recover_nobody_6@sigma.test` })

        expectProblem(blocked, 429, ErrorCode.ERR_RATE_LIMITED)
        const retryAfter = blocked.headers['retry-after']
        expect(retryAfter).toMatch(/^\d+$/u)
        expect(Number(retryAfter)).toBeGreaterThanOrEqual(1)
        expect(Number(retryAfter)).toBeLessThanOrEqual(60)
      } finally {
        await probe.close()
      }
    })

    it('S17 SRS section 6 throttles the authenticated API at the 101st request within a minute with 429 ERR_RATE_LIMITED', async () => {
      const probe = await bootApp({
        suite: 'security-api-throttle',
        env: { RATE_LIMIT_DEFAULT_MAX: PRODUCTION_DEFAULT_MAX },
      })
      try {
        const session = await createCustomerSession(probe, {
          tag: 'sr-throttle',
          trust: TRUST_COMPONENTS.LOW,
        })
        for (let request = 1; request <= 100; request += 1) {
          // oxlint-disable-next-line no-await-in-loop -- sequential by definition of a per-minute budget
          await authedGet(probe, session, '/api/v1/accounts/me').expect(200)
        }

        const blocked = await authedGet(probe, session, '/api/v1/accounts/me')

        expectProblem(blocked, 429, ErrorCode.ERR_RATE_LIMITED)
        expect(blocked.headers['retry-after']).toMatch(/^\d+$/u)
      } finally {
        await probe.close()
      }
    })
  })
})
