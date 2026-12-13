import { describe, expect, it } from 'vitest'

import { envSchema } from './env.schema.js'

const APP_URL = 'postgres://sigma_app_login:app-pw@localhost:5432/sigma_bank'
const REPORTING_URL = 'postgres://sigma_reporting_login:reporting-pw@localhost:5432/sigma_bank'
const MIGRATOR_URL = 'postgres://sigma_migrator_login:migrator-pw@localhost:5432/sigma_bank'
const REDIS_URL = 'redis://localhost:6379'

// Valid base64 decoding to 32 random-looking bytes (non-placeholder)
const REAL_MFA_KEY = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8').toString('base64')
// Valid base64 decoding to 32 bytes starting with "replace-with-" (.env.example dev placeholder)
const PLACEHOLDER_MFA_KEY = Buffer.from('replace-with-32-byte-dev-mfa-key', 'utf8').toString(
  'base64',
)

const VALID_DEV_ENV = {
  NODE_ENV: 'development',
  DATABASE_URL: APP_URL,
  REPORTING_DATABASE_URL: REPORTING_URL,
  MIGRATOR_DATABASE_URL: MIGRATOR_URL,
  REDIS_URL,
  JWT_SECRET: 'replace-with-at-least-32-random-characters',
  COOKIE_SECRET: 'replace-with-at-least-32-random-characters',
  MFA_ENCRYPTION_KEY: PLACEHOLDER_MFA_KEY,
  BACKUP_CODE_PEPPER: 'replace-with-at-least-32-random-characters',
} as const

const VALID_PROD_ENV = {
  NODE_ENV: 'production',
  DATABASE_URL: APP_URL,
  REPORTING_DATABASE_URL: REPORTING_URL,
  MIGRATOR_DATABASE_URL: MIGRATOR_URL,
  REDIS_URL: 'rediss://redis.internal:6380',
  CORS_ORIGINS: 'https://bank.sigma.local',
  JWT_SECRET: 'prod-jwt-secret-with-more-than-32-random-chars-01',
  COOKIE_SECRET: 'prod-cookie-secret-with-more-than-32-random-chars-02',
  MFA_ENCRYPTION_KEY: REAL_MFA_KEY,
  BACKUP_CODE_PEPPER: 'prod-backup-pepper-with-more-than-32-random-chars-03',
  PAYMENT_GATEWAY_URL: 'https://gateway.sigma-bank.example/v1/payments',
  PAYMENT_GATEWAY_API_KEY: 'prod-payment-gateway-api-key-with-32-chars',
} as const

describe('env schema database connection strings (ADR 0003)', () => {
  it('accepts an app-role DATABASE_URL next to a separate MIGRATOR_DATABASE_URL', () => {
    const result = envSchema.safeParse(VALID_DEV_ENV)

    expect(result.success).toBe(true)
    expect(result.data?.DATABASE_URL).toBe(APP_URL)
  })

  it('accepts the postgresql:// scheme', () => {
    const url = APP_URL.replace('postgres://', 'postgresql://')

    expect(envSchema.safeParse({ ...VALID_DEV_ENV, DATABASE_URL: url }).success).toBe(true)
  })

  it('treats a blank DATABASE_URL as unconfigured in test mode', () => {
    const result = envSchema.safeParse({ NODE_ENV: 'test', DATABASE_URL: '  ' })

    expect(result.success).toBe(true)
    expect(result.data?.DATABASE_URL).toBeUndefined()
  })

  it('rejects a DATABASE_URL that is not a PostgreSQL URL', () => {
    const result = envSchema.safeParse({
      NODE_ENV: 'test',
      DATABASE_URL: 'mysql://sigma_app_login:pw@localhost/db',
    })

    expect(result.success).toBe(false)
  })

  it('rejects a REDIS_URL that does not use redis:// or rediss://', () => {
    const result = envSchema.safeParse({
      ...VALID_DEV_ENV,
      REDIS_URL: 'http://localhost:6379',
    })

    expect(result.success).toBe(false)
  })

  it('rejects a DATABASE_URL that connects as the migrator login role', () => {
    const result = envSchema.safeParse({
      ...VALID_DEV_ENV,
      DATABASE_URL: MIGRATOR_URL,
      MIGRATOR_DATABASE_URL: MIGRATOR_URL,
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL must not use the MIGRATOR_DATABASE_URL role (ADR 0003).',
      }),
    )
  })

  it('compares roles case-sensitively after URL decoding', () => {
    const encodedMigrator = MIGRATOR_URL.replace('sigma_migrator_login', 'sigma%5Fmigrator%5Flogin')

    const result = envSchema.safeParse({
      ...VALID_DEV_ENV,
      DATABASE_URL: encodedMigrator,
      MIGRATOR_DATABASE_URL: MIGRATOR_URL,
    })

    expect(result.success).toBe(false)
  })
})

