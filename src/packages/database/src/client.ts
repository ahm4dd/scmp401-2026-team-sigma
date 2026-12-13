import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

import * as schema from './schemas/index.js'

import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { PoolConfig } from 'pg'

export type DatabaseSchema = typeof schema
export type DatabaseClient = NodePgDatabase<DatabaseSchema>

export interface DatabaseConnection {
  db: DatabaseClient
  pool: Pool
}

export interface CreateDatabaseClientOptions {
  connectionString: string
  pool?: Omit<PoolConfig, 'connectionString'>
}

export function createDatabaseClient(options: CreateDatabaseClientOptions): DatabaseConnection {
  const pool = new Pool({
    connectionString: options.connectionString,
    max: options.pool?.max ?? 10,
    idleTimeoutMillis: options.pool?.idleTimeoutMillis ?? 30_000,
    connectionTimeoutMillis: options.pool?.connectionTimeoutMillis ?? 5000,
    ...options.pool,
  })

  const db = drizzle(pool, { schema })
  return { db, pool }
}
