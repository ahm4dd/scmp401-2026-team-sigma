import { Test } from '@nestjs/testing'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { DB_POOL_TOKEN } from '@/app/database/database.tokens.js'

import {
  INSUFFICIENT_PRIVILEGE,
  INTEGRITY_CONSTRAINT_VIOLATION,
  sqlStateFor,
  withRolledBackTransaction,
} from './support/pg-probe.js'

import type { TestingModule } from '@nestjs/testing'
import type { PoolClient } from 'pg'

/**
 * The complete set of columns sigma_app may UPDATE (#74, ADR 0003). Any column
 * not listed here — identifiers, ownership, amounts, payloads, timestamps of
 * record — is immutable for the runtime role. Tables absent from this map
 * (journal, audit, login logs, password history, risk evaluations, merchants,
 * idempotency keys) have no UPDATE at all.
 */
const EXPECTED_UPDATABLE_COLUMNS: Record<string, readonly string[]> = {
  'accounts_schema.account_daily_balances': ['closing_balance', 'min_daily_balance', 'recorded_at'],
  'accounts_schema.accounts': [
    'balance',
    'freeze_reason_code',
    'overdraft_limit',
    'status',
    'updated_at',
    'version',
  ],
  'audit_schema.outbox_events': ['next_retry_at', 'processed_at', 'retry_count', 'status'],
  'auth_schema.mfa_backup_codes': ['used_at'],
  'auth_schema.mfa_factors': ['is_active', 'verified_at'],
  'auth_schema.recovery_tokens': ['failed_attempts', 'used_at'],
  'auth_schema.sessions': ['last_active_at', 'revoked_at'],
  'auth_schema.users': [
    'auth_status',
    'failed_login_count',
    'failed_recovery_count',
    'first_failed_login_at',
    'kyc_id_encrypted',
    'kyc_verified',
    'locked_until',
    'mfa_enabled',
    'password_hash',
    'recovery_cooldown_until',
    'updated_at',
    'version',
  ],
  'ledger_schema.ledger_transactions': ['settled_at', 'status'],
  'ledger_schema.payment_holds': ['gateway_reference', 'settled_at', 'status'],
  'risk_schema.trust_profiles': [
    'consecutive_negative_cycles',
    'credit_score',
    'evaluated_at',
    'kyc_score',
    'last_evaluated_cycle',
    'loss_given_default',
    'overdraft_suspended',
    'penalty_flags',
    'probability_of_default',
    'risk_tier',
    'tenure_score',
    'trust_score',
    'updated_at',
    'version',
  ],
}

const APPLICATION_SCHEMAS = [
  'auth_schema',
  'risk_schema',
  'accounts_schema',
  'ledger_schema',
  'audit_schema',
]

interface Fixture {
  readonly userId: string
  readonly accountId: string
  readonly transactionId: string
  readonly paymentId: string
  readonly outboxId: string
}

/** Inserts one row per guarded table inside the caller's (rolled-back) transaction. */
async function insertFixture(client: PoolClient): Promise<Fixture> {
  const suffix = globalThis.crypto.randomUUID().slice(0, 8)
  const {
    rows: [user],
  } = await client.query<{ userId: string }>(
    `INSERT INTO auth_schema.users
       (email, full_name, phone_number, password_hash, role)
     VALUES ($1, 'E2E User', $2, '$2a$12$FqHFWMC0VLeAMF3aW8cehuDDn7RqtU1iiCpsGGsXXo9FEhijH/5B2', 'CUSTOMER')
     RETURNING user_id AS "userId"`,
    [
      `e2e-${suffix}@sigma.local`,
      'v1:5da57dd52cf57263ff7a1287:22bbdbecd64d4342b94ea2ba87e54311:438e6b60d7e0e18e39ecfc',
    ],
  )
  const {
    rows: [account],
  } = await client.query<{ accountId: string }>(
    `INSERT INTO accounts_schema.accounts (account_number, user_id, account_type, overdraft_limit)
     VALUES ($1, $2, 'CURRENT', '500.0000')
     RETURNING account_id AS "accountId"`,
    [`E2E-${suffix}`, user?.userId],
  )
  const {
    rows: [merchant],
  } = await client.query<{ merchantId: string }>(
    `INSERT INTO ledger_schema.merchants (merchant_code, name, category)
     VALUES ($1, 'E2E Merchant', 'UTILITY')
     RETURNING merchant_id AS "merchantId"`,
    [`E2E-${suffix}`],
  )
  const {
    rows: [transaction],
  } = await client.query<{ transactionId: string }>(
    `INSERT INTO ledger_schema.ledger_transactions
       (source_account_id, merchant_id, transaction_type, status, amount, reference_note)
     VALUES ($1, $2, 'PAYMENT', 'PENDING_SETTLEMENT', '25.0000', $3)
     RETURNING transaction_id AS "transactionId"`,
    [account?.accountId, merchant?.merchantId, globalThis.e2ePrefix],
  )
  const {
    rows: [hold],
  } = await client.query<{ paymentId: string }>(
    `INSERT INTO ledger_schema.payment_holds
       (transaction_id, source_account_id, merchant_id, invoice_reference, amount, status)
     VALUES ($1, $2, $3, $4, '25.0000', 'PENDING_SETTLEMENT')
     RETURNING payment_id AS "paymentId"`,
    [transaction?.transactionId, account?.accountId, merchant?.merchantId, `INV-${suffix}`],
  )
  const {
    rows: [outbox],
  } = await client.query<{ outboxId: string }>(
    `INSERT INTO audit_schema.outbox_events (event_id, aggregate_type, aggregate_id, event_type, payload)
     VALUES ($1, 'account', $2, 'payment.pending', $3)
     RETURNING outbox_id AS "outboxId"`,
    [
      globalThis.crypto.randomUUID(),
      account?.accountId,
      JSON.stringify({ amount: '25.0000', requestId: globalThis.e2ePrefix }),
    ],
  )

  if (!user || !account || !transaction || !hold || !outbox) {
    throw new Error('Fixture insert returned no row.')
  }
  return {
    userId: user.userId,
    accountId: account.accountId,
    transactionId: transaction.transactionId,
    paymentId: hold.paymentId,
    outboxId: outbox.outboxId,
  }
}

