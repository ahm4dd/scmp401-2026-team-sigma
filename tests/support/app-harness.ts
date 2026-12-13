import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { Test } from '@nestjs/testing'
import { Client, Pool } from 'pg'
import request from 'supertest'

import { AppModule } from '@/app/app.module.js'
import { REDIS_TOKEN } from '@/app/redis/redis.tokens.js'
import { configureApp } from '@/create-app.js'
import { ACCOUNT_LEDGER_PORT_TOKEN } from '@/modules/accounts/application/ports/account-ledger.port.js'
import { FIELD_CRYPTO_TOKEN } from '@/modules/auth/application/ports/field-crypto.port.js'
import { NOTIFICATION_DISPATCHER_TOKEN } from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import { PASSWORD_HASHER_TOKEN } from '@/modules/auth/application/ports/password-hasher.port.js'
import { OutboxWorkerService } from '@/modules/outbox/application/services/outbox-worker.service.js'
import { PAYMENT_GATEWAY_PORT_TOKEN } from '@/modules/payments/application/ports/payment-gateway.port.js'
import { RISK_EVALUATION_PORT_TOKEN } from '@/modules/risk/application/ports/risk-evaluation.port.js'

import type { AccountLedgerPort } from '@/modules/accounts/application/ports/account-ledger.port.js'
import type { FieldCryptoPort } from '@/modules/auth/application/ports/field-crypto.port.js'
import type {
  LockoutNoticeDispatchInput,
  MfaRecoveryNoticeDispatchInput,
  NotificationDispatcherPort,
  PasswordResetDispatchInput,
} from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import type { PasswordHasherPort } from '@/modules/auth/application/ports/password-hasher.port.js'
import type { PaymentGatewayPort } from '@/modules/payments/application/ports/payment-gateway.port.js'
import type { RiskEvaluationPort } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Redis } from 'ioredis'

/** Required secrets; CI provides them, local runs fall back to the same test-only values. */
const REQUIRED_ENV_DEFAULTS: Readonly<Record<string, string>> = {
  JWT_SECRET: 'test-secret-key-min-32-characters-long',
  COOKIE_SECRET: 'test-cookie-secret-min-32-characters-long',
  MFA_ENCRYPTION_KEY: 'dGVzdC1tZmEtZW5jcnlwdGlvbi1rZXktMzItYnl0ZXM=',
  BACKUP_CODE_PEPPER: 'test-backup-code-pepper-min-32-chars',
}

/**
 * Captures what the notification adapter would send. The password-reset token is delivered only
 * through this port (stored as a SHA-256 hash, never returned over HTTP), so recording the
 * dispatch is the app's own mechanism for a test to obtain it, exactly as the auth e2e does.
 */
export class NotificationSpy implements NotificationDispatcherPort {
  readonly passwordResets: PasswordResetDispatchInput[] = []
  readonly lockoutNotices: LockoutNoticeDispatchInput[] = []
  readonly mfaRecoveryNotices: MfaRecoveryNoticeDispatchInput[] = []

  dispatchPasswordResetToken(input: PasswordResetDispatchInput): Promise<void> {
    this.passwordResets.push(input)
    return Promise.resolve()
  }

  dispatchLockoutNotice(input: LockoutNoticeDispatchInput): Promise<void> {
    this.lockoutNotices.push(input)
    return Promise.resolve()
  }

  dispatchMfaRecoveryNotice(input: MfaRecoveryNoticeDispatchInput): Promise<void> {
    this.mfaRecoveryNotices.push(input)
    return Promise.resolve()
  }
}

export interface OutboxDrainScope {
  readonly eventIds?: readonly string[]
  readonly aggregateIds?: readonly string[]
  readonly accountIds?: readonly string[]
}