describe('env schema fail-closed runtime config & secrets (F12)', () => {
  it.each([
    'DATABASE_URL',
    'REPORTING_DATABASE_URL',
    'REDIS_URL',
    'JWT_SECRET',
    'COOKIE_SECRET',
    'MFA_ENCRYPTION_KEY',
    'BACKUP_CODE_PEPPER',
  ] as const)('requires %s in development mode when not exporting OpenAPI', (missingKey) => {
    const env = { ...VALID_DEV_ENV, [missingKey]: undefined }

    const result = envSchema.safeParse(env)

    expect(result.success).toBe(false)
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: [missingKey],
      }),
    )
  })

  it.each([
    'DATABASE_URL',
    'REPORTING_DATABASE_URL',
    'REDIS_URL',
    'JWT_SECRET',
    'COOKIE_SECRET',
    'MFA_ENCRYPTION_KEY',
    'BACKUP_CODE_PEPPER',
  ] as const)('requires %s in production mode', (missingKey) => {
    const env = { ...VALID_PROD_ENV, [missingKey]: undefined }

    const result = envSchema.safeParse(env)

    expect(result.success).toBe(false)
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: [missingKey],
      }),
    )
  })

  it('accepts a complete production configuration with real secrets', () => {
    const result = envSchema.safeParse(VALID_PROD_ENV)

    expect(result.success).toBe(true)
    expect(result.data?.SKIP_INFRA).toBe(false)
    expect(result.data?.OPENAPI_EXPORT).toBe(false)
  })

  it('allows omitting infra and secrets in NODE_ENV=test', () => {
    const result = envSchema.safeParse({ NODE_ENV: 'test' })

    expect(result.success).toBe(true)
    expect(result.data?.SKIP_INFRA).toBe(false)
  })

  it('allows SKIP_INFRA=true in NODE_ENV=test', () => {
    const result = envSchema.safeParse({ NODE_ENV: 'test', SKIP_INFRA: 'true' })

    expect(result.success).toBe(true)
    expect(result.data?.SKIP_INFRA).toBe(true)
  })

  it('allows SKIP_INFRA=true with OPENAPI_EXPORT=true in development without infra or secrets', () => {
    const result = envSchema.safeParse({
      NODE_ENV: 'development',
      OPENAPI_EXPORT: 'true',
      SKIP_INFRA: 'true',
    })

    expect(result.success).toBe(true)
    expect(result.data?.OPENAPI_EXPORT).toBe(true)
    expect(result.data?.SKIP_INFRA).toBe(true)
  })

  it('rejects SKIP_INFRA=true in development when OPENAPI_EXPORT is false', () => {
    const result = envSchema.safeParse({
      ...VALID_DEV_ENV,
      SKIP_INFRA: 'true',
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['SKIP_INFRA'],
      }),
    )
  })

  it('rejects SKIP_INFRA=true and OPENAPI_EXPORT=true in production', () => {
    const result = envSchema.safeParse({
      ...VALID_PROD_ENV,
      OPENAPI_EXPORT: 'true',
      SKIP_INFRA: 'true',
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['OPENAPI_EXPORT'],
      }),
    )
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['SKIP_INFRA'],
      }),
    )
  })

  it('rejects invalid boolean strings for SKIP_INFRA', () => {
    const result = envSchema.safeParse({ NODE_ENV: 'test', SKIP_INFRA: 'yes' })

    expect(result.success).toBe(false)
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['SKIP_INFRA'],
      }),
    )
  })

  it.each(['JWT_SECRET', 'COOKIE_SECRET', 'BACKUP_CODE_PEPPER'] as const)(
    'rejects %s shorter than 32 characters',
    (field) => {
      const result = envSchema.safeParse({
        ...VALID_DEV_ENV,
        [field]: 'short-secret-only-31-characters',
      })

      expect(result.success).toBe(false)
      expect(result.error?.issues).toContainEqual(
        expect.objectContaining({
          path: [field],
        }),
      )
    },
  )

  it.each([
    ['raw placeholder text', 'replace-with-a-32-byte-base64-key'],
    ['16-byte base64', Buffer.alloc(16, 1).toString('base64')],
    ['31-byte base64', Buffer.alloc(31, 1).toString('base64')],
    ['33-byte base64', Buffer.alloc(33, 1).toString('base64')],
    ['non-base64 characters', '!' + REAL_MFA_KEY.slice(1)],
  ])('rejects invalid MFA_ENCRYPTION_KEY (%s)', (_label, badKey) => {
    const result = envSchema.safeParse({
      ...VALID_DEV_ENV,
      MFA_ENCRYPTION_KEY: badKey,
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['MFA_ENCRYPTION_KEY'],
      }),
    )
  })

  it.each([
    ['JWT_SECRET', 'replace-with-at-least-32-random-characters'],
    ['COOKIE_SECRET', 'replace-with-at-least-32-random-characters'],
    ['BACKUP_CODE_PEPPER', 'replace-with-at-least-32-random-characters'],
    ['MFA_ENCRYPTION_KEY', PLACEHOLDER_MFA_KEY],
  ] as const)('rejects placeholder %s in production', (field, placeholder) => {
    const result = envSchema.safeParse({
      ...VALID_PROD_ENV,
      [field]: placeholder,
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: [field],
        message: expect.stringContaining('placeholder'),
      }),
    )
  })

  it('rejects whitespace-only or whitespace-padded COOKIE_SECRET shorter than 32 non-space characters (M5)', () => {
    const emptyResult = envSchema.safeParse({
      ...VALID_DEV_ENV,
      COOKIE_SECRET: ' '.repeat(32),
    })
    const paddedResult = envSchema.safeParse({
      ...VALID_DEV_ENV,
      COOKIE_SECRET: `   ${'x'.repeat(29)}`,
    })

    expect(emptyResult.success).toBe(false)
    expect(paddedResult.success).toBe(false)
    expect(paddedResult.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['COOKIE_SECRET'],
      }),
    )
  })
})

