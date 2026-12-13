import { ConfigService } from '@nestjs/config'
import { describe, expect, it, vi } from 'vitest'

import { DatabaseModule } from './database.module.js'
import {
  DatabaseRoleVerifier,
  REPORTING_GROUP_ROLE,
  assertRuntimeDatabaseRole,
  createAndInstallRoleVerifier,
  findRuntimeRoleViolations,
  installPoolVerificationGate,
} from './runtime-role.js'

import type { DatabaseSessionFacts } from './runtime-role.js'
import type { Env } from '@/app/config/env.schema.js'
import type { Pool } from 'pg'

const LEAST_PRIVILEGE: DatabaseSessionFacts = {
  sessionUser: 'sigma_app_login',
  currentUser: 'sigma_app_login',
  superuser: false,
  createRole: false,
  createDb: false,
  replication: false,
  bypassRls: false,
  memberOf: ['sigma_app'],
  ownedObjects: [],
}

function poolReturning(rows: unknown[]): Pool {
  return { query: vi.fn().mockResolvedValue({ rows }) } as unknown as Pool
}

function createFakePool(queryImpl: Pool['query'], connectImpl?: Pool['connect']): Pool {
  return {
    query: queryImpl,
    ...(connectImpl ? { connect: connectImpl } : {}),
    end: vi.fn().mockResolvedValue(undefined),
  } as unknown as Pool
}