export interface BootOptions {
  /** Short suite label; part of the throttle-bucket prefix so parallel files never share buckets. */
  readonly suite: string
  /** Extra environment applied for this app instance only, restored by `close()`. */
  readonly env?: Readonly<Record<string, string>>
  /** Replaces the payment gateway port (SR-3.5) with a deterministic stub. */
  readonly gateway?: PaymentGatewayPort
}

export interface RtmHarness {
  readonly app: NestExpressApplication
  /** Direct SQL as the application login role (`DATABASE_URL`, `sigma_app_login`). */
  readonly pool: Pool
  readonly redis: Redis
  readonly riskPort: RiskEvaluationPort
  readonly accountLedgerPort: AccountLedgerPort
  readonly fieldCrypto: FieldCryptoPort
  readonly notifications: NotificationSpy
  /** Pepper the app keys backup-code hashes with (HMAC-SHA-256), so fixtures can seed valid codes. */
  readonly backupCodePepper: string
  /** Shared password of every fixture user, hashed once (BCrypt-12 is slow). */
  readonly password: string
  readonly passwordHash: string
  http(): ReturnType<typeof request>
  /**
   * Runs the outbox worker until none of the caller's own events (by event, aggregate or account
   * id) is PENDING, or a wall-clock deadline passes. Polls the table, never sleeps.
   */
  drainOutbox(scope: OutboxDrainScope): Promise<void>
  close(): Promise<void>
}

/** Wall-clock budget for `drainOutbox`, like `waitForQueue` it is time-based, not a round count. */
const DRAIN_DEADLINE_MS = 20_000
const SEED_SQL_URL = new URL('../../docs/database/seed.sql', import.meta.url)
/** Same advisory lock the existing e2e specs take, so concurrent files seed one at a time. */
const SEED_ADVISORY_LOCK = 401_001

/**
 * Makes sure the seeded baseline (genesis audit entry, merchants, gl accounts) exists, exactly as
 * the existing API e2e specs do, before this suite's first audit row. `seed.sql` is idempotent;
 * it runs as the migrator login role (`MIGRATOR_DATABASE_URL`) because it writes reference data
 * the application role may not. Suites never depend on the seeded personas, only on this
 * baseline. Seeding first keeps the genesis `system.seeded` row (prev_hash = 0...0) from landing
 * after this suite's own audit rows. It cannot stop the specs that do not seed from writing audit
 * rows before a later seed, so the genesis row may still sit mid-chain on a fresh database; the
 * S17 chain window therefore starts strictly after the latest genesis row.
 */
async function ensureSeedBaseline(): Promise<void> {
  const migratorUrl = process.env['MIGRATOR_DATABASE_URL']
  if (!migratorUrl) {
    throw new Error('MIGRATOR_DATABASE_URL is required to apply the idempotent seed baseline.')
  }
  const client = new Client({ connectionString: migratorUrl })
  await client.connect()
  try {
    await client.query('SELECT pg_advisory_lock($1)', [SEED_ADVISORY_LOCK])
    await client.query(readFileSync(fileURLToPath(SEED_SQL_URL), 'utf8'))
  } finally {
    // Ending the session releases the session-level advisory lock.
    await client.end()
  }
}

function requireDatabaseUrl(): string {
  const url = process.env['DATABASE_URL']
  if (!url) {
    throw new Error('DATABASE_URL must point at the migrated database to run the RTM suites.')
  }
  return url
}

/**
 * Boots the real `AppModule` exactly as `main.ts` does (`configureApp`), connected as the
 * application login role. Every instance gets its own `RATE_LIMIT_KEY_PREFIX` (the throttler
 * reads it per request in `NODE_ENV=test`), and a default ceiling high enough that fixture
 * set-up never self-throttles; a suite lowers it only for the throttle test itself.
 */