describe('env schema production CORS_ORIGINS guard (M8)', () => {
  it('accepts explicit non-loopback production origins', () => {
    const result = envSchema.safeParse({
      ...VALID_PROD_ENV,
      CORS_ORIGINS: 'https://bank.sigma.local, https://staff.bank.sigma.local:8443',
    })

    expect(result.success).toBe(true)
  })

  it('rejects default localhost fallback when CORS_ORIGINS is omitted in production', () => {
    const { CORS_ORIGINS: _omitted, ...prodWithoutCors } = VALID_PROD_ENV
    const result = envSchema.safeParse(prodWithoutCors)

    expect(result.success).toBe(false)
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['CORS_ORIGINS'],
      }),
    )
  })

  it.each([
    ['wildcard star', '*'],
    ['wildcard mixed with origin', 'https://bank.sigma.local, *'],
    ['subdomain wildcard', 'https://*.bank.sigma.local'],
    ['localhost http', 'http://localhost:8080'],
    ['localhost https', 'https://localhost:3000'],
    ['subdomain localhost', 'https://app.localhost:8080'],
    ['127.0.0.1', 'http://127.0.0.1:8080'],
    ['127.x loopback', 'https://127.0.1.1:8443'],
    ['IPv6 loopback [::1]', 'http://[::1]:8080'],
    ['0.0.0.0', 'http://0.0.0.0:8080'],
    ['empty string', '   '],
    ['invalid URL', 'not-a-valid-origin'],
    ['origin with path', 'https://bank.sigma.local/api'],
  ])('rejects %s in production CORS_ORIGINS (%s)', (_label, badCors) => {
    const result = envSchema.safeParse({
      ...VALID_PROD_ENV,
      CORS_ORIGINS: badCors,
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['CORS_ORIGINS'],
      }),
    )
  })

  it('still allows localhost default in development and test', () => {
    expect(envSchema.safeParse(VALID_DEV_ENV).success).toBe(true)
    expect(envSchema.safeParse({ NODE_ENV: 'test' }).success).toBe(true)
  })

  it('defaults AUTH_COOKIE_SECURE to true and rejects false in production', () => {
    const defaultResult = envSchema.safeParse({ NODE_ENV: 'test' })
    expect(defaultResult.success).toBe(true)
    expect(defaultResult.data?.AUTH_COOKIE_SECURE).toBe(true)

    const devInsecure = envSchema.safeParse({ ...VALID_DEV_ENV, AUTH_COOKIE_SECURE: 'false' })
    expect(devInsecure.success).toBe(true)
    expect(devInsecure.data?.AUTH_COOKIE_SECURE).toBe(false)

    const prodInsecure = envSchema.safeParse({ ...VALID_PROD_ENV, AUTH_COOKIE_SECURE: 'false' })
    expect(prodInsecure.success).toBe(false)
    expect(prodInsecure.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['AUTH_COOKIE_SECURE'],
      }),
    )
  })
})

