import { Global, Inject, Module } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { createDatabaseClient } from '@workspace/database'

import { DB_POOL_TOKEN, DB_TOKEN } from './database.tokens.js'
import { assertRuntimeDatabaseRole } from './runtime-role.js'

import type { Env } from '@/app/config/env.schema.js'
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import type { DatabaseClient, DatabaseConnection } from '@workspace/database'
import type { Pool } from 'pg'

const DB_CONNECTION_TOKEN = Symbol('DB_CONNECTION_TOKEN')

@Global()
@Module({
  providers: [
    {
      provide: DB_CONNECTION_TOKEN,
      inject: [ConfigService],
      useFactory: (configService: ConfigService<Env, true>): DatabaseConnection | null => {
        if (configService.get('SKIP_INFRA', { infer: true })) {
          return null
        }
        const connectionString = configService.get('DATABASE_URL', { infer: true })
        if (!connectionString) {
          return null
        }
        return createDatabaseClient({ connectionString })
      },
    },
    {
      provide: DB_TOKEN,
      inject: [DB_CONNECTION_TOKEN],
      useFactory: (connection: DatabaseConnection | null): DatabaseClient | null =>
        connection?.db ?? null,
    },
    {
      provide: DB_POOL_TOKEN,
      inject: [DB_CONNECTION_TOKEN],
      useFactory: (connection: DatabaseConnection | null): Pool | null => connection?.pool ?? null,
    },
  ],
  exports: [DB_TOKEN, DB_POOL_TOKEN],
})
export class DatabaseModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Inject(DB_POOL_TOKEN)
    private readonly pool: Pool | null,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.pool) {
      await assertRuntimeDatabaseRole(this.pool)
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.pool) {
      await this.pool.end()
    }
  }
}
