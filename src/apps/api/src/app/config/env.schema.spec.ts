import { describe, expect, it } from 'vitest'

import { envSchema } from './env.schema.js'

const APP_URL = 'postgres://sigma_app_login:app-pw@localhost:5432/sigma_bank'
const MIGRATOR_URL = 'postgres://sigma_migrator_login:migrator-pw@localhost:5432/sigma_bank'

describe('env schema database connection strings (ADR 0003)', () => {
  it('accepts an app-role DATABASE_URL next to a separate MIGRATOR_DATABASE_URL', () => {
    const result = envSchema.safeParse({
      DATABASE_URL: APP_URL,
      MIGRATOR_DATABASE_URL: MIGRATOR_URL,
    })

    expect(result.success).toBe(true)
    expect(result.data?.DATABASE_URL).toBe(APP_URL)
  })

  it('accepts the postgresql:// scheme', () => {
    const url = APP_URL.replace('postgres://', 'postgresql://')

    expect(envSchema.safeParse({ DATABASE_URL: url }).success).toBe(true)
  })

  it('treats a blank DATABASE_URL as unconfigured', () => {
    const result = envSchema.safeParse({ DATABASE_URL: '  ' })

    expect(result.success).toBe(true)
    expect(result.data?.DATABASE_URL).toBeUndefined()
  })

  it('rejects a DATABASE_URL that is not a PostgreSQL URL', () => {
    const result = envSchema.safeParse({ DATABASE_URL: 'mysql://sigma_app_login:pw@localhost/db' })

    expect(result.success).toBe(false)
  })

  it('rejects a DATABASE_URL that connects as the migrator login role', () => {
    const result = envSchema.safeParse({
      DATABASE_URL: MIGRATOR_URL,
      MIGRATOR_DATABASE_URL: MIGRATOR_URL,
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL must not use the MIGRATOR_DATABASE_URL role (ADR 0003).',
      }),
    ])
  })

  it('compares roles case-sensitively after URL decoding', () => {
    const encodedMigrator = MIGRATOR_URL.replace('sigma_migrator_login', 'sigma%5Fmigrator%5Flogin')

    const result = envSchema.safeParse({
      DATABASE_URL: encodedMigrator,
      MIGRATOR_DATABASE_URL: MIGRATOR_URL,
    })

    expect(result.success).toBe(false)
  })
})
