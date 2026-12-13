// Verifies that applying the committed Drizzle migrations (`db:bootstrap` +
// `db:migrate`) produces the exact same PostgreSQL 18 schema as
// `docs/database/schema.sql`, and guards against 63-byte truncated constraint
// names (F18, F25).
//
// Safe against existing databases and cluster roles:
//   - Connects to the maintenance `postgres` database, never `sigma_bank`.
//   - Creates two isolated scratch databases (`sigma_parity_mig_<pid>` and
//     `sigma_parity_sql_<pid>`) and always drops them in `finally`.
//   - Reuses existing MIGRATOR_DATABASE_URL / DATABASE_URL passwords when
//     present; otherwise preserves and restores any existing login-role password
//     hashes from `pg_authid` so local `.env` credentials are never clobbered.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Client } from 'pg'

const BUSINESS_SCHEMAS = [
  'auth_schema',
  'risk_schema',
  'accounts_schema',
  'ledger_schema',
  'audit_schema',
]
const LOGIN_ROLE_NAMES = ['sigma_migrator_login', 'sigma_app_login', 'sigma_reporting_login']
const SAFE_IDENTIFIER = /^[a-z0-9_]+$/u
const PG_DUMP_IMAGE = 'postgres:18-alpine'
const PG_DUMP_MAX_BUFFER = 16 * 1024 * 1024
const PG_NAMEDATALEN_LIMIT = 63

function fail(message) {
  console.error(`[database] db:check-parity: ${message}`)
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
  return url
}

function withDatabase(urlString, databaseName) {
  const url = new URL(urlString)
  url.pathname = `/${encodeURIComponent(databaseName)}`
  return url.toString()
}

function buildRoleUrl(adminUrl, roleName, password, databaseName) {
  const url = new URL(adminUrl)
  url.username = encodeURIComponent(roleName)
  url.password = encodeURIComponent(password)
  url.pathname = `/${encodeURIComponent(databaseName)}`
  return url.toString()
}

