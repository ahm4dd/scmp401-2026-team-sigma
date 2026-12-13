import type { Pool, PoolClient } from 'pg'

export interface RowLock {
  readonly pid: number
  /** Sessions waiting directly or transitively (lock queue) on this lock holder. */
  queuedBehind(): Promise<number>
  release(): Promise<void>
}

/**
 * Holds `SELECT ... FOR UPDATE` on one account row in a separate application-role session, so a
 * test can make concurrent requests provably queue on the row lock (ADR 0007) before releasing it.
 */
export async function holdAccountRowLock(pool: Pool, accountId: string): Promise<RowLock> {
  const client: PoolClient = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      'SELECT account_id FROM accounts_schema.accounts WHERE account_id = $1 FOR UPDATE',
      [accountId],
    )
    const pidResult = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    const pid = pidResult.rows[0]?.pid
    if (pid === undefined) {
      throw new TypeError('pg_backend_pid() returned no row.')
    }
    return {
      pid,
      async queuedBehind() {
        // The first waiter queues on the row's tuple lock and the second behind the first, so the
        // blocking chain is followed transitively (pg_blocking_pids lists the queue ahead).
        const result = await pool.query<{ queued: number }>(
          `WITH RECURSIVE chain AS (
             SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))
             UNION
             SELECT a.pid FROM pg_stat_activity a JOIN chain c ON c.pid = ANY(pg_blocking_pids(a.pid))
           ) SELECT count(*)::int AS queued FROM chain`,
          [pid],
        )
        return result.rows[0]?.queued ?? 0
      },
      async release() {
        try {
          await client.query('ROLLBACK')
        } finally {
          client.release()
        }
      },
    }
  } catch (error) {
    client.release()
    throw error
  }
}

/** Polls (no sleeping) until `expected` sessions queue on the lock or the deadline passes; returns the last count. */
export async function waitForQueue(
  lock: RowLock,
  expected: number,
  deadlineMs: number,
): Promise<number> {
  const deadline = performance.now() + deadlineMs
  let queued = await lock.queuedBehind()
  while (queued < expected && performance.now() < deadline) {
    // oxlint-disable-next-line no-await-in-loop -- bounded poll of a database condition
    queued = await lock.queuedBehind()
  }
  return queued
}
