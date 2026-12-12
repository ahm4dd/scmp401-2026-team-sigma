import { Global, Inject, Module, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { createDatabaseClient } from '@workspace/database'
import { Pool } from 'pg'

import { DB_POOL_TOKEN, DB_TOKEN, REPORTING_DB_POOL_TOKEN } from './database.tokens.js'
import { createAndInstallRoleVerifier, REPORTING_GROUP_ROLE } from './runtime-role.js'

import type { DatabaseRoleVerifier } from './runtime-role.js'
import type { Env } from '@/app/config/env.schema.js'
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import type { DatabaseClient, DatabaseConnection } from '@workspace/database'

const DB_CONNECTION_TOKEN = Symbol('DB_CONNECTION_TOKEN')
const REPORTING_CONNECTION_TOKEN = Symbol('REPORTING_CONNECTION_TOKEN')

interface GatedDatabaseConnection extends DatabaseConnection {
  readonly verifier: DatabaseRoleVerifier
}

interface GatedReportingConnection {
  readonly pool: Pool
  readonly verifier: DatabaseRoleVerifier
}

@Global()
@Module({
  providers: [
    {
      provide: DB_CONNECTION_TOKEN,
      inject: [ConfigService],
      useFactory: (configService: ConfigService<Env, true>): GatedDatabaseConnection | null => {
        const nodeEnv = configService.get('NODE_ENV', { infer: true })
        const skipInfra = configService.get('SKIP_INFRA', { infer: true })
        if (skipInfra && nodeEnv !== 'production') {
          return null
        }
        const connectionString = configService.get('DATABASE_URL', { infer: true })
        if (!connectionString) {
          return null
        }
        const connection = createDatabaseClient({ connectionString })
        const verifier = createAndInstallRoleVerifier(connection.pool, nodeEnv)
        return { ...connection, verifier }
      },
    },
    {
      provide: REPORTING_CONNECTION_TOKEN,
      inject: [ConfigService],
      useFactory: (configService: ConfigService<Env, true>): GatedReportingConnection | null => {
        const nodeEnv = configService.get('NODE_ENV', { infer: true })
        const skipInfra = configService.get('SKIP_INFRA', { infer: true })
        if (skipInfra && nodeEnv !== 'production') {
          return null
        }
        const connectionString = configService.get('REPORTING_DATABASE_URL', { infer: true })
        if (!connectionString) {
          return null
        }
        const pool = new Pool({
          connectionString,
          max: 10,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 5000,
        })
        const verifier = createAndInstallRoleVerifier(pool, nodeEnv, {
          expectedGroupRole: REPORTING_GROUP_ROLE,
        })
        return { pool, verifier }
      },
    },
    {
      provide: DB_TOKEN,
      inject: [DB_CONNECTION_TOKEN],
      useFactory: (connection: GatedDatabaseConnection | null): DatabaseClient | null =>
        connection?.db ?? null,
    },
    {
      provide: DB_POOL_TOKEN,
      inject: [DB_CONNECTION_TOKEN],
      useFactory: (connection: GatedDatabaseConnection | null): Pool | null =>
        connection?.pool ?? null,
    },
    {
      provide: REPORTING_DB_POOL_TOKEN,
      inject: [REPORTING_CONNECTION_TOKEN],
      useFactory: (connection: GatedReportingConnection | null): Pool | null =>
        connection?.pool ?? null,
    },
  ],
  exports: [DB_TOKEN, DB_POOL_TOKEN, REPORTING_DB_POOL_TOKEN],
})
export class DatabaseModule implements OnModuleInit, OnModuleDestroy {
  readonly #reportingPool: Pool | null
  readonly #reportingConnection: GatedReportingConnection | null

  constructor(
    @Inject(DB_POOL_TOKEN)
    private readonly pool: Pool | null,
    @Inject(DB_CONNECTION_TOKEN)
    private readonly connection: GatedDatabaseConnection | null,
    private readonly configService: ConfigService<Env, true>,
    @Optional()
    @Inject(REPORTING_DB_POOL_TOKEN)
    reportingPool: Pool | null = null,
    @Optional()
    @Inject(REPORTING_CONNECTION_TOKEN)
    reportingConnection: GatedReportingConnection | null = null,
  ) {
    this.#reportingPool = reportingPool
    this.#reportingConnection = reportingConnection
  }

  async onModuleInit(): Promise<void> {
    const nodeEnv = this.configService.get('NODE_ENV', { infer: true })
    if (nodeEnv === 'production' && this.pool === null) {
      throw new Error(
        'Refusing to start in production: PostgreSQL pool is not configured (ADR 0003).',
      )
    }
    if (nodeEnv === 'production' && this.#reportingPool === null) {
      throw new Error(
        'Refusing to start in production: PostgreSQL reporting pool is not configured (ADR 0003).',
      )
    }

    if (this.pool) {
      // If a test overrode DB_POOL_TOKEN directly, attach a fresh verifier/gate to that pool.
      const verifier =
        this.connection !== null && this.pool === this.connection.pool
          ? this.connection.verifier
          : createAndInstallRoleVerifier(this.pool, nodeEnv)

      await verifier.verifyOnStartup()
    }

    if (this.#reportingPool) {
      const reportingVerifier =
        this.#reportingConnection !== null && this.#reportingPool === this.#reportingConnection.pool
          ? this.#reportingConnection.verifier
          : createAndInstallRoleVerifier(this.#reportingPool, nodeEnv, {
              expectedGroupRole: REPORTING_GROUP_ROLE,
            })

      await reportingVerifier.verifyOnStartup()
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.pool && typeof this.pool.end === 'function') {
      await this.pool.end()
    }
    if (this.#reportingPool && typeof this.#reportingPool.end === 'function') {
      await this.#reportingPool.end()
    }
  }
}
