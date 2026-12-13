import { expect } from 'vitest'

import { AUDIT_CHAIN_GENESIS_PREV_HASH } from '@/modules/outbox/infrastructure/audit-hash-chain.js'

import type { Pool } from 'pg'
import type { Response } from 'supertest'

const VALIDATION_FAILED = 'ERR_VALIDATION_FAILED'

/** Narrows a supertest body (typed `any`) to a plain object so callers never touch `any`. */
export function responseBody(res: Response): Record<string, unknown> {
  const body: unknown = res.body
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new TypeError(`Expected a JSON object body, got status ${res.status}.`)
  }
  return Object.fromEntries(Object.entries(body))
}

export function stringField(body: Record<string, unknown>, key: string): string {
  const value = body[key]
  if (typeof value !== 'string') {
    throw new TypeError(`Expected string field "${key}".`)
  }
  return value
}

/**
 * Submitted values must not reappear in `detail` or in any `errors[].detail`. Generated fields
 * (`requestId`, `instance`, `timestamp`) are random and may contain any short substring by chance.
 */
export function expectNeverEchoes(body: Record<string, unknown>, raws: readonly string[]): void {
  const errors = body['errors']
  const details = [
    stringField(body, 'detail'),
    ...(Array.isArray(errors)
      ? errors.map((item: unknown) =>
          typeof item === 'object' && item !== null && 'detail' in item ? String(item.detail) : '',
        )
      : []),
  ]
  for (const raw of raws) {
    for (const detail of details) {
      expect(detail).not.toContain(raw)
    }
  }
}

export interface ProblemExpectation {
  /** Raw submitted values that must never be echoed in `detail` (RFC 9457, Rule 02). */
  readonly neverEchoes?: readonly string[]
}

/**
 * Every 4xx/5xx is RFC 9457: `application/problem+json`, `Cache-Control: no-store`, an
 * `errorCode` from the catalog with a matching `type` URI and `status`, and a `requestId`
 * equal to `X-Request-Id`. `errors[]` appears for `ERR_VALIDATION_FAILED` only.
 */
export function expectProblem(
  res: Response,
  status: number,
  errorCode: string,
  expectation: ProblemExpectation = {},
): Record<string, unknown> {
  expect(res.status).toBe(status)
  expect(res.headers['content-type']).toContain('application/problem+json')
  expect(res.headers['cache-control']).toBe('no-store')
  const body = responseBody(res)
  expect(body['status']).toBe(status)
  expect(body['errorCode']).toBe(errorCode)
  expect(body['type']).toBe(`https://bank.sigma.local/problems/${errorCode}`)
  const requestId = res.headers['x-request-id']
  expect(typeof requestId).toBe('string')
  expect(body['requestId']).toBe(requestId)
  if (errorCode === VALIDATION_FAILED) {
    expect(Array.isArray(body['errors'])).toBe(true)
  } else {
    expect(body['errors']).toBeUndefined()
  }
  expectNeverEchoes(body, expectation.neverEchoes ?? [])
  return body
}

interface LegRow {
  readonly transaction_id: string
  readonly debits: string
  readonly credits: string
}

interface BalanceRow {
  readonly account_id: string
  readonly balance: string
  readonly journal_balance: string
}

/**
 * DR-2 / ADR 0012. For every ledger transaction touching these accounts, `sum(DEBIT)` equals
 * `sum(CREDIT)` (customer and GL legs together), and each account satisfies
 * `balance = sum(CREDIT) - sum(DEBIT)`. Amounts are compared as exact `numeric(19,4)` strings.
 */
