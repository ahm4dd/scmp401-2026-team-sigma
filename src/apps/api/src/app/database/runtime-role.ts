import { AsyncLocalStorage } from 'node:async_hooks'

import type { Pool } from 'pg'

/** The default group role the API's transactional database session may inherit (ADR 0003). */
export const RUNTIME_GROUP_ROLE = 'sigma_app'

/** The read-only group role the API's administrative reporting pool may inherit (ADR 0003, ADR 0013). */
export const REPORTING_GROUP_ROLE = 'sigma_reporting'

const DEFAULT_PROD_ATTEMPTS = 5
const DEFAULT_PROD_RETRY_DELAY_MS = 250

export interface DatabaseSessionFacts {
  readonly sessionUser: string
  readonly currentUser?: string
  readonly superuser: boolean
  readonly createRole: boolean
  readonly createDb: boolean
  readonly replication: boolean
  readonly bypassRls: boolean
  /** Every role the session user is a member of, directly or transitively. */
  readonly memberOf: readonly string[]
  /** Application-schema relations/views/sequences owned directly or transitively. */
  readonly ownedObjects?: readonly string[]
}

export type RuntimeRoleCheck = 'verified' | 'unreachable'

export interface DatabaseRoleVerifierOptions {
  readonly nodeEnv: string
  readonly expectedGroupRole?: string
  readonly maxStartupAttempts?: number
  readonly retryDelayMs?: number
  readonly sleep?: (ms: number) => Promise<void>
}

function createRoleViolationError(message: string): Error {
  const error = new Error(message)
  error.name = 'DatabaseRoleViolationError'
  return error
}

const ELEVATED_ATTRIBUTES = [
  ['createRole', 'CREATEROLE'],
  ['createDb', 'CREATEDB'],
  ['replication', 'REPLICATION'],
  ['bypassRls', 'BYPASSRLS'],
] as const

const SESSION_FACTS_SQL = `
  SELECT r.rolname AS "sessionUser",
         current_user AS "currentUser",
         r.rolsuper AS "superuser",
         r.rolcreaterole AS "createRole",
         r.rolcreatedb AS "createDb",
         r.rolreplication AS "replication",
         r.rolbypassrls AS "bypassRls",
         COALESCE(
           ARRAY(
             SELECT g.rolname::text
               FROM pg_roles g
              WHERE g.oid <> r.oid AND pg_has_role(r.oid, g.oid, 'MEMBER')
              ORDER BY g.rolname
           ),
           '{}'
         ) AS "memberOf",
         COALESCE(
           ARRAY(
             SELECT n.nspname || '.' || c.relname
               FROM pg_class c
               JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname IN (
                'auth_schema',
                'accounts_schema',
                'ledger_schema',
                'risk_schema',
                'audit_schema'
              )
                AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
                AND (
                  c.relowner = r.oid
                  OR pg_has_role(r.oid, c.relowner, 'MEMBER')
                  OR c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
                )
              ORDER BY n.nspname, c.relname
           ),
           '{}'
         ) AS "ownedObjects"
    FROM pg_roles r
   WHERE r.rolname = session_user`

const gatedPools = new WeakSet<Pool>()
const verificationContext = new AsyncLocalStorage<DatabaseRoleVerifier>()

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

export function findRuntimeRoleViolations(
  facts: DatabaseSessionFacts,
  expectedGroupRole: string = RUNTIME_GROUP_ROLE,
): string[] {
  const violations: string[] = []
  if (facts.superuser) {
    violations.push(`${facts.sessionUser} is a superuser`)
  }
  for (const [attribute, label] of ELEVATED_ATTRIBUTES) {
    if (facts[attribute]) {
      violations.push(`${facts.sessionUser} has ${label}`)
    }
  }
  if (facts.currentUser !== undefined && facts.currentUser !== facts.sessionUser) {
    violations.push(`${facts.sessionUser} switched active role to ${facts.currentUser}`)
  }
  if (facts.ownedObjects !== undefined && facts.ownedObjects.length > 0) {
    violations.push(`${facts.sessionUser} owns schema object(s) [${facts.ownedObjects.join(', ')}]`)
  }
  if (facts.memberOf.length !== 1 || facts.memberOf[0] !== expectedGroupRole) {
    violations.push(
      `${facts.sessionUser} must be a member of ${expectedGroupRole} only, not [${facts.memberOf.join(', ')}]`,
    )
  }
  return violations
}

