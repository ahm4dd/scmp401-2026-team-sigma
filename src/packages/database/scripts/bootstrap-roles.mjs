// Provisions the ADR 0003 login roles for one database (local dev and CI).
//
// Group roles (NOLOGIN) carry the privileges that migrations grant:
//   sigma_migrator, sigma_app, sigma_reporting
// Login roles authenticate and inherit exactly one group role:
//   sigma_migrator_login -> sigma_migrator   (MIGRATOR_DATABASE_URL)
//   sigma_app_login      -> sigma_app        (DATABASE_URL)
//   sigma_reporting_login -> sigma_reporting (REPORTING_DATABASE_URL, optional)
//
// Passwords never live in migrations: each login role's password is read from
// its own connection string, so the URL the process uses is the only source.
// Role creation needs a superuser, so this script connects with
// DATABASE_ADMIN_URL. The API never receives that variable.
//
// Idempotent: safe to rerun; it converges roles, memberships, and grants.
import { Client } from 'pg'

const LOGIN_ROLES = [
  {
    group: 'sigma_migrator',
    login: 'sigma_migrator_login',
    urlEnv: 'MIGRATOR_DATABASE_URL',
    required: true,
    // Objects created by migrations must be owned by the group role, so the
    // session runs as sigma_migrator and its ALTER DEFAULT PRIVILEGES apply.
    sessionRole: 'sigma_migrator',
    databasePrivileges: 'CONNECT, CREATE',
  },
  {
    group: 'sigma_app',
    login: 'sigma_app_login',
    urlEnv: 'DATABASE_URL',
    required: true,
    sessionRole: null,
    databasePrivileges: 'CONNECT',
  },
  {
    group: 'sigma_reporting',
    login: 'sigma_reporting_login',
    urlEnv: 'REPORTING_DATABASE_URL',
    required: false,
    sessionRole: null,
    databasePrivileges: 'CONNECT',
  },
]

const ROLE_HARDENING = 'NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS'

function fail(message) {
  console.error(`[database] db:bootstrap: ${message}`)
  process.exit(1)
}

function parsePostgresUrl(name, value) {
  let url
  try {
    url = new URL(value)
  } catch {
    fail(`${name} is not a valid URL.`)
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
    fail(`${name} must use the postgres:// or postgresql:// scheme.`)
  }
  return {
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.replace(/^\//u, '')),
  }
}

const adminUrl = process.env['DATABASE_ADMIN_URL']
if (!adminUrl) {
  fail('DATABASE_ADMIN_URL (a superuser connection to the target database) is required.')
}
const admin = parsePostgresUrl('DATABASE_ADMIN_URL', adminUrl)

const plan = LOGIN_ROLES.map((role) => {
  const value = process.env[role.urlEnv]
  if (!value) {
    if (role.required) {
      fail(`${role.urlEnv} is required.`)
    }
    return { ...role, password: null, database: null }
  }
  const parsed = parsePostgresUrl(role.urlEnv, value)
  if (parsed.user !== role.login) {
    fail(
      `${role.urlEnv} must connect as ${role.login} (ADR 0003), not ${parsed.user || '<empty>'}.`,
    )
  }
  if (!parsed.password) {
    fail(`${role.urlEnv} must include a password for ${role.login}.`)
  }
  return { ...role, password: parsed.password, database: parsed.database }
})

for (const role of plan) {
  if (role.database !== null && role.database !== admin.database) {
    fail(
      `${role.urlEnv} targets database "${role.database}" but DATABASE_ADMIN_URL targets "${admin.database}".`,
    )
  }
}

const client = new Client({ connectionString: adminUrl })

try {
  await client.connect()

  const {
    rows: [session],
  } = await client.query(
    'SELECT current_database() AS database, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user',
  )
  if (!session?.superuser) {
    fail('DATABASE_ADMIN_URL must connect as a superuser; only role provisioning uses it.')
  }

  const database = client.escapeIdentifier(session.database)

  await client.query('BEGIN')

  for (const role of plan) {
    const group = client.escapeIdentifier(role.group)
    const login = client.escapeIdentifier(role.login)

    for (const name of [role.group, role.login]) {
      const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name])
      if (rowCount === 0) {
        await client.query(`CREATE ROLE ${client.escapeIdentifier(name)} NOLOGIN`)
      }
    }

    await client.query(`ALTER ROLE ${group} NOLOGIN ${ROLE_HARDENING}`)

    const password = role.password === null ? 'NULL' : client.escapeLiteral(role.password)
    await client.query(`ALTER ROLE ${login} LOGIN INHERIT ${ROLE_HARDENING} PASSWORD ${password}`)

    // A login role inherits exactly one group role; drop anything else.
    const { rows: memberships } = await client.query(
      `SELECT g.rolname
         FROM pg_auth_members m
         JOIN pg_roles g ON g.oid = m.roleid
         JOIN pg_roles u ON u.oid = m.member
        WHERE u.rolname = $1 AND g.rolname <> $2`,
      [role.login, role.group],
    )
    for (const membership of memberships) {
      await client.query(`REVOKE ${client.escapeIdentifier(membership.rolname)} FROM ${login}`)
    }

    const canSetRole = role.sessionRole === null ? 'FALSE' : 'TRUE'
    await client.query(`GRANT ${group} TO ${login} WITH INHERIT TRUE, SET ${canSetRole}`)

    const sessionRole =
      role.sessionRole === null
        ? 'RESET role'
        : `SET role = ${client.escapeLiteral(role.sessionRole)}`
    await client.query(`ALTER ROLE ${login} ${sessionRole}`)
  }

  await client.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC`)
  for (const role of LOGIN_ROLES) {
    await client.query(
      `GRANT ${role.databasePrivileges} ON DATABASE ${database} TO ${client.escapeIdentifier(role.group)}`,
    )
  }

  // Databases migrated before login roles existed have a drizzle journal owned
  // by the superuser; hand it to sigma_migrator so later migrations can record.
  const { rows: legacyJournal } = await client.query(
    `SELECT c.relname
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'drizzle' AND c.relkind = 'r'
        AND pg_get_userbyid(c.relowner) <> 'sigma_migrator'`,
  )
  const { rowCount: legacySchema } = await client.query(
    `SELECT 1 FROM pg_namespace
      WHERE nspname = 'drizzle' AND pg_get_userbyid(nspowner) <> 'sigma_migrator'`,
  )
  if (legacySchema > 0) {
    await client.query('ALTER SCHEMA drizzle OWNER TO sigma_migrator')
  }
  for (const table of legacyJournal) {
    await client.query(
      `ALTER TABLE drizzle.${client.escapeIdentifier(table.relname)} OWNER TO sigma_migrator`,
    )
  }

  await client.query('COMMIT')

  console.log(`[database] Login roles provisioned for database "${session.database}" (ADR 0003):`)
  for (const role of plan) {
    const state = role.password === null ? 'no password (cannot log in)' : 'password from env'
    console.log(`  - ${role.login} -> ${role.group} (${state})`)
  }
} catch (error) {
  await client.query('ROLLBACK').catch(() => {})
  throw error
} finally {
  await client.end()
}