export async function expectLedgerConserved(
  pool: Pool,
  accountIds: readonly string[],
): Promise<void> {
  const legs = await pool.query<LegRow>(
    `SELECT j.transaction_id::text AS transaction_id,
            COALESCE(SUM(j.amount) FILTER (WHERE j.side = 'DEBIT'), 0)::numeric(19,4)::text AS debits,
            COALESCE(SUM(j.amount) FILTER (WHERE j.side = 'CREDIT'), 0)::numeric(19,4)::text AS credits
       FROM ledger_schema.journal_entries j
      WHERE j.transaction_id IN (
              SELECT transaction_id FROM ledger_schema.journal_entries WHERE account_id = ANY($1::uuid[])
            )
      GROUP BY j.transaction_id`,
    [accountIds],
  )
  for (const row of legs.rows) {
    expect(row.debits, `transaction ${row.transaction_id}: debits = credits`).toBe(row.credits)
  }

  const balances = await pool.query<BalanceRow>(
    `SELECT a.account_id::text AS account_id,
            a.balance::text AS balance,
            (COALESCE(SUM(j.amount) FILTER (WHERE j.side = 'CREDIT'), 0)
             - COALESCE(SUM(j.amount) FILTER (WHERE j.side = 'DEBIT'), 0))::numeric(19,4)::text
              AS journal_balance
       FROM accounts_schema.accounts a
       LEFT JOIN ledger_schema.journal_entries j ON j.account_id = a.account_id
      WHERE a.account_id = ANY($1::uuid[])
      GROUP BY a.account_id, a.balance`,
    [accountIds],
  )
  expect(balances.rows).toHaveLength(accountIds.length)
  for (const row of balances.rows) {
    expect(row.balance, `account ${row.account_id}: balance = credits - debits`).toBe(
      row.journal_balance,
    )
  }
}

export interface AccountSnapshot {
  readonly balance: string
  readonly version: number
  readonly journalRows: number
  readonly ledgerTransactions: number
  readonly idempotencyRows: number
  readonly successOutboxEvents: number
}

interface SnapshotRow {
  readonly balance: string
  readonly version: number
  readonly journal_rows: string
  readonly ledger_transactions: string
  readonly idempotency_rows: string
  readonly success_outbox_events: string
}

/** Everything a failed financial request must leave untouched (Rule 06, error rule 1). */
export async function snapshotAccount(
  pool: Pool,
  accountId: string,
  actorUserId: string,
): Promise<AccountSnapshot> {
  const result = await pool.query<SnapshotRow>(
    `SELECT a.balance::text AS balance,
            a.version AS version,
            (SELECT count(*) FROM ledger_schema.journal_entries WHERE account_id = a.account_id)::text
              AS journal_rows,
            (SELECT count(*) FROM ledger_schema.ledger_transactions
              WHERE source_account_id = a.account_id OR destination_account_id = a.account_id)::text
              AS ledger_transactions,
            (SELECT count(*) FROM ledger_schema.idempotency_keys WHERE user_id = $2)::text
              AS idempotency_rows,
            (SELECT count(*) FROM audit_schema.outbox_events
              WHERE payload->'audit'->>'accountId' = a.account_id::text
                AND payload->'audit'->>'outcome' = 'SUCCESS')::text AS success_outbox_events
       FROM accounts_schema.accounts a
      WHERE a.account_id = $1`,
    [accountId, actorUserId],
  )
  const row = result.rows[0]
  if (row === undefined) {
    throw new Error(`Account ${accountId} does not exist.`)
  }
  return {
    balance: row.balance,
    version: row.version,
    journalRows: Number(row.journal_rows),
    ledgerTransactions: Number(row.ledger_transactions),
    idempotencyRows: Number(row.idempotency_rows),
    successOutboxEvents: Number(row.success_outbox_events),
  }
}

/** After a rejected request: same balance and version, zero new journal, tx, key or success rows. */
export async function expectNoSideEffects(
  pool: Pool,
  accountId: string,
  actorUserId: string,
  before: AccountSnapshot,
): Promise<void> {
  expect(await snapshotAccount(pool, accountId, actorUserId)).toEqual(before)
}

export interface OutboxExpectation {
  /** Exact event type from the outbox mappers (`ACCOUNTS_OUTBOX_EVENT_TYPE` and siblings). */
  readonly eventType: string
  readonly accountId: string
  readonly outcome: 'SUCCESS' | 'FAILURE'
  readonly reasonCode?: string | null
  /** Exact number of matching rows; defaults to 1. */
  readonly count?: number
}

export interface OutboxRow {
  readonly event_id: string
  readonly event_type: string
  readonly payload: Record<string, unknown>
}