/**
 * Verifies the PostgreSQL runtime session obeys ADR 0003 least-privilege rules.
 * Captures `pool.query.bind(pool)` before any query/connect gate wraps `pool`,
 * so verification queries never recurse into the gate.
 */
export class DatabaseRoleVerifier {
  readonly #rawQuery: Pool['query']
  readonly #isProduction: boolean
  readonly #expectedGroupRole: string
  readonly #maxStartupAttempts: number
  readonly #retryDelayMs: number
  readonly #sleep: (ms: number) => Promise<void>
  #verified = false
  #permanentFailure: Error | null = null
  #inFlight: Promise<RuntimeRoleCheck> | null = null

  constructor(pool: Pool, options: DatabaseRoleVerifierOptions) {
    // Capture rawQuery before installPoolVerificationGate wraps pool.query / pool.connect.
    this.#rawQuery = pool.query.bind(pool)
    this.#isProduction = options.nodeEnv === 'production'
    this.#expectedGroupRole = options.expectedGroupRole ?? RUNTIME_GROUP_ROLE
    this.#maxStartupAttempts = Math.max(
      1,
      options.maxStartupAttempts ?? (this.#isProduction ? DEFAULT_PROD_ATTEMPTS : 1),
    )
    this.#retryDelayMs = Math.max(
      0,
      options.retryDelayMs ?? (this.#isProduction ? DEFAULT_PROD_RETRY_DELAY_MS : 0),
    )
    this.#sleep = options.sleep ?? defaultSleep
  }

  isVerified(): boolean {
    return this.#verified
  }

  getFailure(): Error | null {
    return this.#permanentFailure
  }

  async verifyOnStartup(): Promise<RuntimeRoleCheck> {
    if (!this.#isProduction) {
      const outcome = await this.#probeOnce()
      return outcome.status
    }

    let lastError: Error | undefined
    for (let attempt = 1; attempt <= this.#maxStartupAttempts; attempt += 1) {
      // Sequential bounded retry loop for transient startup unreachability in production.
      // oxlint-disable-next-line no-await-in-loop
      const outcome = await this.#probeOnce()
      if (outcome.status === 'verified') {
        return 'verified'
      }
      lastError = outcome.error
      if (attempt < this.#maxStartupAttempts && this.#retryDelayMs > 0) {
        // oxlint-disable-next-line no-await-in-loop
        await this.#sleep(this.#retryDelayMs)
      }
    }

    throw new Error(
      `Refusing to start in production: database role verification failed because PostgreSQL was unreachable after ${this.#maxStartupAttempts} attempt(s) (ADR 0003).`,
      { cause: lastError },
    )
  }

  async ensureVerified(): Promise<void> {
    if (this.#verified) {
      return
    }
    if (this.#permanentFailure !== null) {
      throw this.#permanentFailure
    }

    if (this.#inFlight === null) {
      this.#inFlight = this.#runEnsure().finally(() => {
        this.#inFlight = null
      })
    }

    await this.#inFlight
  }

  async #runEnsure(): Promise<RuntimeRoleCheck> {
    const outcome = await this.#probeOnce()
    if (outcome.status === 'unreachable') {
      throw outcome.error
    }
    return 'verified'
  }

  async #probeOnce(): Promise<
    { readonly status: 'verified' } | { readonly status: 'unreachable'; readonly error: Error }
  > {
    if (this.#verified) {
      return { status: 'verified' }
    }
    if (this.#permanentFailure !== null) {
      throw this.#permanentFailure
    }

    let facts: DatabaseSessionFacts | undefined
    try {
      const executeRaw = this.#rawQuery as unknown as <T>(sql: string) => Promise<{ rows: T[] }>
      const { rows } = await verificationContext.run(this, () =>
        executeRaw<DatabaseSessionFacts>(SESSION_FACTS_SQL),
      )
      facts = rows[0]
    } catch (error) {
      return { status: 'unreachable', error: toError(error) }
    }

    if (facts === undefined) {
      const failure = createRoleViolationError(
        'Refusing to start: the API database session role could not be resolved.',
      )
      this.#permanentFailure = failure
      throw failure
    }

    const violations = findRuntimeRoleViolations(facts, this.#expectedGroupRole)
    if (violations.length > 0) {
      const failure = createRoleViolationError(
        `Refusing to start: the API database session violates ADR 0003: ${violations.join('; ')}.`,
      )
      this.#permanentFailure = failure
      throw failure
    }

    this.#verified = true
    return { status: 'verified' }
  }
}

