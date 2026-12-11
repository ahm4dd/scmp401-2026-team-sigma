import { describe, expect, it, vi } from 'vitest'

import { assertRuntimeDatabaseRole, findRuntimeRoleViolations } from './runtime-role.js'

import type { DatabaseSessionFacts } from './runtime-role.js'
import type { Pool } from 'pg'

const LEAST_PRIVILEGE: DatabaseSessionFacts = {
  sessionUser: 'sigma_app_login',
  superuser: false,
  createRole: false,
  createDb: false,
  replication: false,
  bypassRls: false,
  memberOf: ['sigma_app'],
}

function poolReturning(rows: unknown[]): Pool {
  return { query: vi.fn().mockResolvedValue({ rows }) } as unknown as Pool
}

describe('runtime database role check (ADR 0003)', () => {
  it('accepts a plain login role that inherits sigma_app only', () => {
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