describe('env schema rate-limit defaults and production bounds (S3-21)', () => {
  it('defaults rate-limit settings to SAS §4.3 100 req/min API and 5 req/min auth', () => {
    const result = envSchema.safeParse({ NODE_ENV: 'test' })

    expect(result.success).toBe(true)
    expect(result.data?.RATE_LIMIT_TTL_MS).toBe(60_000)
    expect(result.data?.RATE_LIMIT_DEFAULT_MAX).toBe(100)
    expect(result.data?.RATE_LIMIT_AUTH_MAX).toBe(5)
    expect(result.data?.RATE_LIMIT_KEY_PREFIX).toBeUndefined()
  })

  it('allows non-production rate-limit overrides for isolated E2E tests', () => {
    const result = envSchema.safeParse({
      NODE_ENV: 'test',
      RATE_LIMIT_TTL_MS: '60000',
      RATE_LIMIT_DEFAULT_MAX: '3',
      RATE_LIMIT_AUTH_MAX: '200',
      RATE_LIMIT_KEY_PREFIX: 'sigma:e2e',
    })

    expect(result.success).toBe(true)
    expect(result.data?.RATE_LIMIT_DEFAULT_MAX).toBe(3)
    expect(result.data?.RATE_LIMIT_AUTH_MAX).toBe(200)
    expect(result.data?.RATE_LIMIT_KEY_PREFIX).toBe('sigma:e2e')
  })

  it('rejects loosened rate limits when NODE_ENV is production', () => {
    const result = envSchema.safeParse({
      ...VALID_PROD_ENV,
      RATE_LIMIT_TTL_MS: '1000',
      RATE_LIMIT_DEFAULT_MAX: '101',
      RATE_LIMIT_AUTH_MAX: '6',
    })

    expect(result.success).toBe(false)
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({ path: ['RATE_LIMIT_TTL_MS'] }),
    )
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({ path: ['RATE_LIMIT_DEFAULT_MAX'] }),
    )
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({ path: ['RATE_LIMIT_AUTH_MAX'] }),
    )
  })

  it('defaults TRUST_PROXY_HOPS to 0 and accepts 1..10 while rejecting out-of-range values', () => {
    const defaults = envSchema.safeParse({ NODE_ENV: 'test' })
    expect(defaults.success).toBe(true)
    expect(defaults.data?.TRUST_PROXY_HOPS).toBe(0)

    const valid = envSchema.safeParse({ NODE_ENV: 'test', TRUST_PROXY_HOPS: '2' })
    expect(valid.success).toBe(true)
    expect(valid.data?.TRUST_PROXY_HOPS).toBe(2)

    expect(envSchema.safeParse({ NODE_ENV: 'test', TRUST_PROXY_HOPS: '-1' }).success).toBe(false)
    expect(envSchema.safeParse({ NODE_ENV: 'test', TRUST_PROXY_HOPS: '11' }).success).toBe(false)
  })
})

