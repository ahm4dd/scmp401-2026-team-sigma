import { Test } from '@nestjs/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { DB_POOL_TOKEN } from '@/app/database/database.tokens.js'

import type { TestingModule } from '@nestjs/testing'
import type { Pool, PoolClient } from 'pg'

const INSUFFICIENT_PRIVILEGE = '42501'

/** Append-only tables and one column each to aim an UPDATE at. */
const APPEND_ONLY_TABLES = [
  { table: 'ledger_schema.journal_entries', column: 'amount' },
  { table: 'audit_schema.audit_logs', column: 'entry_hash' },
  { table: 'audit_schema.login_logs', column: 'outcome' },
  { table: 'auth_schema.password_history', column: 'password_hash' },
  { table: 'risk_schema.risk_evaluations', column: 'trust_score' },
] as const

function sqlStateOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error as { code: unknown }
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

/**
 * Runs `sql` inside a savepoint and returns the SQLSTATE it failed with, or
 * `undefined` when it succeeded. The surrounding transaction stays usable.
 */
async function sqlStateFor(client: PoolClient, sql: string): Promise<string | undefined> {
  await client.query('SAVEPOINT privilege_probe')
  try {
    await client.query(sql)
    await client.query('RELEASE SAVEPOINT privilege_probe')
    return undefined
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT privilege_probe')
    return sqlStateOf(error)
  }
}

describe('database runtime role least privilege (ADR 0003, DR-2, DR-4)', () => {
  let moduleRef: TestingModule
  let pool: Pool

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile()
    await moduleRef.init()

    const configuredPool = moduleRef.get<Pool | null>(DB_POOL_TOKEN)
    if (!configuredPool) {
      throw new Error('DATABASE_URL must point at the API login role to run this suite.')
    }
    pool = configuredPool
  })

  afterAll(async () => {
    if (moduleRef) {
      await moduleRef.close()
    }
  })

  /** Every probe runs in a transaction that is always rolled back. */
  async function withRolledBackTransaction<T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      return await work(client)
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
  }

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

  it.each(APPEND_ONLY_TABLES)(
    'rejects UPDATE, DELETE, and TRUNCATE on $table with 42501',
    async ({ table, column }) => {
      const states = await withRolledBackTransaction(async (client) => ({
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
    const states = await withRolledBackTransaction(async (client) => ({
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
})
