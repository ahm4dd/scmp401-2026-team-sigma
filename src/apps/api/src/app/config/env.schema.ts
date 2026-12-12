import { z } from 'zod'

const MIN_SECRET_LENGTH = 32
const MFA_KEY_BYTE_LENGTH = 32
const CANONICAL_BASE64_PATTERN = /^[A-Za-z0-9+/]+=*$/u

const optionalNonEmptyString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
)

const optionalHttpUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.url({ protocol: /^https?$/u }).optional(),
)

const optionalPostgresUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.url({ protocol: /^postgres(?:ql)?$/u }).optional(),
)

const optionalRedisUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.url({ protocol: /^rediss?$/u }).optional(),
)

function createEnvBoolean(defaultValue: boolean) {
  return z.preprocess((value) => {
    if (value === undefined || typeof value === 'boolean') {
      return value
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase()
      if (normalized === '') {
        return defaultValue
      }
      if (normalized === 'false' || normalized === '0') {
        return false
      }
      if (normalized === 'true' || normalized === '1') {
        return true
      }
    }
    return value
  }, z.boolean().default(defaultValue))
}

const envBoolean = createEnvBoolean(false)
const envBooleanDefaultTrue = createEnvBoolean(true)

function roleOf(connectionString: string): string {
  return decodeURIComponent(new URL(connectionString).username)
}

function isPlaceholderSecret(value: string): boolean {
  const normalized = value.trim().toLowerCase()
  return normalized.startsWith('replace-with-') || normalized === 'replace-me'
}

function decodeValidBase64Key(value: string): Buffer | null {
  if (!CANONICAL_BASE64_PATTERN.test(value) || value.length % 4 !== 0) {
    return null
  }
  const decoded = Buffer.from(value, 'base64')
  if (decoded.length !== MFA_KEY_BYTE_LENGTH || decoded.toString('base64') !== value) {
    return null
  }
  return decoded
}

function validateSecretField(
  ctx: z.RefinementCtx,
  field: 'JWT_SECRET' | 'COOKIE_SECRET' | 'BACKUP_CODE_PEPPER',
  value: string | undefined,
  required: boolean,
  isProduction: boolean,
): void {
  if (value === undefined) {
    if (required) {
      ctx.addIssue({
        code: 'custom',
        path: [field],
        message: `${field} is required outside test and OpenAPI export modes.`,
      })
    }
    return
  }

  if (value.trim().length < MIN_SECRET_LENGTH) {
    ctx.addIssue({
      code: 'custom',
      path: [field],
      message: `${field} must be at least ${MIN_SECRET_LENGTH} characters long.`,
    })
  }

  if (isProduction && isPlaceholderSecret(value)) {
    ctx.addIssue({
      code: 'custom',
      path: [field],
      message: `${field} must not use a placeholder value in production.`,
    })
  }
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase()
  return (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === '127.0.0.1' ||
    normalized.startsWith('127.') ||
    normalized === '[::1]' ||
    normalized === '::1' ||
    normalized === '0.0.0.0'
  )
}

