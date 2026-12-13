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

// Rule 03: local-only dev seeds print demo persona login details to stdout.
// Never executed in production (guarded above) and never read from runtime secrets.
const LOCAL_DEV_SEED_BANNER = `
================================================================================
  LOCAL DEVELOPMENT ONLY — DO NOT USE IN PRODUCTION
================================================================================
  Seeded demo persona credentials (BCrypt cost-12 hashes, AES-256-GCM ciphertexts
  using .env.example MFA_ENCRYPTION_KEY, and HMAC-SHA256 backup codes using
  .env.example BACKUP_CODE_PEPPER):

  Email                 Role           Local Password         TOTP Base32 Secret                 Backup Code
  --------------------- -------------- ---------------------- ---------------------------------- ------------
  alice@sigma.local     CUSTOMER       SigmaDev!Alice2026     SIGMADEVALICETOTPSECRET234567234   ALICE2026A
  bob@sigma.local       CUSTOMER       SigmaDev!Bob2026       SIGMADEVBOBTOTPSECRET23456723456   BOBDEV2026
  auditor@sigma.local   ADMIN_AUDITOR  SigmaDev!Auditor2026   SIGMADEVAUDITORTOTPSECRET2345672   AUDIT2026A
  staff@sigma.local     BANK_STAFF     SigmaDev!Staff2026     SIGMADEVSTAFFTOTPSECRET234567234   STAFF2026A
================================================================================

[database] Seeded accounts & reference data:
  - Low-Risk Alice  : alice@sigma.local    (Trust=88 LOW, SIGMA-000001 CURRENT $1250.0000, L_max $500.0000)
  - High-Risk Bob   : bob@sigma.local      (Trust=42 HIGH, SIGMA-000002 SAVINGS $500.0000, B_min $100.0000)
  - Admin Auditor   : auditor@sigma.local  (Audit & compliance persona; ADR 0013)
  - Bank Staff      : staff@sigma.local    (KYC & account operations persona)
  - Merchants       : UTIL-POWER-01 ($0.0000), TELECOM-FIBER-01 ($1.5000), UTIL-WATER-01 ($0.0000)
  - Opening balances posted as DEPOSIT journal pairs against CASH_CLEARING (balance = journal sum).
`

const packageDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const seedSqlPath = resolve(packageDir, '..', '..', '..', 'docs', 'database', 'seed.sql')
const seedSql = readFileSync(seedSqlPath, 'utf8')

const client = new Client({ connectionString: databaseUrl })

try {
  await client.connect()
  await client.query(seedSql)
  console.log('[database] Idempotent demo seed applied successfully.')
  process.stdout.write(LOCAL_DEV_SEED_BANNER)
} finally {
  await client.end()
}