/**
 * Asserts the audit outbox rows for one account and event type (DR-4). Success events are
 * written in the financial transaction; failure events in a separate one after the rollback,
 * so both are committed before the HTTP response returns.
 */
export async function expectOutboxEvent(
  pool: Pool,
  expectation: OutboxExpectation,
): Promise<readonly OutboxRow[]> {
  const result = await pool.query<OutboxRow>(
    `SELECT event_id::text AS event_id, event_type, payload
       FROM audit_schema.outbox_events
      WHERE event_type = $1
        AND payload->'audit'->>'accountId' = $2
        AND payload->'audit'->>'outcome' = $3
        AND ($4::text IS NULL OR payload->'audit'->>'reasonCode' = $4)
      ORDER BY seq_no`,
    [
      expectation.eventType,
      expectation.accountId,
      expectation.outcome,
      expectation.reasonCode ?? null,
    ],
  )
  expect(result.rows).toHaveLength(expectation.count ?? 1)
  return result.rows
}

export async function readBalance(pool: Pool, accountId: string): Promise<string> {
  const result = await pool.query<{ balance: string }>(
    'SELECT balance::text AS balance FROM accounts_schema.accounts WHERE account_id = $1',
    [accountId],
  )
  const row = result.rows[0]
  if (row === undefined) {
    throw new Error(`Account ${accountId} does not exist.`)
  }
  return row.balance
}

export interface LedgerLeg {
  readonly side: 'DEBIT' | 'CREDIT'
  readonly amount: string
  /** Customer account id, or the GL code (e.g. `CASH_CLEARING`) for a bank-side leg. */
  readonly target: string
}

interface TransactionRow {
  readonly transaction_id: string
  readonly transaction_type: string
  readonly status: string
  readonly amount: string
  readonly fee_amount: string
}

export interface LedgerTransactionView {
  readonly transactionId: string
  readonly transactionType: string
  readonly status: string
  readonly amount: string
  readonly feeAmount: string
  readonly legs: readonly LedgerLeg[]
}

/** Ledger transactions that touch an account, with their journal legs, oldest first. */
export async function ledgerTransactionsFor(
  pool: Pool,
  accountId: string,
): Promise<readonly LedgerTransactionView[]> {
  const transactions = await pool.query<TransactionRow>(
    `SELECT transaction_id::text AS transaction_id, transaction_type::text AS transaction_type,
            status::text AS status, amount::text AS amount, fee_amount::text AS fee_amount
       FROM ledger_schema.ledger_transactions
      WHERE source_account_id = $1 OR destination_account_id = $1
      ORDER BY created_at, transaction_id`,
    [accountId],
  )
  const views: LedgerTransactionView[] = []
  for (const tx of transactions.rows) {
    // oxlint-disable-next-line no-await-in-loop -- few rows; keeps the oldest-first order
    const legs = await pool.query<{ side: 'DEBIT' | 'CREDIT'; amount: string; target: string }>(
      `SELECT j.side::text AS side, j.amount::text AS amount,
              COALESCE(j.account_id::text, g.gl_code::text) AS target
         FROM ledger_schema.journal_entries j
         LEFT JOIN ledger_schema.gl_accounts g ON g.gl_account_id = j.gl_account_id
        WHERE j.transaction_id = $1
        ORDER BY j.side, j.amount`,
      [tx.transaction_id],
    )
    views.push({
      transactionId: tx.transaction_id,
      transactionType: tx.transaction_type,
      status: tx.status,
      amount: tx.amount,
      feeAmount: tx.fee_amount,
      legs: legs.rows,
    })
  }
  return views
}

/** The only element of a list; fails the test if there are zero or several. */
export function single<T>(items: readonly T[], what: string): T {
  const [first] = items
  if (items.length !== 1 || first === undefined) {
    throw new Error(`Expected exactly one ${what}, found ${items.length}.`)
  }
  return first
}

/** The first element of a list; fails the test if it is empty. */
export function head<T>(items: readonly T[], what: string): T {
  const [first] = items
  if (first === undefined) {
    throw new Error(`Expected at least one ${what}.`)
  }
  return first
}