/** Immutable columns probed against both the grants and the triggers. */
const IMMUTABLE_COLUMN_UPDATES = [
  {
    target: 'ledger_transactions.amount',
    sql: `UPDATE ledger_schema.ledger_transactions SET amount = '1.0000' WHERE transaction_id = $1`,
    key: 'transactionId',
  },
  {
    target: 'ledger_transactions.fee_amount',
    sql: `UPDATE ledger_schema.ledger_transactions SET fee_amount = '9.0000' WHERE transaction_id = $1`,
    key: 'transactionId',
  },
  {
    target: 'ledger_transactions.source_account_id',
    sql: `UPDATE ledger_schema.ledger_transactions SET source_account_id = gen_random_uuid() WHERE transaction_id = $1`,
    key: 'transactionId',
  },
  {
    target: 'ledger_transactions.reversed_transaction_id',
    sql: `UPDATE ledger_schema.ledger_transactions SET reversed_transaction_id = gen_random_uuid() WHERE transaction_id = $1`,
    key: 'transactionId',
  },
  {
    target: 'accounts.user_id',
    sql: 'UPDATE accounts_schema.accounts SET user_id = gen_random_uuid() WHERE account_id = $1',
    key: 'accountId',
  },
  {
    target: 'accounts.account_number',
    sql: `UPDATE accounts_schema.accounts SET account_number = 'E2E-STOLEN' WHERE account_id = $1`,
    key: 'accountId',
  },
  {
    target: 'accounts.account_type',
    sql: `UPDATE accounts_schema.accounts SET account_type = 'SAVINGS', overdraft_limit = '0.0000', min_balance_floor = '100.0000', balance = '100.0000' WHERE account_id = $1`,
    key: 'accountId',
  },
  {
    target: 'outbox_events.payload',
    sql: `UPDATE audit_schema.outbox_events SET payload = '{}' WHERE outbox_id = $1`,
    key: 'outboxId',
  },
  {
    target: 'outbox_events.event_type',
    sql: `UPDATE audit_schema.outbox_events SET event_type = 'payment.settled' WHERE outbox_id = $1`,
    key: 'outboxId',
  },
  {
    target: 'payment_holds.amount',
    sql: `UPDATE ledger_schema.payment_holds SET amount = '1.0000' WHERE payment_id = $1`,
    key: 'paymentId',
  },
] as const

