import { Client } from 'pg'

/**
 * Database-level E2E support: opens a raw `pg` connection to the migrated
 * database named by DATABASE_URL, so specs can prove constraints and triggers
 * directly in PostgreSQL. Specs roll back their own work (or let a failing
 * COMMIT roll it back), so no rows outlive a test.
 */
export async function connectTestDatabase(
  envVar: 'DATABASE_URL' | 'MIGRATOR_DATABASE_URL' = 'DATABASE_URL',
): Promise<Client> {
  const connectionString = process.env[envVar]
  if (!connectionString) {
    throw new Error(`${envVar} must point at a migrated database to run database E2E specs.`)
  }
  const client = new Client({ connectionString })
  await client.connect()
  return client
}