/** `entry_hash` of the audit row just before `chainSeq`, or the genesis value for the first row. */
export async function previousAuditEntryHash(pool: Pool, chainSeq: string): Promise<string> {
  const result = await pool.query<{ entry_hash: string }>(
    `SELECT entry_hash FROM audit_schema.audit_logs AS al WHERE al.chain_seq < $1::bigint
      ORDER BY al.chain_seq DESC LIMIT 1`,
    [chainSeq],
  )
  return result.rows[0]?.entry_hash ?? AUDIT_CHAIN_GENESIS_PREV_HASH
}

export interface OutboxLookup {
  readonly eventType: string
  /** `outbox_events.aggregate_id`: a user, account, transfer, payment or risk profile id. */
  readonly aggregateId: string
  readonly outcome?: 'SUCCESS' | 'FAILURE'
  readonly reasonCode?: string
}

/** Outbox rows for one aggregate and event type, oldest first (DR-4). */
export async function outboxEventsFor(
  pool: Pool,
  lookup: OutboxLookup,
): Promise<readonly OutboxRow[]> {
  const result = await pool.query<OutboxRow>(
    `SELECT event_id::text AS event_id, event_type, payload
       FROM audit_schema.outbox_events
      WHERE event_type = $1 AND aggregate_id = $2
        AND ($3::text IS NULL OR payload->'audit'->>'outcome' = $3)
        AND ($4::text IS NULL OR payload->'audit'->>'reasonCode' = $4)
      ORDER BY seq_no`,
    [lookup.eventType, lookup.aggregateId, lookup.outcome ?? null, lookup.reasonCode ?? null],
  )
  return result.rows
}

/** Exact number of outbox rows for one aggregate and event type. */
export async function expectOutboxCount(
  pool: Pool,
  lookup: OutboxLookup,
  count: number,
): Promise<readonly OutboxRow[]> {
  const rows = await outboxEventsFor(pool, lookup)
  expect(rows, `${lookup.eventType} for ${lookup.aggregateId}`).toHaveLength(count)
  return rows
}

export interface AuditLogView {
  readonly event_id: string
  readonly action: string
  readonly outcome: string
  readonly reason_code: string | null
  readonly entry_hash: string
}

/** The hash-chained audit records the outbox worker wrote for these events (call after `drainOutbox`). */
export async function auditLogsForEvents(
  pool: Pool,
  eventIds: readonly string[],
): Promise<readonly AuditLogView[]> {
  const result = await pool.query<AuditLogView>(
    `SELECT event_id::text AS event_id, action, outcome::text AS outcome, reason_code, entry_hash
       FROM audit_schema.audit_logs WHERE event_id = ANY($1::uuid[]) ORDER BY chain_seq`,
    [eventIds],
  )
  return result.rows
}

export interface LoginLogView {
  readonly outcome: string
  readonly failure_reason: string | null
  readonly request_id: string
}

export async function loginLogsFor(pool: Pool, userId: string): Promise<readonly LoginLogView[]> {
  const result = await pool.query<LoginLogView>(
    `SELECT outcome::text AS outcome, failure_reason, request_id
       FROM audit_schema.login_logs WHERE user_id = $1 ORDER BY occurred_at, login_log_id`,
    [userId],
  )
  return result.rows
}

/** The `data` array of a `{ object: "list", data, ... }` response. */
export function listData(res: Response): readonly unknown[] {
  const data = responseBody(res)['data']
  if (!Array.isArray(data)) {
    throw new TypeError('Expected a list response with a data array.')
  }
  return data
}

/** supertest `.parse()` hook that keeps a binary (CSV, PDF) body as an exact `Buffer`. */
export function binaryParser(
  res: Response,
  callback: (error: Error | null, body: Buffer) => void,
): void {
  const chunks: Buffer[] = []
  res.on('data', (chunk: Buffer) => chunks.push(chunk))
  res.on('end', () => callback(null, Buffer.concat(chunks)))
  res.on('error', (error: Error) => callback(error, Buffer.alloc(0)))
}