describe('sigma_app column-level update grants and immutable columns (ADR 0003, DR-2, DR-4)', () => {
  let moduleRef: TestingModule
  let appPool: Pool
  let migratorPool: Pool

  beforeAll(async () => {
    const migratorUrl = process.env['MIGRATOR_DATABASE_URL']
    if (!migratorUrl) {
      throw new Error('MIGRATOR_DATABASE_URL must be set to verify the owner-level triggers.')
    }
    migratorPool = new Pool({ connectionString: migratorUrl, max: 1 })

    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
    await moduleRef.init()
    const configuredPool = moduleRef.get<Pool | null>(DB_POOL_TOKEN)
    if (!configuredPool) {
      throw new Error('DATABASE_URL must point at the API login role to run this suite.')
    }
    appPool = configuredPool
  })

  afterAll(async () => {
    await migratorPool?.end()
    if (moduleRef) {
      await moduleRef.close()
    }
  })

  it('grants UPDATE only on the documented mutable columns, never table-wide', async () => {
    const { rows } = await appPool.query<{ table: string; columns: string[] }>(
      `SELECT n.nspname || '.' || c.relname AS "table",
              array_agg(a.attname::text ORDER BY a.attname) AS columns
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE n.nspname = ANY($1::text[])
          AND c.relkind IN ('r', 'p', 'v')
          AND has_column_privilege('sigma_app', c.oid, a.attnum, 'UPDATE')
        GROUP BY 1
        ORDER BY 1`,
      [APPLICATION_SCHEMAS],
    )
    const { rows: tableWide } = await appPool.query<{ table: string }>(
      `SELECT n.nspname || '.' || c.relname AS "table"
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY($1::text[])
          AND c.relkind IN ('r', 'p', 'v')
          AND has_table_privilege('sigma_app', c.oid, 'UPDATE')`,
      [APPLICATION_SCHEMAS],
    )

    expect(Object.fromEntries(rows.map((row) => [row.table, row.columns]))).toEqual(
      EXPECTED_UPDATABLE_COLUMNS,
    )
    expect(tableWide).toEqual([])
  })

  it('grants DELETE only on expired-key cleanup of idempotency_keys', async () => {
    const { rows } = await appPool.query<{ table: string }>(
      `SELECT n.nspname || '.' || c.relname AS "table"
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = ANY($1::text[])
          AND c.relkind IN ('r', 'p', 'v')
          AND has_table_privilege('sigma_app', c.oid, 'DELETE')
        ORDER BY 1`,
      [APPLICATION_SCHEMAS],
    )

    expect(rows.map((row) => row.table)).toEqual(['ledger_schema.idempotency_keys'])
  })

  it.each(IMMUTABLE_COLUMN_UPDATES)(
    'rejects $target as sigma_app with 42501',
    async ({ sql, key }) => {
      const state = await withRolledBackTransaction(appPool, async (client) => {
        const fixture = await insertFixture(client)
        return sqlStateFor(client, sql, [fixture[key]])
      })

      expect(state).toBe(INSUFFICIENT_PRIVILEGE)
    },
  )

  it.each([
    ['merchants.fee_amount', `UPDATE ledger_schema.merchants SET fee_amount = '99.0000'`],
    [
      'idempotency_keys.response_body',
      `UPDATE ledger_schema.idempotency_keys SET response_body = '{}'`,
    ],
    ['users.role', `UPDATE auth_schema.users SET role = 'ADMIN_AUDITOR'`],
    ['users.email', `UPDATE auth_schema.users SET email = 'attacker@sigma.local'`],
    ['sessions.jti', 'UPDATE auth_schema.sessions SET jti = gen_random_uuid()'],
    [
      'mfa_factors.mfa_secret_encrypted',
      `UPDATE auth_schema.mfa_factors SET mfa_secret_encrypted = 'x'`,
    ],
    ['trust_profiles.user_id', 'UPDATE risk_schema.trust_profiles SET user_id = gen_random_uuid()'],
  ])('rejects %s as sigma_app with 42501', async (_target, sql) => {
    const state = await withRolledBackTransaction(appPool, (client) => sqlStateFor(client, sql))

    expect(state).toBe(INSUFFICIENT_PRIVILEGE)
  })

  it('still lets sigma_app run the SRS status transitions', async () => {
    const result = await withRolledBackTransaction(appPool, async (client) => {
      const fixture = await insertFixture(client)

      // SR-3.5: the hold settles; the ledger transaction completes.
      const hold = await client.query(
        `UPDATE ledger_schema.payment_holds
            SET status = 'COMPLETED', gateway_reference = 'GW-E2E', settled_at = now()
          WHERE payment_id = $1 AND status = 'PENDING_SETTLEMENT'`,
        [fixture.paymentId],
      )
      const transaction = await client.query(
        `UPDATE ledger_schema.ledger_transactions
            SET status = 'COMPLETED', settled_at = now()
          WHERE transaction_id = $1 AND status = 'PENDING_SETTLEMENT'`,
        [fixture.transactionId],
      )
      // SR-3.2 balance mutation plus SR-2.4 overdraft suspension (L_max -> 0), versioned.
      const credit = await client.query(
        `UPDATE accounts_schema.accounts
            SET balance = balance + '75.0000', overdraft_limit = '0.0000',
                version = version + 1, updated_at = now()
          WHERE account_id = $1 AND version = 1`,
        [fixture.accountId],
      )
      // SR-4.4: freeze with a mandatory reason code.
      const freeze = await client.query(
        `UPDATE accounts_schema.accounts
            SET status = 'FROZEN', freeze_reason_code = 'FRAUD_REVIEW',
                version = version + 1, updated_at = now()
          WHERE account_id = $1 AND version = 2`,
        [fixture.accountId],
      )
      // ADR 0005: the worker retries, then marks the event processed.
      const retry = await client.query(
        `UPDATE audit_schema.outbox_events
            SET retry_count = retry_count + 1, next_retry_at = now() + interval '30 seconds'
          WHERE outbox_id = $1 AND status = 'PENDING'`,
        [fixture.outboxId],
      )
      const processed = await client.query(
        `UPDATE audit_schema.outbox_events
            SET status = 'PROCESSED', processed_at = now()
          WHERE outbox_id = $1 AND status = 'PENDING'`,
        [fixture.outboxId],
      )
      // UC-08 (F26): per-user failed recovery counter increments cleanly via column-level grant.
      const recoveryCounter = await client.query(
        `UPDATE auth_schema.users
            SET failed_recovery_count = failed_recovery_count + 1, updated_at = now()
          WHERE user_id = $1`,
        [fixture.userId],
      )
      const {
        rows: [account],
      } = await client.query<{ balance: string; status: string; version: number }>(
        'SELECT balance, status, version FROM accounts_schema.accounts WHERE account_id = $1',
        [fixture.accountId],
      )

      return {
        rowCounts: [hold, transaction, credit, freeze, retry, processed, recoveryCounter].map(
          (r) => r.rowCount,
        ),
        account,
      }
    })

    expect(result).toEqual({
      rowCounts: [1, 1, 1, 1, 1, 1, 1],
      account: { balance: '75.0000', status: 'FROZEN', version: 3 },
    })
  })

  it.each(IMMUTABLE_COLUMN_UPDATES)(
    'rejects $target even for the schema owner, through the immutable-column trigger',
    async ({ sql, key }) => {
      const state = await withRolledBackTransaction(migratorPool, async (client) => {
        const fixture = await insertFixture(client)
        return sqlStateFor(client, sql, [fixture[key]])
      })

      expect(state).toBe(INTEGRITY_CONSTRAINT_VIOLATION)
    },
  )

  it('lets the owner change mutable columns past the trigger', async () => {
    const rowCount = await withRolledBackTransaction(migratorPool, async (client) => {
      const fixture = await insertFixture(client)
      const { rowCount: updated } = await client.query(
        `UPDATE ledger_schema.ledger_transactions SET status = 'FAILED' WHERE transaction_id = $1`,
        [fixture.transactionId],
      )
      return updated
    })

    expect(rowCount).toBe(1)
  })

  it('rejects updates to append-only el_nrp_snapshots even for the schema owner (#103 H5)', async () => {
    const state = await withRolledBackTransaction(migratorPool, async (client) => {
      const fixture = await insertFixture(client)
      const riskProfileId = globalThis.crypto.randomUUID()
      const snapshotId = globalThis.crypto.randomUUID()
      await client.query(
        `INSERT INTO risk_schema.trust_profiles
           (risk_profile_id, user_id, trust_score, risk_tier, kyc_score, credit_score, tenure_score,
            penalty_flags, probability_of_default, loss_given_default)
         VALUES ($1, $2, 80, 'LOW', 35, 30, 15, 0, '0.0200', '0.7500')`,
        [riskProfileId, fixture.userId],
      )
      await client.query(
        `INSERT INTO risk_schema.el_nrp_snapshots
           (snapshot_id, risk_profile_id, user_id, account_id, billing_cycle, probability_of_default,
            exposure_at_default, loss_given_default, expected_loss, gross_profit, net_risk_adjusted_profit,
            trust_score, risk_tier, consecutive_negative_cycles)
         VALUES ($1, $2, $3, $4, '2026-12', '0.0200', '100.0000', '0.7500', '1.5000', '10.0000', '8.5000', 80, 'LOW', 0)`,
        [snapshotId, riskProfileId, fixture.userId, fixture.accountId],
      )
      return sqlStateFor(
        client,
        `UPDATE risk_schema.el_nrp_snapshots SET expected_loss = '0.0000' WHERE snapshot_id = $1`,
        [snapshotId],
      )
    })

    expect(state).toBe(INTEGRITY_CONSTRAINT_VIOLATION)
  })
})
