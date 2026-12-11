import { Test } from '@nestjs/testing'
import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { DB_POOL_TOKEN } from '@/app/database/database.tokens.js'
import { DatabaseRoleVerifier } from '@/app/database/runtime-role.js'

import {
  INSUFFICIENT_PRIVILEGE,
  sqlStateFor,
  withRolledBackTransaction,
} from './support/pg-probe.js'

import type { TestingModule } from '@nestjs/testing'

/** Append-only tables and one column each to aim an UPDATE at. */
const APPEND_ONLY_TABLES = [
  { table: 'ledger_schema.journal_entries', column: 'amount' },
  { table: 'audit_schema.audit_logs', column: 'entry_hash' },
  { table: 'audit_schema.login_logs', column: 'outcome' },
  { table: 'auth_schema.password_history', column: 'password_hash' },
  { table: 'risk_schema.risk_evaluations', column: 'trust_score' },
  { table: 'risk_schema.el_nrp_snapshots', column: 'expected_loss' },
] as const

describe('database runtime role least privilege (ADR 0003, DR-2, DR-4)', () => {
  let moduleRef: TestingModule
  let pool: Pool
  let migratorPool: Pool

  beforeAll(async () => {
    const migratorUrl = process.env['MIGRATOR_DATABASE_URL']
    if (!migratorUrl) {
      throw new Error('MIGRATOR_DATABASE_URL must be set to run reporting-view and schema probes.')
    }
    migratorPool = new Pool({ connectionString: migratorUrl, max: 1 })

    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
    await moduleRef.init()

    const configuredPool = moduleRef.get<Pool | null>(DB_POOL_TOKEN)
    if (!configuredPool) {
      throw new Error('DATABASE_URL must point at the API login role to run this suite.')
    }
    pool = configuredPool
  })

  afterAll(async () => {
    await migratorPool?.end()
    if (moduleRef) {
      await moduleRef.close()
    }
  })

  it('connects as a non-superuser login role with no elevated attributes', async () => {
    const { rows } = await pool.query<{
      sessionUser: string
      currentUser: string
      rolsuper: boolean
      rolcreaterole: boolean
      rolcreatedb: boolean
      rolreplication: boolean
      rolbypassrls: boolean
    }>(
      `SELECT session_user AS "sessionUser", current_user AS "currentUser",
              r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls
         FROM pg_roles r
        WHERE r.rolname = session_user`,
    )

    expect(rows).toEqual([
      {
        sessionUser: 'sigma_app_login',
        currentUser: 'sigma_app_login',
        rolsuper: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
        rolbypassrls: false,
      },
    ])
  })

  it('is a member of sigma_app only, directly or transitively', async () => {
    const { rows } = await pool.query<{ rolname: string }>(
      `SELECT r.rolname
         FROM pg_roles r
        WHERE r.rolname <> session_user
          AND pg_has_role(session_user, r.oid, 'MEMBER')
        ORDER BY r.rolname`,
    )

    expect(rows.map((row) => row.rolname)).toEqual(['sigma_app'])
  })

  it('verifies sigma_app_login and rejects sigma_migrator_login via DatabaseRoleVerifier (H1)', async () => {
    const appVerifier = new DatabaseRoleVerifier(pool, {
      nodeEnv: 'production',
      maxStartupAttempts: 1,
    })
    await expect(appVerifier.verifyOnStartup()).resolves.toBe('verified')

    const migratorVerifier = new DatabaseRoleVerifier(migratorPool, {
      nodeEnv: 'production',
      maxStartupAttempts: 1,
    })
    await expect(migratorVerifier.verifyOnStartup()).rejects.toThrowError(/ADR 0003/u)
  })

  it.each(APPEND_ONLY_TABLES)(
    'rejects UPDATE, DELETE, and TRUNCATE on $table with 42501',
    async ({ table, column }) => {
      const states = await withRolledBackTransaction(pool, async (client) => ({
        update: await sqlStateFor(client, `UPDATE ${table} SET ${column} = ${column}`),
        delete: await sqlStateFor(client, `DELETE FROM ${table}`),
        truncate: await sqlStateFor(client, `TRUNCATE ${table}`),
      }))

      expect(states).toEqual({
        update: INSUFFICIENT_PRIVILEGE,
        delete: INSUFFICIENT_PRIVILEGE,
        truncate: INSUFFICIENT_PRIVILEGE,
      })
    },
  )

  it('cannot run DDL or disable the DR-2 zero-sum trigger', async () => {
    const states = await withRolledBackTransaction(pool, async (client) => ({
      createTable: await sqlStateFor(
        client,
        'CREATE TABLE ledger_schema.e2e_privilege_probe (probe_id integer)',
      ),
      disableTrigger: await sqlStateFor(
        client,
        'ALTER TABLE ledger_schema.journal_entries DISABLE TRIGGER trg_journal_entries_zero_sum',
      ),
      createSchema: await sqlStateFor(client, 'CREATE SCHEMA e2e_privilege_probe'),
    }))

    expect(states).toEqual({
      createTable: INSUFFICIENT_PRIVILEGE,
      disableTrigger: INSUFFICIENT_PRIVILEGE,
      createSchema: INSUFFICIENT_PRIVILEGE,
    })
  })

  it('gives tables created by later migrations SELECT-only defaults for sigma_app', async () => {
    const { rows } = await pool.query<{ objectType: string; privileges: string[] }>(
      `SELECT d.defaclobjtype::text AS "objectType",
              array_agg(DISTINCT a.privilege_type ORDER BY a.privilege_type) AS privileges
         FROM pg_default_acl d
         CROSS JOIN LATERAL aclexplode(d.defaclacl) a
        WHERE d.defaclrole = 'sigma_migrator'::regrole
          AND d.defaclnamespace <> 0
          AND a.grantee = 'sigma_app'::regrole
        GROUP BY d.defaclobjtype
        ORDER BY d.defaclobjtype`,
    )

    expect(rows).toEqual([
      { objectType: 'S', privileges: ['SELECT', 'USAGE'] },
      { objectType: 'r', privileges: ['SELECT'] },
    ])
  })

  it('places v_financial_summary in ledger_schema with sigma_reporting-only SELECT (F24)', async () => {
    const { rows: views } = await pool.query<{ viewName: string }>(
      `SELECT n.nspname || '.' || c.relname AS "viewName"
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('auth_schema', 'risk_schema', 'accounts_schema', 'ledger_schema', 'audit_schema')
          AND c.relkind = 'v'
        ORDER BY 1`,
    )

    expect(views.map((row) => row.viewName)).toEqual([
      'audit_schema.v_security_audit',
      'ledger_schema.v_financial_summary',
      'risk_schema.v_risk_exposure',
    ])

    const { rows: grants } = await pool.query<{
      viewName: string
      reportingCanSelect: boolean
      appCanSelect: boolean
    }>(
      `SELECT v.name AS "viewName",
              has_table_privilege('sigma_reporting', v.name, 'SELECT') AS "reportingCanSelect",
              has_table_privilege('sigma_app', v.name, 'SELECT') AS "appCanSelect"
         FROM (
           VALUES
             ('audit_schema.v_security_audit'),
             ('ledger_schema.v_financial_summary'),
             ('risk_schema.v_risk_exposure')
         ) AS v(name)
        ORDER BY 1`,
    )

    expect(grants).toEqual([
      { viewName: 'audit_schema.v_security_audit', reportingCanSelect: true, appCanSelect: false },
      {
        viewName: 'ledger_schema.v_financial_summary',
        reportingCanSelect: true,
        appCanSelect: false,
      },
      { viewName: 'risk_schema.v_risk_exposure', reportingCanSelect: true, appCanSelect: false },
    ])

    const { rows: schemaUsage } = await pool.query<{ schema: string; canUse: boolean }>(
      `SELECT s.name AS schema,
              has_schema_privilege('sigma_reporting', s.name, 'USAGE') AS "canUse"
         FROM (
           VALUES ('accounts_schema'), ('audit_schema'), ('auth_schema'), ('ledger_schema'), ('risk_schema')
         ) AS s(name)
        ORDER BY 1`,
    )

    expect(schemaUsage).toEqual([
      { schema: 'accounts_schema', canUse: false },
      { schema: 'audit_schema', canUse: true },
      { schema: 'auth_schema', canUse: false },
      { schema: 'ledger_schema', canUse: true },
      { schema: 'risk_schema', canUse: true },
    ])
  })

  it('aggregates v_risk_exposure to one row per customer without double-counting multi-account customers (F24)', async () => {
    const rows = await withRolledBackTransaction(migratorPool, async (client) => {
      const userId = globalThis.crypto.randomUUID()
      const riskProfileId = globalThis.crypto.randomUUID()
      const currentAccountId = globalThis.crypto.randomUUID()
      const savingsAccountId = globalThis.crypto.randomUUID()
      const suffix = userId.slice(0, 8)

      await client.query(
        `INSERT INTO auth_schema.users
           (user_id, email, full_name, phone_number, password_hash, role)
         VALUES ($1, $2, 'Multi Account Customer', $3, '$2a$12$FqHFWMC0VLeAMF3aW8cehuDDn7RqtU1iiCpsGGsXXo9FEhijH/5B2', 'CUSTOMER')`,
        [
          userId,
          `e2e-view-${suffix}@sigma.local`,
          'v1:5da57dd52cf57263ff7a1287:22bbdbecd64d4342b94ea2ba87e54311:438e6b60d7e0e18e39ecfc',
        ],
      )
      await client.query(
        `INSERT INTO risk_schema.trust_profiles
           (risk_profile_id, user_id, trust_score, risk_tier, kyc_score, credit_score, tenure_score,
            penalty_flags, probability_of_default, loss_given_default, last_evaluated_cycle)
         VALUES ($1, $2, 82, 'LOW', 35, 30, 17, 0, '0.0200', '0.7500', '2026-12')`,
        [riskProfileId, userId],
      )
      await client.query(
        `INSERT INTO accounts_schema.accounts
           (account_id, account_number, user_id, account_type, status, balance, overdraft_limit, min_balance_floor)
         VALUES
           ($1, $2, $3, 'CURRENT', 'ACTIVE', '300.0000', '500.0000', '0.0000'),
           ($4, $5, $3, 'SAVINGS', 'ACTIVE', '700.0000', '0.0000', '100.0000')`,
        [currentAccountId, `E2E-C-${suffix}`, userId, savingsAccountId, `E2E-S-${suffix}`],
      )
      await client.query(
        `INSERT INTO risk_schema.el_nrp_snapshots
           (risk_profile_id, user_id, account_id, billing_cycle, probability_of_default,
            exposure_at_default, loss_given_default, expected_loss, gross_profit, net_risk_adjusted_profit,
            trust_score, risk_tier, consecutive_negative_cycles)
         VALUES
           ($1, $2, $3, '2026-12', '0.0200', '100.0000', '0.7500', '1.5000', '12.0000', '10.5000', 82, 'LOW', 0),
           ($1, $2, $4, '2026-12', '0.0200', '0.0000', '0.7500', '0.0000', '8.0000', '8.0000', 82, 'LOW', 0)`,
        [riskProfileId, userId, currentAccountId, savingsAccountId],
      )

      const result = await client.query<{
        user_id: string
        risk_tier: string
        account_count: string
        active_account_count: string
        total_balance: string
        total_overdraft_limit: string
        billing_cycle: string
        total_exposure_at_default: string
        total_expected_loss: string
        total_gross_profit: string
        total_net_risk_adjusted_profit: string
      }>(
        `SELECT user_id, risk_tier, account_count::text, active_account_count::text,
                total_balance::text, total_overdraft_limit::text, billing_cycle,
                total_exposure_at_default::text, total_expected_loss::text,
                total_gross_profit::text, total_net_risk_adjusted_profit::text
           FROM risk_schema.v_risk_exposure
          WHERE user_id = $1`,
        [userId],
      )
      return result.rows
    })

    expect(rows).toEqual([
      {
        user_id: expect.any(String),
        risk_tier: 'LOW',
        account_count: '2',
        active_account_count: '2',
        total_balance: '1000.0000',
        total_overdraft_limit: '500.0000',
        billing_cycle: '2026-12',
        total_exposure_at_default: '100.0000',
        total_expected_loss: '1.5000',
        total_gross_profit: '20.0000',
        total_net_risk_adjusted_profit: '18.5000',
      },
    ])
  })

  it('excludes FROZEN and CLOSED accounts from v_risk_exposure.total_overdraft_limit (#103 M7)', async () => {
    const row = await withRolledBackTransaction(migratorPool, async (client) => {
      const userId = globalThis.crypto.randomUUID()
      const riskProfileId = globalThis.crypto.randomUUID()
      const suffix = userId.slice(0, 8)

      await client.query(
        `INSERT INTO auth_schema.users
           (user_id, email, full_name, phone_number, password_hash, role)
         VALUES ($1, $2, 'Mixed Status Customer', $3, '$2a$12$FqHFWMC0VLeAMF3aW8cehuDDn7RqtU1iiCpsGGsXXo9FEhijH/5B2', 'CUSTOMER')`,
        [
          userId,
          `e2e-m7-${suffix}@sigma.local`,
          'v1:5da57dd52cf57263ff7a1287:22bbdbecd64d4342b94ea2ba87e54311:438e6b60d7e0e18e39ecfc',
        ],
      )
      await client.query(
        `INSERT INTO risk_schema.trust_profiles
           (risk_profile_id, user_id, trust_score, risk_tier, kyc_score, credit_score, tenure_score,
            penalty_flags, probability_of_default, loss_given_default)
         VALUES ($1, $2, 80, 'LOW', 35, 30, 15, 0, '0.0200', '0.7500')`,
        [riskProfileId, userId],
      )
      await client.query(
        `INSERT INTO accounts_schema.accounts
           (account_number, user_id, account_type, status, balance, overdraft_limit, min_balance_floor)
         VALUES
           ($1, $4, 'CURRENT', 'ACTIVE', '100.0000', '500.0000', '0.0000'),
           ($2, $4, 'CURRENT', 'FROZEN', '-50.0000', '200.0000', '0.0000'),
           ($3, $4, 'CURRENT', 'CLOSED', '0.0000', '500.0000', '0.0000')`,
        [`E2E-M7A-${suffix}`, `E2E-M7F-${suffix}`, `E2E-M7C-${suffix}`, userId],
      )

      const { rows } = await client.query<{
        account_count: string
        active_account_count: string
        total_balance: string
        total_overdraft_limit: string
      }>(
        `SELECT account_count::text, active_account_count::text,
                total_balance::text, total_overdraft_limit::text
           FROM risk_schema.v_risk_exposure
          WHERE user_id = $1`,
        [userId],
      )
      return rows[0]
    })

    expect(row).toEqual({
      account_count: '3',
      active_account_count: '1',
      total_balance: '50.0000',
      total_overdraft_limit: '500.0000',
    })
  })

  it('does not double-count compensating reversal rows in ledger_schema.v_financial_summary (#103 C2)', async () => {
    const summary = await withRolledBackTransaction(migratorPool, async (client) => {
      const userId = globalThis.crypto.randomUUID()
      const suffix = userId.slice(0, 8)
      const accountId = globalThis.crypto.randomUUID()
      const originalId = globalThis.crypto.randomUUID()
      const reversalId = globalThis.crypto.randomUUID()

      await client.query(
        `INSERT INTO auth_schema.users
           (user_id, email, full_name, phone_number, password_hash, role)
         VALUES ($1, $2, 'Summary Customer', $3, '$2a$12$FqHFWMC0VLeAMF3aW8cehuDDn7RqtU1iiCpsGGsXXo9FEhijH/5B2', 'CUSTOMER')`,
        [
          userId,
          `e2e-c2-${suffix}@sigma.local`,
          'v1:5da57dd52cf57263ff7a1287:22bbdbecd64d4342b94ea2ba87e54311:438e6b60d7e0e18e39ecfc',
        ],
      )
      await client.query(
        `INSERT INTO accounts_schema.accounts
           (account_id, account_number, user_id, account_type, status, balance, overdraft_limit)
         VALUES ($1, $2, $3, 'CURRENT', 'ACTIVE', '0.0000', '500.0000')`,
        [accountId, `E2E-C2-${suffix}`, userId],
      )

      const before = await client.query<{ tx_count: string; total_amount: string }>(
        `SELECT COALESCE(SUM(tx_count), 0)::text AS tx_count,
                COALESCE(SUM(total_amount), 0.0000)::numeric(19, 4)::text AS total_amount
           FROM ledger_schema.v_financial_summary
          WHERE transaction_type = 'DEPOSIT' AND status = 'REVERSED'`,
      )

      await client.query(
        `INSERT INTO ledger_schema.ledger_transactions
           (transaction_id, destination_account_id, transaction_type, status, amount)
         VALUES ($1, $2, 'DEPOSIT', 'REVERSED', '77.0000')`,
        [originalId, accountId],
      )
      await client.query(
        `INSERT INTO ledger_schema.ledger_transactions
           (transaction_id, destination_account_id, reversed_transaction_id, transaction_type, status, amount)
         VALUES ($1, $2, $3, 'DEPOSIT', 'REVERSED', '77.0000')`,
        [reversalId, accountId, originalId],
      )

      const after = await client.query<{ tx_count: string; total_amount: string }>(
        `SELECT COALESCE(SUM(tx_count), 0)::text AS tx_count,
                COALESCE(SUM(total_amount), 0.0000)::numeric(19, 4)::text AS total_amount
           FROM ledger_schema.v_financial_summary
          WHERE transaction_type = 'DEPOSIT' AND status = 'REVERSED'`,
      )

      return {
        deltaCount: Number(after.rows[0]?.tx_count ?? 0) - Number(before.rows[0]?.tx_count ?? 0),
        deltaAmount:
          Number(after.rows[0]?.total_amount ?? 0) - Number(before.rows[0]?.total_amount ?? 0),
      }
    })

    expect(summary).toEqual({ deltaCount: 1, deltaAmount: 77 })
  })

  it('enforces F13, F16, F25, and F26 database constraints cleanly', async () => {
    // F25: zero truncated constraint identifiers across all five schemas
    const { rows: longConstraints } = await pool.query<{ conname: string; len: number }>(
      `SELECT c.conname, length(c.conname)::int AS len
         FROM pg_constraint c
         JOIN pg_namespace n ON n.oid = c.connamespace
        WHERE n.nspname IN ('auth_schema', 'risk_schema', 'accounts_schema', 'ledger_schema', 'audit_schema')
          AND length(c.conname) >= 63`,
    )
    expect(longConstraints).toEqual([])

    const results = await withRolledBackTransaction(pool, async (client) => {
      const userId = globalThis.crypto.randomUUID()
      const suffix = userId.slice(0, 8)
      const encryptedPhone =
        'v1:5da57dd52cf57263ff7a1287:22bbdbecd64d4342b94ea2ba87e54311:438e6b60d7e0e18e39ecfc'

      // F13: users.phone_number holds >32-char AES-256-GCM ciphertext
      await client.query(
        `INSERT INTO auth_schema.users
           (user_id, email, full_name, phone_number, password_hash, role)
         VALUES ($1, $2, 'Constraint Probe', $3, '$2a$12$FqHFWMC0VLeAMF3aW8cehuDDn7RqtU1iiCpsGGsXXo9FEhijH/5B2', 'CUSTOMER')`,
        [userId, `e2e-chk-${suffix}@sigma.local`, encryptedPhone],
      )

      // F16: accounts.user_id physical FK rejects nonexistent user_id (23503)
      const orphanAccountState = await sqlStateFor(
        client,
        `INSERT INTO accounts_schema.accounts (account_number, user_id, account_type)
         VALUES ($1, $2, 'CURRENT')`,
        [`E2E-ORPHAN-${suffix}`, globalThis.crypto.randomUUID()],
      )

      // F13: mfa_backup_codes enforces 64-char lowercase hex HMAC-SHA256 digest
      const badBackupHashState = await sqlStateFor(
        client,
        `INSERT INTO auth_schema.mfa_backup_codes (user_id, backup_code_hash)
         VALUES ($1, $2)`,
        [userId, 'NOT_A_VALID_HEX_DIGEST'.padEnd(64, 'Z')],
      )

      // F26: recovery_tokens.failed_attempts allows 4th failure (>= 0) and rejects -1
      const tokenId = globalThis.crypto.randomUUID()
      await client.query(
        `INSERT INTO auth_schema.recovery_tokens
           (recovery_token_id, user_id, reset_token_hash, purpose, failed_attempts, expires_at)
         VALUES ($1, $2, $3, 'PASSWORD_RESET', 0, now() + interval '15 minutes')`,
        [tokenId, userId, 'a'.repeat(64)],
      )
      const fourthAttemptState = await sqlStateFor(
        client,
        'UPDATE auth_schema.recovery_tokens SET failed_attempts = 4 WHERE recovery_token_id = $1',
        [tokenId],
      )
      const negativeAttemptState = await sqlStateFor(
        client,
        'UPDATE auth_schema.recovery_tokens SET failed_attempts = -1 WHERE recovery_token_id = $1',
        [tokenId],
      )

      // F26: users.failed_recovery_count rejects negative values
      const negativeRecoveryCountState = await sqlStateFor(
        client,
        'UPDATE auth_schema.users SET failed_recovery_count = -1 WHERE user_id = $1',
        [userId],
      )

      return {
        orphanAccountState,
        badBackupHashState,
        fourthAttemptState,
        negativeAttemptState,
        negativeRecoveryCountState,
      }
    })

    expect(results).toEqual({
      orphanAccountState: '23503',
      badBackupHashState: '23514',
      fourthAttemptState: undefined,
      negativeAttemptState: '23514',
      negativeRecoveryCountState: '23514',
    })
  })
})
