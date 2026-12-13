import type { Pool, PoolClient } from 'pg'

/** SQLSTATE 42501: the role lacks the table or column privilege. */
export const INSUFFICIENT_PRIVILEGE = '42501'

/** SQLSTATE 23000: raised by the immutable-column triggers (#74). */
export const INTEGRITY_CONSTRAINT_VIOLATION = '23000'

function sqlStateOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const { code } = error as { code: unknown }
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

/**
 * Runs `sql` inside a savepoint and returns the SQLSTATE it failed with, or
 * `undefined` when it succeeded. The surrounding transaction stays usable.
 */
export async function sqlStateFor(
  client: PoolClient,
  sql: string,
  values: readonly unknown[] = [],
): Promise<string | undefined> {
  await client.query('SAVEPOINT privilege_probe')
  try {
    await client.query(sql, [...values])
    await client.query('RELEASE SAVEPOINT privilege_probe')
    return undefined
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT privilege_probe')
    return sqlStateOf(error)
  }
}

/** Runs `work` in a transaction that is always rolled back, so probes leave no rows. */
export async function withRolledBackTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    return await work(client)
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
}
