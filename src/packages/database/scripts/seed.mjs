import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Client } from 'pg'

if (process.env['NODE_ENV'] === 'production') {
  console.error('[database] Refusing to execute demo seed in NODE_ENV=production.')
  process.exit(1)
}

// Seeds write as the schema owner (sigma_migrator), never as the API role (ADR 0003).
const databaseUrl = process.env['MIGRATOR_DATABASE_URL']
if (!databaseUrl) {
  console.error('[database] MIGRATOR_DATABASE_URL environment variable is required to run db:seed.')
  process.exit(1)
}

const packageDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const seedSqlPath = resolve(packageDir, '..', '..', '..', 'docs', 'database', 'seed.sql')
const seedSql = readFileSync(seedSqlPath, 'utf8')

const client = new Client({ connectionString: databaseUrl })

try {
  await client.connect()
  await client.query(seedSql)
  console.log('[database] Idempotent demo seed applied successfully.')
  console.log('[database] Seeded local-only demo personas (BCrypt cost-12 hashes stored in DB):')
  console.log(
    '  - Low-Risk Alice : alice@sigma.local   (CUSTOMER, Trust=88 LOW,  SIGMA-000001 CURRENT $1250.0000, L_max $500.0000)',
  )
  console.log(
    '  - High-Risk Bob  : bob@sigma.local     (CUSTOMER, Trust=42 HIGH, SIGMA-000002 SAVINGS $500.0000, B_min $100.0000)',
  )
  console.log('  - Admin Auditor  : auditor@sigma.local (ADMIN_AUDITOR)')
  console.log('  - Bank Staff     : staff@sigma.local   (BANK_STAFF)')
  console.log(
    '  - Merchants      : UTIL-POWER-01 ($0.0000), TELECOM-FIBER-01 ($1.5000), UTIL-WATER-01 ($0.0000)',
  )
  console.log(
    '  - Opening balances posted as DEPOSIT journal pairs against CASH_CLEARING (balance = journal sum).',
  )
} finally {
  await client.end()
}
