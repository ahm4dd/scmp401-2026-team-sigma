import type { Pool } from 'pg'

/** The only group role the API's database session may inherit (ADR 0003). */
export const RUNTIME_GROUP_ROLE = 'sigma_app'

export interface DatabaseSessionFacts {
  readonly sessionUser: string
  readonly superuser: boolean
  readonly createRole: boolean
  readonly createDb: boolean
  readonly replication: boolean
  readonly bypassRls: boolean
  /** Every role the session user is a member of, directly or transitively. */
  readonly memberOf: readonly string[]
}

export type RuntimeRoleCheck = 'verified' | 'unreachable'

const ELEVATED_ATTRIBUTES = [
  ['createRole', 'CREATEROLE'],
  ['createDb', 'CREATEDB'],
  ['replication', 'REPLICATION'],
  ['bypassRls', 'BYPASSRLS'],
] as const

const SESSION_FACTS_SQL = `
  SELECT r.rolname AS "sessionUser",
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
         ) AS "memberOf"
    FROM pg_roles r
   WHERE r.rolname = session_user`

export function findRuntimeRoleViolations(facts: DatabaseSessionFacts): string[] {
  const violations: string[] = []
  if (facts.superuser) {
    violations.push(`${facts.sessionUser} is a superuser`)
  }
  for (const [attribute, label] of ELEVATED_ATTRIBUTES) {
    if (facts[attribute]) {
      violations.push(`${facts.sessionUser} has ${label}`)
    }
  }
  if (facts.memberOf.length !== 1 || facts.memberOf[0] !== RUNTIME_GROUP_ROLE) {
    violations.push(
      `${facts.sessionUser} must be a member of ${RUNTIME_GROUP_ROLE} only, not [${facts.memberOf.join(', ')}]`,
    )
  }
  return violations
}

/**
 * Refuses to start the API on a privileged database session, so a superuser or
 * migrator connection string can never silently bypass the ADR 0003 grants.
 * An unreachable database does not block startup; `/health` reports it.
 */
export async function assertRuntimeDatabaseRole(pool: Pool): Promise<RuntimeRoleCheck> {
  let facts: DatabaseSessionFacts | undefined
  try {
    const { rows } = await pool.query<DatabaseSessionFacts>(SESSION_FACTS_SQL)
    facts = rows[0]
  } catch {
    return 'unreachable'
  }
  if (facts === undefined) {
    throw new Error('Refusing to start: the API database session role could not be resolved.')
  }

  const violations = findRuntimeRoleViolations(facts)
  if (violations.length > 0) {
    throw new Error(
      `Refusing to start: the API database session violates ADR 0003: ${violations.join('; ')}.`,
    )
  }
  return 'verified'
}