describe('runtime database role check (ADR 0003)', () => {
  it('accepts a plain login role that inherits sigma_app only and owns no schema objects', () => {
    expect(findRuntimeRoleViolations(LEAST_PRIVILEGE)).toEqual([])
  })

  it('rejects a superuser session', () => {
    expect(
      findRuntimeRoleViolations({ ...LEAST_PRIVILEGE, sessionUser: 'sigma', superuser: true }),
    ).toContain('sigma is a superuser')
  })

  it.each([
    ['createRole', 'CREATEROLE'],
    ['createDb', 'CREATEDB'],
    ['replication', 'REPLICATION'],
    ['bypassRls', 'BYPASSRLS'],
  ] as const)('rejects the %s attribute', (attribute, label) => {
    expect(findRuntimeRoleViolations({ ...LEAST_PRIVILEGE, [attribute]: true })).toEqual([
      `sigma_app_login has ${label}`,
    ])
  })

  it('rejects a session whose current_user switched to another role', () => {
    expect(
      findRuntimeRoleViolations({
        ...LEAST_PRIVILEGE,
        sessionUser: 'sigma_migrator_login',
        currentUser: 'sigma_migrator',
      }),
    ).toContain('sigma_migrator_login switched active role to sigma_migrator')
  })

  it('rejects a table-owner or schema-object-owner role', () => {
    expect(
      findRuntimeRoleViolations({
        ...LEAST_PRIVILEGE,
        ownedObjects: ['accounts_schema.accounts', 'ledger_schema.journal_entries'],
      }),
    ).toContain(
      'sigma_app_login owns schema object(s) [accounts_schema.accounts, ledger_schema.journal_entries]',
    )
  })

  it('rejects membership in the migrator or reporting roles', () => {
    expect(
      findRuntimeRoleViolations({ ...LEAST_PRIVILEGE, memberOf: ['sigma_app', 'sigma_migrator'] }),
    ).toEqual([
      'sigma_app_login must be a member of sigma_app only, not [sigma_app, sigma_migrator]',
    ])
  })

  it('rejects a session that does not inherit sigma_app', () => {
    expect(findRuntimeRoleViolations({ ...LEAST_PRIVILEGE, memberOf: [] })).toEqual([
      'sigma_app_login must be a member of sigma_app only, not []',
    ])
  })

  it('throws before the API serves traffic when the session is privileged', async () => {
    const pool = poolReturning([{ ...LEAST_PRIVILEGE, sessionUser: 'sigma', superuser: true }])

    await expect(assertRuntimeDatabaseRole(pool)).rejects.toThrowError(
      /Refusing to start: the API database session violates ADR 0003: sigma is a superuser/u,
    )
  })

  it('resolves for the least-privilege app role', async () => {
    await expect(assertRuntimeDatabaseRole(poolReturning([LEAST_PRIVILEGE]))).resolves.toBe(
      'verified',
    )
  })

  it('leaves an unreachable database to the health check instead of blocking startup', async () => {
    const pool = { query: vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED')) }

    await expect(assertRuntimeDatabaseRole(pool as unknown as Pool)).resolves.toBe('unreachable')
  })
})

describe('database role verifier and pool query/connect gating (H1, ADR 0003)', () => {
  it('captures rawQuery before gating so verification never recursively hits the gate', async () => {
    const rawConnect = vi.fn().mockResolvedValue({ release: vi.fn() })
    const rawQuery = vi.fn(async (sql: string) => {
      if (sql.includes('FROM pg_roles')) {
        return { rows: [LEAST_PRIVILEGE] }
      }
      return { rows: [{ ok: 1 }] }
    })
    const pool = createFakePool(
      rawQuery as unknown as Pool['query'],
      rawConnect as unknown as Pool['connect'],
    )

    const verifier = createAndInstallRoleVerifier(pool, 'production', {
      maxStartupAttempts: 2,
      retryDelayMs: 0,
    })

    // pool.query is now wrapped, yet verifyOnStartup() uses the pre-captured rawQuery
    expect(pool.query).not.toBe(rawQuery)
    expect(pool.connect).not.toBe(rawConnect)

    await expect(verifier.verifyOnStartup()).resolves.toBe('verified')
    expect(verifier.isVerified()).toBe(true)

    await expect(pool.query('SELECT 1')).resolves.toEqual({ rows: [{ ok: 1 }] })
    await expect(pool.connect()).resolves.toEqual({ release: expect.any(Function) })
    expect(rawQuery).toHaveBeenCalledTimes(2)
    expect(rawConnect).toHaveBeenCalledTimes(1)
  })

  it('bypasses the pool.connect gate when pg.Pool.prototype.query calls this.connect() internally', async () => {
    const clientQuery = vi.fn(async (sql: string) =>
      sql.includes('FROM pg_roles') ? { rows: [LEAST_PRIVILEGE] } : { rows: [{ ok: 1 }] },
    )
    const release = vi.fn()
    const rawConnect = vi.fn().mockResolvedValue({ query: clientQuery, release })

    // Simulate real pg-pool where Pool.prototype.query calls `this.connect()` internally.
    const pool = {
      connect: rawConnect,
      async query(
        this: { connect: () => Promise<{ query: typeof clientQuery; release: typeof release }> },
        sql: string,
      ) {
        const client = await this.connect()
        try {
          return await client.query(sql)
        } finally {
          client.release()
        }
      },
    } as unknown as Pool

    const verifier = createAndInstallRoleVerifier(pool, 'production', {
      maxStartupAttempts: 1,
      retryDelayMs: 0,
    })

    await expect(verifier.verifyOnStartup()).resolves.toBe('verified')
    expect(verifier.isVerified()).toBe(true)
    await expect(pool.query('SELECT 1')).resolves.toEqual({ rows: [{ ok: 1 }] })
    expect(rawConnect).toHaveBeenCalledTimes(2)
  })

  it('retries bounded times in production and succeeds if database becomes reachable as least-privilege', async () => {
    let attempts = 0
    const sleep = vi.fn().mockResolvedValue(undefined)
    const rawQuery = vi.fn(async () => {
      attempts += 1
      if (attempts < 3) {
        throw new Error('connect ECONNREFUSED')
      }
      return { rows: [LEAST_PRIVILEGE] }
    })
    const pool = createFakePool(rawQuery as unknown as Pool['query'])

    const verifier = new DatabaseRoleVerifier(pool, {
      nodeEnv: 'production',
      maxStartupAttempts: 3,
      retryDelayMs: 25,
      sleep,
    })

    await expect(verifier.verifyOnStartup()).resolves.toBe('verified')
    expect(attempts).toBe(3)
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledWith(25)
  })

  it('fails closed in production when database stays unreachable after bounded retries', async () => {
    const sleep = vi.fn().mockResolvedValue(undefined)
    const rawQuery = vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED'))
    const pool = createFakePool(rawQuery as unknown as Pool['query'])

    const verifier = createAndInstallRoleVerifier(pool, 'production', {
      maxStartupAttempts: 3,
      retryDelayMs: 10,
      sleep,
    })

    await expect(verifier.verifyOnStartup()).rejects.toThrowError(
      /Refusing to start in production: database role verification failed because PostgreSQL was unreachable after 3 attempt\(s\)/u,
    )
    expect(rawQuery).toHaveBeenCalledTimes(3)
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(verifier.isVerified()).toBe(false)
  })

  it.each([
    ['superuser', { ...LEAST_PRIVILEGE, sessionUser: 'sigma', superuser: true }, /superuser/u],
    ['BYPASSRLS', { ...LEAST_PRIVILEGE, bypassRls: true }, /BYPASSRLS/u],
    [
      'table-owner',
      { ...LEAST_PRIVILEGE, ownedObjects: ['ledger_schema.journal_entries'] },
      /owns schema object/u,
    ],
    [
      'migrator role member',
      { ...LEAST_PRIVILEGE, memberOf: ['sigma_migrator'] },
      /member of sigma_app only/u,
    ],
  ])(
    'fails closed immediately in production without retrying when role is %s',
    async (_label, facts, pattern) => {
      const sleep = vi.fn().mockResolvedValue(undefined)
      const rawQuery = vi.fn().mockResolvedValue({ rows: [facts] })
      const pool = createFakePool(rawQuery as unknown as Pool['query'])

      const verifier = createAndInstallRoleVerifier(pool, 'production', {
        maxStartupAttempts: 5,
        retryDelayMs: 50,
        sleep,
      })

      await expect(verifier.verifyOnStartup()).rejects.toThrowError(pattern)
      expect(rawQuery).toHaveBeenCalledTimes(1)
      expect(sleep).not.toHaveBeenCalled()
      await expect(pool.query('SELECT 1')).rejects.toThrowError(pattern)
      // Application query never reached rawQuery after permanent failure
      expect(rawQuery).toHaveBeenCalledTimes(1)
    },
  )

  it('gates non-production queries until DB recovers as least-privilege and coalesces concurrent callers', async () => {
    let reachable = false
    const rawConnect = vi.fn().mockResolvedValue({ release: vi.fn() })
    const rawQuery = vi.fn(async (sql: string) => {
      if (!reachable) {
        throw new Error('connect ECONNREFUSED')
      }
      if (sql.includes('FROM pg_roles')) {
        return { rows: [LEAST_PRIVILEGE] }
      }
      return { rows: [{ value: sql }] }
    })
    const pool = createFakePool(
      rawQuery as unknown as Pool['query'],
      rawConnect as unknown as Pool['connect'],
    )

    const verifier = createAndInstallRoleVerifier(pool, 'development')
    await expect(verifier.verifyOnStartup()).resolves.toBe('unreachable')
    expect(verifier.isVerified()).toBe(false)

    // Still unreachable: gated query & connect fail with connectivity error without running app SQL
    await expect(pool.query('SELECT 1')).rejects.toThrowError('connect ECONNREFUSED')
    await expect(pool.connect()).rejects.toThrowError('connect ECONNREFUSED')
    expect(rawQuery).not.toHaveBeenCalledWith('SELECT 1')
    expect(rawConnect).not.toHaveBeenCalled()

    // Database recovers with valid sigma_app_login role
    reachable = true
    const [resA, resB, conn] = await Promise.all([
      pool.query('SELECT 1'),
      pool.query('SELECT 2'),
      pool.connect(),
    ])
    expect(resA).toEqual({ rows: [{ value: 'SELECT 1' }] })
    expect(resB).toEqual({ rows: [{ value: 'SELECT 2' }] })
    expect(conn).toEqual({ release: expect.any(Function) })
    expect(verifier.isVerified()).toBe(true)

    // Role check ran only once across concurrent callers (1 startup + 2 unreachable checks + 1 coalesced recovery)
    const roleProbeCalls = rawQuery.mock.calls.filter(([sql]) =>
      String(sql).includes('FROM pg_roles'),
    )
    expect(roleProbeCalls).toHaveLength(4)
  })

  it('latches permanent failure if DB becomes reachable later with a privileged role', async () => {
    let reachable = false
    const rawConnect = vi.fn().mockResolvedValue({ release: vi.fn() })
    const rawQuery = vi.fn(async (sql: string) => {
      if (!reachable) {
        throw new Error('connect ECONNREFUSED')
      }
      if (sql.includes('FROM pg_roles')) {
        return { rows: [{ ...LEAST_PRIVILEGE, bypassRls: true }] }
      }
      return { rows: [{ ok: 1 }] }
    })
    const pool = createFakePool(
      rawQuery as unknown as Pool['query'],
      rawConnect as unknown as Pool['connect'],
    )

    const verifier = createAndInstallRoleVerifier(pool, 'test')
    await expect(verifier.verifyOnStartup()).resolves.toBe('unreachable')

    reachable = true
    await expect(pool.query('SELECT 1')).rejects.toThrowError(/BYPASSRLS/u)
    await expect(pool.connect()).rejects.toThrowError(/BYPASSRLS/u)
    expect(rawQuery).not.toHaveBeenCalledWith('SELECT 1')
    expect(rawConnect).not.toHaveBeenCalled()
    expect(verifier.getFailure()?.message).toMatch(/BYPASSRLS/u)
  })

  it('preserves pg.Pool.query and pg.Pool.connect callback overloads cleanly', async () => {
    const mockClient = { release: vi.fn() }
    const rawConnect = vi.fn((cb?: (err?: Error, client?: unknown, done?: () => void) => void) => {
      if (typeof cb === 'function') {
        cb(undefined, mockClient, () => undefined)
        return undefined
      }
      return Promise.resolve(mockClient)
    })
    const rawQuery = vi.fn(
      (
        sql: string,
        valuesOrCb?: unknown,
        maybeCb?: (err: Error | null, result?: unknown) => void,
      ) => {
        const cb = typeof valuesOrCb === 'function' ? valuesOrCb : maybeCb
        const result = sql.includes('FROM pg_roles')
          ? { rows: [LEAST_PRIVILEGE] }
          : { rows: [{ echo: sql }] }
        if (typeof cb === 'function') {
          cb(null, result)
          return undefined
        }
        return Promise.resolve(result)
      },
    )
    const pool = createFakePool(
      rawQuery as unknown as Pool['query'],
      rawConnect as unknown as Pool['connect'],
    )

    installPoolVerificationGate(pool, new DatabaseRoleVerifier(pool, { nodeEnv: 'test' }))
    // Idempotent second install must not double-wrap
    installPoolVerificationGate(pool, new DatabaseRoleVerifier(pool, { nodeEnv: 'test' }))

    const queryResult = await new Promise<unknown>((resolve, reject) => {
      const ret = pool.query('SELECT $1', ['ok'], (err: Error | null, res: unknown) => {
        if (err) reject(err)
        else resolve(res)
      })
      expect(ret).toBeUndefined()
    })
    expect(queryResult).toEqual({ rows: [{ echo: 'SELECT $1' }] })

    const connectClient = await new Promise<unknown>((resolve, reject) => {
      const ret = pool.connect((err, client) => {
        if (err) reject(err)
        else resolve(client)
      })
      expect(ret).toBeUndefined()
    })
    expect(connectClient).toBe(mockClient)
  })

  it('passes verification failure to callback overloads when role check fails', async () => {
    const rawConnect = vi.fn()
    const rawQuery = vi.fn().mockResolvedValue({
      rows: [{ ...LEAST_PRIVILEGE, superuser: true }],
    })
    const pool = createFakePool(
      rawQuery as unknown as Pool['query'],
      rawConnect as unknown as Pool['connect'],
    )
    createAndInstallRoleVerifier(pool, 'test')

    const queryError = await new Promise<Error | null>((resolve) => {
      pool.query('SELECT 1', (err: Error | null) => resolve(err))
    })
    expect(queryError?.message).toMatch(/superuser/u)

    const connectError = await new Promise<Error | undefined>((resolve) => {
      pool.connect((err) => resolve(err))
    })
    expect(connectError?.message).toMatch(/superuser/u)
    expect(rawConnect).not.toHaveBeenCalled()
  })

  it('refuses to start in DatabaseModule when NODE_ENV=production and pool is null', async () => {
    const configService = {
      get: vi.fn((key: string) => (key === 'NODE_ENV' ? 'production' : undefined)),
    } as unknown as ConfigService<Env, true>
    const module = new DatabaseModule(null, null, configService)

    await expect(module.onModuleInit()).rejects.toThrowError(
      /Refusing to start in production: PostgreSQL pool is not configured/u,
    )
  })

  it('refuses to start in DatabaseModule when NODE_ENV=production and reporting pool is null', async () => {
    const configService = {
      get: vi.fn((key: string) => (key === 'NODE_ENV' ? 'production' : undefined)),
    } as unknown as ConfigService<Env, true>
    const pool = poolReturning([LEAST_PRIVILEGE])
    const module = new DatabaseModule(pool, null, configService, null, null)

    await expect(module.onModuleInit()).rejects.toThrowError(
      /Refusing to start in production: PostgreSQL reporting pool is not configured/u,
    )
  })

  it('validates and tears down the sigma_reporting pool via REPORTING_GROUP_ROLE (ADR 0003)', async () => {
    const reportingFacts: DatabaseSessionFacts = {
      ...LEAST_PRIVILEGE,
      sessionUser: 'sigma_reporting_login',
      currentUser: 'sigma_reporting_login',
      memberOf: [REPORTING_GROUP_ROLE],
    }

    expect(findRuntimeRoleViolations(reportingFacts, REPORTING_GROUP_ROLE)).toEqual([])
    expect(
      findRuntimeRoleViolations(
        { ...reportingFacts, memberOf: ['sigma_app'] },
        REPORTING_GROUP_ROLE,
      ),
    ).toEqual(['sigma_reporting_login must be a member of sigma_reporting only, not [sigma_app]'])

    const appPool = createFakePool(vi.fn().mockResolvedValue({ rows: [LEAST_PRIVILEGE] }))
    const reportingPool = createFakePool(vi.fn().mockResolvedValue({ rows: [reportingFacts] }))
    const configService = {
      get: vi.fn((key: string) => (key === 'NODE_ENV' ? 'test' : undefined)),
    } as unknown as ConfigService<Env, true>
    const module = new DatabaseModule(appPool, null, configService, reportingPool, null)

    await expect(module.onModuleInit()).resolves.toBeUndefined()
    await module.onModuleDestroy()
    expect(appPool.end).toHaveBeenCalledTimes(1)
    expect(reportingPool.end).toHaveBeenCalledTimes(1)
  })
})