function validateProductionCorsOrigins(ctx: z.RefinementCtx, rawCorsOrigins: string): void {
  const origins = rawCorsOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0)

  if (origins.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['CORS_ORIGINS'],
      message: 'CORS_ORIGINS must specify at least one explicit origin in production.',
    })
    return
  }

  for (const origin of origins) {
    if (origin.includes('*')) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'CORS_ORIGINS must not contain wildcard (*) entries in production.',
      })
      continue
    }

    let parsed: URL
    try {
      parsed = new URL(origin)
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'CORS_ORIGINS entries must be valid HTTP(S) origins in production.',
      })
      continue
    }

    const isHttpProtocol = parsed.protocol === 'https:' || parsed.protocol === 'http:'
    const hasUnexpectedParts =
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== '' ||
      origin.endsWith('/')

    if (!isHttpProtocol || hasUnexpectedParts) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'CORS_ORIGINS entries must be clean HTTP(S) origins without paths in production.',
      })
      continue
    }

    if (isLoopbackHost(parsed.hostname)) {
      ctx.addIssue({
        code: 'custom',
        path: ['CORS_ORIGINS'],
        message: 'CORS_ORIGINS must not allow localhost or loopback origins in production.',
      })
    }
  }
}

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    SKIP_INFRA: envBoolean,
    OPENAPI_EXPORT: envBoolean,
    // The API's primary transactional connection: the sigma_app login role (ADR 0003).
    DATABASE_URL: optionalPostgresUrl,
    // Read-only reporting connection: the sigma_reporting login role (ADR 0003, ADR 0013).
    REPORTING_DATABASE_URL: optionalPostgresUrl,
    // Never used by the API; validated only so runtime roles cannot reuse it.
    MIGRATOR_DATABASE_URL: optionalPostgresUrl,
    REDIS_URL: optionalRedisUrl,
    DB_LOCK_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2000),
    PAYMENT_GATEWAY_URL: optionalHttpUrl,
    PAYMENT_GATEWAY_API_KEY: optionalNonEmptyString,
    PAYMENT_GATEWAY_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(5000),
    OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
    OUTBOX_MAX_RETRIES: z.coerce.number().int().min(1).max(20).default(5),
    CORS_ORIGINS: z.string().default('http://localhost:8080'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    JWT_SECRET: optionalNonEmptyString,
    COOKIE_SECRET: optionalNonEmptyString,
    MFA_ENCRYPTION_KEY: optionalNonEmptyString,
    BACKUP_CODE_PEPPER: optionalNonEmptyString,
    AUTH_COOKIE_SECURE: envBooleanDefaultTrue,
    RATE_LIMIT_TTL_MS: z.coerce.number().int().min(1000).max(3_600_000).default(60_000),
    RATE_LIMIT_DEFAULT_MAX: z.coerce.number().int().min(1).max(10_000).default(100),
    RATE_LIMIT_AUTH_MAX: z.coerce.number().int().min(1).max(10_000).default(5),
    RATE_LIMIT_KEY_PREFIX: optionalNonEmptyString,
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  })
  .superRefine((env, ctx) => {
    const isProduction = env.NODE_ENV === 'production'
    const isTest = env.NODE_ENV === 'test'
    const isOpenApiExport = env.OPENAPI_EXPORT && !isProduction
    const requireRuntimeConfig = isProduction || (!isTest && !isOpenApiExport)

    if (
      env.DATABASE_URL !== undefined &&
      env.MIGRATOR_DATABASE_URL !== undefined &&
      roleOf(env.DATABASE_URL) === roleOf(env.MIGRATOR_DATABASE_URL)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL must not use the MIGRATOR_DATABASE_URL role (ADR 0003).',
      })
    }

    if (
      env.REPORTING_DATABASE_URL !== undefined &&
      env.MIGRATOR_DATABASE_URL !== undefined &&
      roleOf(env.REPORTING_DATABASE_URL) === roleOf(env.MIGRATOR_DATABASE_URL)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['REPORTING_DATABASE_URL'],
        message: 'REPORTING_DATABASE_URL must not use the MIGRATOR_DATABASE_URL role (ADR 0003).',
      })
    }

    if (
      env.REPORTING_DATABASE_URL !== undefined &&
      env.DATABASE_URL !== undefined &&
      roleOf(env.REPORTING_DATABASE_URL) === roleOf(env.DATABASE_URL)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['REPORTING_DATABASE_URL'],
        message: 'REPORTING_DATABASE_URL must not use the DATABASE_URL runtime role (ADR 0003).',
      })
    }

    if (env.OPENAPI_EXPORT && isProduction) {
      ctx.addIssue({
        code: 'custom',
        path: ['OPENAPI_EXPORT'],
        message: 'OPENAPI_EXPORT is not allowed when NODE_ENV is production.',
      })
    }

    if (env.SKIP_INFRA && !isTest && !isOpenApiExport) {
      ctx.addIssue({
        code: 'custom',
        path: ['SKIP_INFRA'],
        message: 'SKIP_INFRA is only allowed when NODE_ENV is test or OPENAPI_EXPORT is true.',
      })
    }

    if (requireRuntimeConfig && env.DATABASE_URL === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL is required outside test and OpenAPI export modes.',
      })
    }

    if (requireRuntimeConfig && env.REPORTING_DATABASE_URL === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['REPORTING_DATABASE_URL'],
        message: 'REPORTING_DATABASE_URL is required outside test and OpenAPI export modes.',
      })
    }

    if (requireRuntimeConfig && env.REDIS_URL === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['REDIS_URL'],
        message: 'REDIS_URL is required outside test and OpenAPI export modes.',
      })
    }

    if (isProduction) {
      validateProductionCorsOrigins(ctx, env.CORS_ORIGINS)
      if (!env.AUTH_COOKIE_SECURE) {
        ctx.addIssue({
          code: 'custom',
          path: ['AUTH_COOKIE_SECURE'],
          message: 'AUTH_COOKIE_SECURE must be true when NODE_ENV is production.',
        })
      }
      if (env.RATE_LIMIT_TTL_MS < 60_000) {
        ctx.addIssue({
          code: 'custom',
          path: ['RATE_LIMIT_TTL_MS'],
          message: 'RATE_LIMIT_TTL_MS must be at least 60000 ms in production.',
        })
      }
      if (env.RATE_LIMIT_DEFAULT_MAX > 100) {
        ctx.addIssue({
          code: 'custom',
          path: ['RATE_LIMIT_DEFAULT_MAX'],
          message: 'RATE_LIMIT_DEFAULT_MAX must not exceed 100 req/window in production.',
        })
      }
      if (env.RATE_LIMIT_AUTH_MAX > 5) {
        ctx.addIssue({
          code: 'custom',
          path: ['RATE_LIMIT_AUTH_MAX'],
          message: 'RATE_LIMIT_AUTH_MAX must not exceed 5 req/window in production.',
        })
      }
      if (env.PAYMENT_GATEWAY_URL === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['PAYMENT_GATEWAY_URL'],
          message: 'PAYMENT_GATEWAY_URL is required in production.',
        })
      } else {
        const parsedGatewayUrl = new URL(env.PAYMENT_GATEWAY_URL)
        const host = parsedGatewayUrl.hostname.toLowerCase()
        if (parsedGatewayUrl.protocol !== 'https:') {
          ctx.addIssue({
            code: 'custom',
            path: ['PAYMENT_GATEWAY_URL'],
            message: 'PAYMENT_GATEWAY_URL must use https:// in production (SRS §6).',
          })
        }
        if (isLoopbackHost(host) || host === 'sandbox.local' || host.endsWith('.local')) {
          ctx.addIssue({
            code: 'custom',
            path: ['PAYMENT_GATEWAY_URL'],
            message:
              'PAYMENT_GATEWAY_URL must not target a loopback or .local sandbox host in production.',
          })
        }
      }
      if (env.PAYMENT_GATEWAY_API_KEY === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['PAYMENT_GATEWAY_API_KEY'],
          message: 'PAYMENT_GATEWAY_API_KEY is required in production.',
        })
      } else if (isPlaceholderSecret(env.PAYMENT_GATEWAY_API_KEY)) {
        ctx.addIssue({
          code: 'custom',
          path: ['PAYMENT_GATEWAY_API_KEY'],
          message: 'PAYMENT_GATEWAY_API_KEY must not use a placeholder value in production.',
        })
      }
      if (env.PAYMENT_GATEWAY_TIMEOUT_MS > 5000) {
        ctx.addIssue({
          code: 'custom',
          path: ['PAYMENT_GATEWAY_TIMEOUT_MS'],
          message: 'PAYMENT_GATEWAY_TIMEOUT_MS must not exceed 5000 ms in production (SRS §6).',
        })
      }
    }

    validateSecretField(ctx, 'JWT_SECRET', env.JWT_SECRET, requireRuntimeConfig, isProduction)
    validateSecretField(ctx, 'COOKIE_SECRET', env.COOKIE_SECRET, requireRuntimeConfig, isProduction)
    validateSecretField(
      ctx,
      'BACKUP_CODE_PEPPER',
      env.BACKUP_CODE_PEPPER,
      requireRuntimeConfig,
      isProduction,
    )

    if (env.MFA_ENCRYPTION_KEY === undefined) {
      if (requireRuntimeConfig) {
        ctx.addIssue({
          code: 'custom',
          path: ['MFA_ENCRYPTION_KEY'],
          message: 'MFA_ENCRYPTION_KEY is required outside test and OpenAPI export modes.',
        })
      }
      return
    }

    const decodedMfaKey = decodeValidBase64Key(env.MFA_ENCRYPTION_KEY)
    if (decodedMfaKey === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['MFA_ENCRYPTION_KEY'],
        message: 'MFA_ENCRYPTION_KEY must be valid base64 decoding to exactly 32 bytes.',
      })
    } else if (
      isProduction &&
      (isPlaceholderSecret(env.MFA_ENCRYPTION_KEY) ||
        isPlaceholderSecret(decodedMfaKey.toString('utf8')))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['MFA_ENCRYPTION_KEY'],
        message: 'MFA_ENCRYPTION_KEY must not use a placeholder value in production.',
      })
    }
  })

export type Env = z.infer<typeof envSchema>