function detectPgDumpRunner() {
  const configured = process.env['PG_DUMP_BIN']
  if (configured) {
    return { mode: 'binary', bin: configured }
  }

  try {
    const versionOut = execFileSync('pg_dump', ['--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const match = /(\d+)(?:\.\d+)?/u.exec(versionOut)
    if (match && Number(match[1]) >= 18) {
      return { mode: 'binary', bin: 'pg_dump' }
    }
  } catch {
    // Fall through to Docker postgres:18-alpine image.
  }

  try {
    execFileSync('docker', ['--version'], { stdio: 'ignore' })
    return { mode: 'docker', image: PG_DUMP_IMAGE }
  } catch {
    fail(
      'PostgreSQL 18 `pg_dump` is required (either install PostgreSQL 18 client tools, set PG_DUMP_BIN, or have Docker available).',
    )
  }
}

function dumpSchema(runner, adminUrl, databaseName) {
  const parsed = new URL(adminUrl)
  const host = parsed.hostname || 'localhost'
  const port = parsed.port || '5432'
  const user = decodeURIComponent(parsed.username)
  const password = decodeURIComponent(parsed.password)

  const pgDumpArgs = [
    '-h',
    host,
    '-p',
    port,
    '-U',
    user,
    '-d',
    databaseName,
    '--schema-only',
    '--exclude-schema=drizzle',
  ]

  const childEnv = { ...process.env, PGPASSWORD: password }

  if (runner.mode === 'binary') {
    return execFileSync(runner.bin, pgDumpArgs, {
      encoding: 'utf8',
      env: childEnv,
      maxBuffer: PG_DUMP_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  }

  return execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'host',
      '-e',
      'PGPASSWORD',
      runner.image,
      'pg_dump',
      ...pgDumpArgs,
    ],
    {
      encoding: 'utf8',
      env: childEnv,
      maxBuffer: PG_DUMP_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
}

function normalizeSchemaDump(rawDump) {
  const filteredLines = rawDump
    .replaceAll('\r\n', '\n')
    .split('\n')
    .filter((line) => {
      if (line.startsWith('--')) {
        return false
      }
      if (line.startsWith('\\restrict ') || line.startsWith('\\unrestrict ')) {
        return false
      }
      return true
    })

  // Collapse runs of blank lines so formatting headers stripped above never
  // create spurious whitespace diffs.
  const collapsed = []
  let previousBlank = true
  for (const line of filteredLines) {
    const isBlank = line.trim() === ''
    if (isBlank && previousBlank) {
      continue
    }
    collapsed.push(line)
    previousBlank = isBlank
  }
  while (collapsed.length > 0 && collapsed.at(-1)?.trim() === '') {
    collapsed.pop()
  }
  return `${collapsed.join('\n')}\n`
}

function formatUnifiedDiff(migDump, sqlDump) {
  const tempDir = mkdtempSync(join(tmpdir(), 'sigma-schema-parity-'))
  try {
    const migPath = join(tempDir, 'migrations.sql')
    const sqlPath = join(tempDir, 'schema.sql')
    writeFileSync(migPath, migDump, 'utf8')
    writeFileSync(sqlPath, sqlDump, 'utf8')

    try {
      return execFileSync(
        'diff',
        [
          '-u',
          '--label',
          'migrations (db:bootstrap + db:migrate)',
          '--label',
          'docs/database/schema.sql',
          migPath,
          sqlPath,
        ],
        {
          encoding: 'utf8',
          maxBuffer: PG_DUMP_MAX_BUFFER,
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'status' in error &&
        error.status === 1 &&
        'stdout' in error &&
        typeof error.stdout === 'string'
      ) {
        return error.stdout
      }
      throw error
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

const adminUrl = process.env['DATABASE_ADMIN_URL']
if (!adminUrl) {
  fail('DATABASE_ADMIN_URL (a superuser connection) is required.')
}
parsePostgresUrl('DATABASE_ADMIN_URL', adminUrl)

const runner = detectPgDumpRunner()
const packageDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const bootstrapScript = resolve(packageDir, 'scripts', 'bootstrap-roles.mjs')
const migrateScript = resolve(packageDir, 'scripts', 'migrate.mjs')
const schemaSqlPath = resolve(packageDir, '..', '..', '..', 'docs', 'database', 'schema.sql')
const schemaSql = readFileSync(schemaSqlPath, 'utf8')

const suffix = `${process.pid}`
const migDb = `sigma_parity_mig_${suffix}`
const sqlDb = `sigma_parity_sql_${suffix}`
if (!SAFE_IDENTIFIER.test(migDb) || !SAFE_IDENTIFIER.test(sqlDb)) {
  fail('Invalid scratch database identifier generated.')
}

const maintenanceUrl = withDatabase(adminUrl, 'postgres')
const adminClient = new Client({ connectionString: maintenanceUrl })
const savedRolePasswords = new Map()
let shouldRestorePasswords = false

try {
  await adminClient.connect()

  const {
    rows: [session],
  } = await adminClient.query(
    'SELECT rolsuper AS superuser FROM pg_roles WHERE rolname = current_user',
  )
  if (!session?.superuser) {
    fail('DATABASE_ADMIN_URL must connect as a superuser.')
  }

  const hasExistingRoleUrls =
    Boolean(process.env['MIGRATOR_DATABASE_URL']) && Boolean(process.env['DATABASE_URL'])

  let migDatabaseUrl
  let appDatabaseUrl
  let reportingDatabaseUrl

  if (hasExistingRoleUrls) {
    parsePostgresUrl('MIGRATOR_DATABASE_URL', process.env['MIGRATOR_DATABASE_URL'])
    parsePostgresUrl('DATABASE_URL', process.env['DATABASE_URL'])
    migDatabaseUrl = withDatabase(process.env['MIGRATOR_DATABASE_URL'], migDb)
    appDatabaseUrl = withDatabase(process.env['DATABASE_URL'], migDb)
    if (process.env['REPORTING_DATABASE_URL']) {
      parsePostgresUrl('REPORTING_DATABASE_URL', process.env['REPORTING_DATABASE_URL'])
      reportingDatabaseUrl = withDatabase(process.env['REPORTING_DATABASE_URL'], migDb)
    }
  } else {
    // Preserve any existing cluster-wide login role password hashes so standalone
    // runs never break a developer's local `.env` credentials.
    const { rows: existingRoles } = await adminClient.query(
      'SELECT rolname, rolpassword FROM pg_authid WHERE rolname = ANY($1::text[])',
      [LOGIN_ROLE_NAMES],
    )
    for (const row of existingRoles) {
      savedRolePasswords.set(row.rolname, row.rolpassword)
    }
    shouldRestorePasswords = savedRolePasswords.size > 0

    const scratchPassword = randomBytes(18).toString('base64url')
    migDatabaseUrl = buildRoleUrl(adminUrl, 'sigma_migrator_login', scratchPassword, migDb)
    appDatabaseUrl = buildRoleUrl(adminUrl, 'sigma_app_login', scratchPassword, migDb)
    reportingDatabaseUrl = buildRoleUrl(adminUrl, 'sigma_reporting_login', scratchPassword, migDb)
  }

  await adminClient.query(`CREATE DATABASE ${adminClient.escapeIdentifier(migDb)}`)
  await adminClient.query(`CREATE DATABASE ${adminClient.escapeIdentifier(sqlDb)}`)

  const migEnv = {
    ...process.env,
    DATABASE_ADMIN_URL: withDatabase(adminUrl, migDb),
    MIGRATOR_DATABASE_URL: migDatabaseUrl,
    DATABASE_URL: appDatabaseUrl,
  }
  if (reportingDatabaseUrl) {
    migEnv['REPORTING_DATABASE_URL'] = reportingDatabaseUrl
  } else {
    delete migEnv['REPORTING_DATABASE_URL']
  }

  execFileSync(process.execPath, [bootstrapScript], {
    cwd: packageDir,
    env: migEnv,
    stdio: 'inherit',
  })

  execFileSync(process.execPath, [migrateScript], {
    cwd: packageDir,
    env: migEnv,
    stdio: 'inherit',
  })

  // Apply authoritative docs/database/schema.sql to the second scratch database.
  const sqlClient = new Client({ connectionString: withDatabase(adminUrl, sqlDb) })
  try {
    await sqlClient.connect()
    await sqlClient.query(schemaSql)
  } finally {
    await sqlClient.end()
  }

  // Guard F25: verify zero constraints in the migrated DB hit PostgreSQL's
  // 63-byte identifier truncation boundary (NAMEDATALEN - 1).
  const migInspectClient = new Client({ connectionString: withDatabase(adminUrl, migDb) })
  try {
    await migInspectClient.connect()
    const { rows: truncatedConstraints } = await migInspectClient.query(
      `SELECT n.nspname AS schema_name,
              t.relname AS table_name,
              c.conname AS constraint_name,
              octet_length(c.conname) AS byte_length
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = ANY($1::text[])
          AND octet_length(c.conname) >= $2
        ORDER BY n.nspname, t.relname, c.conname`,
      [BUSINESS_SCHEMAS, PG_NAMEDATALEN_LIMIT],
    )
    if (truncatedConstraints.length > 0) {
      console.error(
        `[database] db:check-parity: Found ${truncatedConstraints.length} constraint(s) with >= ${PG_NAMEDATALEN_LIMIT}-byte names (possible silent PostgreSQL truncation, F25):`,
      )
      for (const row of truncatedConstraints) {
        console.error(
          `  - ${row.schema_name}.${row.table_name}: "${row.constraint_name}" (${row.byte_length} bytes)`,
        )
      }
      process.exitCode = 1
      throw new Error('Truncated constraint names detected.')
    }
  } finally {
    await migInspectClient.end()
  }

  const rawMigDump = dumpSchema(runner, adminUrl, migDb)
  const rawSqlDump = dumpSchema(runner, adminUrl, sqlDb)
  const normalizedMigDump = normalizeSchemaDump(rawMigDump)
  const normalizedSqlDump = normalizeSchemaDump(rawSqlDump)

  if (normalizedMigDump !== normalizedSqlDump) {
    const diffOutput = formatUnifiedDiff(normalizedMigDump, normalizedSqlDump)
    console.error(
      '[database] db:check-parity: Drift detected between Drizzle migrations and docs/database/schema.sql:',
    )
    console.error(diffOutput)
    process.exitCode = 1
    throw new Error('Schema parity drift detected.')
  }

  const lineCount = normalizedMigDump.split('\n').length - 1
  console.log(
    `[database] db:check-parity: PASS — migrations and docs/database/schema.sql match (${lineCount} normalized DDL lines, 0 truncated constraints).`,
  )
} catch (error) {
  if (!process.exitCode) {
    console.error(
      `[database] db:check-parity: ${error instanceof Error ? error.message : String(error)}`,
    )
    process.exitCode = 1
  }
} finally {
  if (shouldRestorePasswords) {
    for (const [roleName, rolpassword] of savedRolePasswords.entries()) {
      const passwordClause = rolpassword === null ? 'NULL' : adminClient.escapeLiteral(rolpassword)
      await adminClient
        .query(`ALTER ROLE ${adminClient.escapeIdentifier(roleName)} PASSWORD ${passwordClause}`)
        .catch(() => {})
    }
  }
  await adminClient
    .query(`DROP DATABASE IF EXISTS ${adminClient.escapeIdentifier(migDb)} WITH (FORCE)`)
    .catch(() => {})
  await adminClient
    .query(`DROP DATABASE IF EXISTS ${adminClient.escapeIdentifier(sqlDb)} WITH (FORCE)`)
    .catch(() => {})
  await adminClient.end().catch(() => {})
}