const noopDone = (): void => {
  // No-op pool client release callback when verification fails before checkout.
}

async function runQueryWithCallback(
  verifier: DatabaseRoleVerifier,
  rawQuery: Pool['query'],
  args: readonly unknown[],
  callback: (err: Error | null, result?: unknown) => void,
): Promise<void> {
  try {
    await verifier.ensureVerified()
  } catch (error) {
    callback(toError(error))
    return
  }

  try {
    ;(rawQuery as (...callArgs: unknown[]) => unknown)(...args)
  } catch (syncError) {
    callback(toError(syncError))
  }
}

async function runConnectWithCallback(
  verifier: DatabaseRoleVerifier,
  rawConnect: Pool['connect'],
  args: readonly unknown[],
  callback: (err: Error | undefined, client?: unknown, done?: (release?: unknown) => void) => void,
): Promise<void> {
  try {
    await verifier.ensureVerified()
  } catch (error) {
    callback(toError(error), undefined, noopDone)
    return
  }

  try {
    ;(rawConnect as (...callArgs: unknown[]) => unknown)(...args)
  } catch (syncError) {
    callback(toError(syncError), undefined, noopDone)
  }
}

/**
 * Wraps `pool.query` and `pool.connect` so application queries cannot execute until
 * `verifier.ensureVerified()` succeeds. Preserves both Promise and callback overloads.
 */
export function installPoolVerificationGate(pool: Pool, verifier: DatabaseRoleVerifier): void {
  if (gatedPools.has(pool)) {
    return
  }
  gatedPools.add(pool)

  const rawQuery = pool.query.bind(pool)
  const rawConnect = typeof pool.connect === 'function' ? pool.connect.bind(pool) : undefined

  pool.query = ((...args: unknown[]) => {
    if (verificationContext.getStore() === verifier) {
      return (rawQuery as (...callArgs: unknown[]) => unknown)(...args)
    }

    const maybeCallback = args.at(-1)
    if (typeof maybeCallback === 'function') {
      const callback = maybeCallback as (err: Error | null, result?: unknown) => void
      void runQueryWithCallback(verifier, rawQuery, args, callback)
      return
    }

    return verifier
      .ensureVerified()
      .then(() => (rawQuery as (...callArgs: unknown[]) => Promise<unknown>)(...args))
  }) as Pool['query']

  if (rawConnect !== undefined) {
    pool.connect = ((...args: unknown[]) => {
      if (verificationContext.getStore() === verifier) {
        return (rawConnect as (...callArgs: unknown[]) => unknown)(...args)
      }

      const maybeCallback = args[0]
      if (typeof maybeCallback === 'function') {
        const callback = maybeCallback as (
          err: Error | undefined,
          client?: unknown,
          done?: (release?: unknown) => void,
        ) => void
        void runConnectWithCallback(verifier, rawConnect, args, callback)
        return
      }

      return verifier
        .ensureVerified()
        .then(() => (rawConnect as (...callArgs: unknown[]) => Promise<unknown>)(...args))
    }) as Pool['connect']
  }
}

/**
 * Creates a `DatabaseRoleVerifier` (capturing `rawQuery` first) and installs the
 * `pool.query`/`pool.connect` gate on `pool`.
 */
export function createAndInstallRoleVerifier(
  pool: Pool,
  nodeEnv: string,
  options: Omit<DatabaseRoleVerifierOptions, 'nodeEnv'> = {},
): DatabaseRoleVerifier {
  const verifier = new DatabaseRoleVerifier(pool, { ...options, nodeEnv })
  installPoolVerificationGate(pool, verifier)
  return verifier
}

/**
 * One-shot role verification helper. In non-production, returns `'unreachable'` on
 * connectivity failure while throwing `DatabaseRoleViolationError` on privilege violations.
 */
export async function assertRuntimeDatabaseRole(
  pool: Pool,
  expectedGroupRole: string = RUNTIME_GROUP_ROLE,
): Promise<RuntimeRoleCheck> {
  const verifier = new DatabaseRoleVerifier(pool, {
    nodeEnv: 'development',
    expectedGroupRole,
  })
  return verifier.verifyOnStartup()
}
