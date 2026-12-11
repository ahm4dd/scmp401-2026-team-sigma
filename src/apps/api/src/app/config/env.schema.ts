import { z } from 'zod'

const optionalNonEmptyString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
)

const optionalPostgresUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.url({ protocol: /^postgres(?:ql)?$/u }).optional(),
)

function roleOf(connectionString: string): string {
  return decodeURIComponent(new URL(connectionString).username)
}

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    // The API's only database connection: the sigma_app login role (ADR 0003).
    DATABASE_URL: optionalPostgresUrl,
    // Never used by the API; validated only so DATABASE_URL cannot reuse it.
    MIGRATOR_DATABASE_URL: optionalPostgresUrl,
    REDIS_URL: optionalNonEmptyString,
    DB_LOCK_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2000),
    CORS_ORIGINS: z.string().default('http://localhost:8080'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .superRefine((env, ctx) => {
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
  })

export type Env = z.infer<typeof envSchema>