describe('env schema reporting pool, gateway & outbox defaults (S3-23)', () => {
  it('defaults gateway timeout and outbox settings safely', () => {
    const result = envSchema.safeParse({ NODE_ENV: 'test' })

    expect(result.success).toBe(true)
    expect(result.data?.PAYMENT_GATEWAY_URL).toBeUndefined()
    expect(result.data?.PAYMENT_GATEWAY_API_KEY).toBeUndefined()
    expect(result.data?.PAYMENT_GATEWAY_TIMEOUT_MS).toBe(5000)
    expect(result.data?.OUTBOX_BATCH_SIZE).toBe(50)
    expect(result.data?.OUTBOX_MAX_RETRIES).toBe(5)
  })

  it('rejects REPORTING_DATABASE_URL reusing MIGRATOR_DATABASE_URL or DATABASE_URL role', () => {
    const migratorReuse = envSchema.safeParse({
      ...VALID_DEV_ENV,
      REPORTING_DATABASE_URL: MIGRATOR_URL,
    })
    expect(migratorReuse.success).toBe(false)
    expect(migratorReuse.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['REPORTING_DATABASE_URL'],
        message: 'REPORTING_DATABASE_URL must not use the MIGRATOR_DATABASE_URL role (ADR 0003).',
      }),
    )

    const appReuse = envSchema.safeParse({
      ...VALID_DEV_ENV,
      REPORTING_DATABASE_URL: APP_URL,
    })
    expect(appReuse.success).toBe(false)
    expect(appReuse.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['REPORTING_DATABASE_URL'],
        message: 'REPORTING_DATABASE_URL must not use the DATABASE_URL runtime role (ADR 0003).',
      }),
    )
  })

  it('validates gateway URL, timeout bounds, and outbox batch/retry bounds', () => {
    const valid = envSchema.safeParse({
      NODE_ENV: 'test',
      PAYMENT_GATEWAY_URL: 'https://sandbox.gateway.local/v1/settle',
      PAYMENT_GATEWAY_API_KEY: 'gw-test-key',
      PAYMENT_GATEWAY_TIMEOUT_MS: '5000',
      OUTBOX_BATCH_SIZE: '25',
      OUTBOX_MAX_RETRIES: '3',
    })
    expect(valid.success).toBe(true)
    expect(valid.data?.PAYMENT_GATEWAY_URL).toBe('https://sandbox.gateway.local/v1/settle')
    expect(valid.data?.PAYMENT_GATEWAY_API_KEY).toBe('gw-test-key')
    expect(valid.data?.PAYMENT_GATEWAY_TIMEOUT_MS).toBe(5000)
    expect(valid.data?.OUTBOX_BATCH_SIZE).toBe(25)
    expect(valid.data?.OUTBOX_MAX_RETRIES).toBe(3)

    expect(
      envSchema.safeParse({ NODE_ENV: 'test', PAYMENT_GATEWAY_URL: 'ftp://invalid.example' })
        .success,
    ).toBe(false)
    expect(
      envSchema.safeParse({ NODE_ENV: 'test', PAYMENT_GATEWAY_TIMEOUT_MS: '50' }).success,
    ).toBe(false)
    expect(envSchema.safeParse({ NODE_ENV: 'test', OUTBOX_BATCH_SIZE: '501' }).success).toBe(false)
    expect(envSchema.safeParse({ NODE_ENV: 'test', OUTBOX_MAX_RETRIES: '21' }).success).toBe(false)
  })

  it('fails closed in production when payment gateway URL, API key, or >5s timeout are unsafe', () => {
    expect(envSchema.safeParse(VALID_PROD_ENV).success).toBe(true)

    const missingGateway = envSchema.safeParse({
      ...VALID_PROD_ENV,
      PAYMENT_GATEWAY_URL: undefined,
      PAYMENT_GATEWAY_API_KEY: undefined,
    })
    expect(missingGateway.success).toBe(false)
    expect(missingGateway.error?.issues).toContainEqual(
      expect.objectContaining({ path: ['PAYMENT_GATEWAY_URL'] }),
    )
    expect(missingGateway.error?.issues).toContainEqual(
      expect.objectContaining({ path: ['PAYMENT_GATEWAY_API_KEY'] }),
    )

    const insecureHttp = envSchema.safeParse({
      ...VALID_PROD_ENV,
      PAYMENT_GATEWAY_URL: 'http://gateway.sigma-bank.example/v1/payments',
    })
    expect(insecureHttp.success).toBe(false)
    expect(insecureHttp.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['PAYMENT_GATEWAY_URL'],
        message: 'PAYMENT_GATEWAY_URL must use https:// in production (SRS §6).',
      }),
    )

    const dotLocal = envSchema.safeParse({
      ...VALID_PROD_ENV,
      PAYMENT_GATEWAY_URL: 'https://sandbox.payment-gateway.local',
    })
    expect(dotLocal.success).toBe(false)
    expect(dotLocal.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['PAYMENT_GATEWAY_URL'],
        message:
          'PAYMENT_GATEWAY_URL must not target a loopback or .local sandbox host in production.',
      }),
    )

    const placeholderKey = envSchema.safeParse({
      ...VALID_PROD_ENV,
      PAYMENT_GATEWAY_API_KEY: 'replace-me',
    })
    expect(placeholderKey.success).toBe(false)
    expect(placeholderKey.error?.issues).toContainEqual(
      expect.objectContaining({ path: ['PAYMENT_GATEWAY_API_KEY'] }),
    )

    const excessTimeout = envSchema.safeParse({
      ...VALID_PROD_ENV,
      PAYMENT_GATEWAY_TIMEOUT_MS: '5001',
    })
    expect(excessTimeout.success).toBe(false)
    expect(excessTimeout.error?.issues).toContainEqual(
      expect.objectContaining({
        path: ['PAYMENT_GATEWAY_TIMEOUT_MS'],
        message: 'PAYMENT_GATEWAY_TIMEOUT_MS must not exceed 5000 ms in production (SRS §6).',
      }),
    )
  })
})
