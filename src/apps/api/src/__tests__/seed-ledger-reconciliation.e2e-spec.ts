import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connectTestDatabase } from './support/database.js'

import type { Client } from 'pg'

const SEED_SQL_URL = new URL('../../../../../docs/database/seed.sql', import.meta.url)

const ALICE_CURRENT = '550e8400-e29b-41d4-a716-446655440000'
const BOB_SAVINGS = '660e8400-e29b-41d4-a716-446655440001'

describe('seeded balances reconcile with the journal (DR-2, UR-3, SR-3.3)', () => {
  let client: Client

  beforeAll(async () => {
    // Seeds run as sigma_migrator_login (ADR 0003); assertions read as sigma_app_login.
    // Serialize concurrent seed runs across parallel E2E workers on an unseeded CI DB.
    const migrator = await connectTestDatabase('MIGRATOR_DATABASE_URL')
    try {
      await migrator.query('SELECT pg_advisory_lock(401001)')
      const seedSql = readFileSync(fileURLToPath(SEED_SQL_URL), 'utf8')
      // Twice: the seed is idempotent and must not post opening deposits again.
      await migrator.query(seedSql)
      await migrator.query(seedSql)
    } finally {
      await migrator.query('SELECT pg_advisory_unlock(401001)').catch(() => {})
      await migrator.end()
    }
    client = await connectTestDatabase()
  })

  afterAll(async () => {
    await client.end()
  })

  it('posts the seeded opening balances as journal history', async () => {
    const result = await client.query<{ account_id: string; balance: string; deposits: string }>(
      `SELECT a.account_id, a.balance, COUNT(lt.transaction_id)::text AS deposits
       FROM accounts_schema.accounts a
       LEFT JOIN ledger_schema.ledger_transactions lt
         ON lt.destination_account_id = a.account_id AND lt.transaction_type = 'DEPOSIT'
       WHERE a.account_id IN ($1, $2)
       GROUP BY a.account_id, a.balance
       ORDER BY a.account_id`,
      [ALICE_CURRENT, BOB_SAVINGS],
    )

    expect(result.rows).toEqual([
      { account_id: ALICE_CURRENT, balance: '1250.0000', deposits: '1' },
      { account_id: BOB_SAVINGS, balance: '500.0000', deposits: '1' },
    ])
  })

  it('reconciles every customer balance with Σ credits − Σ debits', async () => {
    const result = await client.query<{ account_id: string }>(
      `SELECT a.account_id
       FROM accounts_schema.accounts a
       LEFT JOIN ledger_schema.journal_entries je ON je.account_id = a.account_id
       GROUP BY a.account_id, a.balance
       HAVING a.balance <> COALESCE(
         SUM(CASE WHEN je.side = 'CREDIT' THEN je.amount ELSE -je.amount END), 0)`,
    )

    expect(result.rows).toEqual([])
  })

  it('balances every completed ledger transaction (Σ debits = Σ credits = amount + fee)', async () => {
    const result = await client.query<{ transaction_id: string }>(
      `SELECT lt.transaction_id
       FROM ledger_schema.ledger_transactions lt
       LEFT JOIN ledger_schema.journal_entries je ON je.transaction_id = lt.transaction_id
       WHERE lt.status IN ('COMPLETED', 'REVERSED')
       GROUP BY lt.transaction_id, lt.amount, lt.fee_amount
       HAVING COALESCE(SUM(je.amount) FILTER (WHERE je.side = 'DEBIT'), 0) <> lt.amount + lt.fee_amount
           OR COALESCE(SUM(je.amount) FILTER (WHERE je.side = 'CREDIT'), 0) <> lt.amount + lt.fee_amount`,
    )

    expect(result.rows).toEqual([])
  })

  it('nets the whole journal to zero across customer and internal accounts', async () => {
    const result = await client.query<{ net: string }>(
      `SELECT COALESCE(SUM(CASE WHEN side = 'CREDIT' THEN amount ELSE -amount END), 0)::numeric(19, 4)::text AS net
       FROM ledger_schema.journal_entries`,
    )

    expect(result.rows).toEqual([{ net: '0.0000' }])
  })
})