export async function bootApp(options: BootOptions): Promise<RtmHarness> {
  const previous = new Map<string, string | undefined>()
  const setEnv = (key: string, value: string): void => {
    if (!previous.has(key)) {
      previous.set(key, process.env[key])
    }
    process.env[key] = value
  }

  for (const [key, fallback] of Object.entries(REQUIRED_ENV_DEFAULTS)) {
    if (!process.env[key]) {
      setEnv(key, fallback)
    }
  }
  setEnv('RATE_LIMIT_KEY_PREFIX', `${globalThis.e2ePrefix}:${options.suite}:${randomUUID()}`)
  setEnv('RATE_LIMIT_AUTH_MAX', '200')
  setEnv('RATE_LIMIT_DEFAULT_MAX', '10000')
  for (const [key, value] of Object.entries(options.env ?? {})) {
    setEnv(key, value)
  }

  await ensureSeedBaseline()

  const notifications = new NotificationSpy()
  const builder = Test.createTestingModule({ imports: [AppModule] })
  builder.overrideProvider(NOTIFICATION_DISPATCHER_TOKEN).useValue(notifications)
  if (options.gateway) {
    builder.overrideProvider(PAYMENT_GATEWAY_PORT_TOKEN).useValue(options.gateway)
  }
  const moduleRef = await builder.compile()
  const app = moduleRef.createNestApplication<NestExpressApplication>()
  configureApp(app)
  await app.init()

  const redisClient = app.get<Redis | null>(REDIS_TOKEN)
  if (redisClient === null) {
    throw new Error('Redis must be configured to run the RTM suites.')
  }
  if (redisClient.status === 'wait') {
    await redisClient.connect()
  }

  const passwordHasher = app.get<PasswordHasherPort>(PASSWORD_HASHER_TOKEN)
  const password = `Rtm!${randomUUID()}`
  const passwordHash = await passwordHasher.hash(password)
  const outboxWorker = app.get(OutboxWorkerService)
  const pool = new Pool({ connectionString: requireDatabaseUrl(), max: 4 })

  return {
    app,
    pool,
    redis: redisClient,
    riskPort: app.get<RiskEvaluationPort>(RISK_EVALUATION_PORT_TOKEN),
    accountLedgerPort: app.get<AccountLedgerPort>(ACCOUNT_LEDGER_PORT_TOKEN),
    fieldCrypto: app.get<FieldCryptoPort>(FIELD_CRYPTO_TOKEN),
    notifications,
    backupCodePepper: process.env['BACKUP_CODE_PEPPER'] ?? '',
    password,
    passwordHash,
    http: () => request(app.getHttpServer()),
    async drainOutbox(scope) {
      const eventIds = scope.eventIds ?? []
      const aggregateIds = scope.aggregateIds ?? []
      const accountIds = scope.accountIds ?? []
      if (eventIds.length + aggregateIds.length + accountIds.length === 0) {
        throw new TypeError('drainOutbox needs at least one event, aggregate or account id.')
      }
      const deadline = performance.now() + DRAIN_DEADLINE_MS
      while (performance.now() < deadline) {
        // oxlint-disable-next-line no-await-in-loop -- batches must run strictly one after another
        await outboxWorker.processBatch(200)
        // The batch may be a no-op (empty queue, or the interval poller holds the worker), so only
        // the table can tell whether the caller's own events are audited. Other suites' rows are
        // irrelevant: they keep arriving and must not delay this wait.
        // oxlint-disable-next-line no-await-in-loop -- each check follows the batch before it
        const pending = await pool.query<{ pending: string }>(
          `SELECT count(*)::text AS pending FROM audit_schema.outbox_events
            WHERE status = 'PENDING'
              AND (event_id = ANY($1::uuid[]) OR aggregate_id = ANY($2::uuid[])
                   OR payload->'audit'->>'accountId' = ANY($3::text[]))`,
          [eventIds, aggregateIds, accountIds],
        )
        if (pending.rows[0]?.pending === '0') {
          return
        }
      }
      throw new Error(
        `The outbox worker did not audit the caller's events within ${DRAIN_DEADLINE_MS} ms.`,
      )
    },
    async close() {
      await app.close()
      await pool.end()
      for (const [key, value] of previous) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    },
  }
}
