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

const LOCAL_DEMO_PERSONAS = [
  {
    label: 'Low-Risk Alice',
    email: 'alice@sigma.local',
    role: 'CUSTOMER',
    password: 'SigmaDev!Alice2026',
    totpSecret: 'SIGMADEVALICETOTPSECRET234567234',
    backupCodes: ['ALICE2026A', 'ALICE2026B'],
    summary: 'Trust=88 LOW, SIGMA-000001 CURRENT $1250.0000, L_max $500.0000',
  },
  {
    label: 'High-Risk Bob',
    email: 'bob@sigma.local',
    role: 'CUSTOMER',
    password: 'SigmaDev!Bob2026',
    totpSecret: 'SIGMADEVBOBTOTPSECRET23456723456',
    backupCodes: ['BOBDEV2026', 'BOBDEV2027'],
    summary: 'Trust=42 HIGH, SIGMA-000002 SAVINGS $500.0000, B_min $100.0000',
  },
  {
    label: 'Admin Auditor',
    email: 'auditor@sigma.local',
    role: 'ADMIN_AUDITOR',
    password: 'SigmaDev!Auditor2026',
    totpSecret: 'SIGMADEVAUDITORTOTPSECRET2345672',
    backupCodes: ['AUDIT2026A'],
    summary: 'Audit & compliance read-only persona',
  },
  {
    label: 'Bank Staff',
    email: 'staff@sigma.local',
    role: 'BANK_STAFF',
    password: 'SigmaDev!Staff2026',
    totpSecret: 'SIGMADEVSTAFFTOTPSECRET234567234',
    backupCodes: ['STAFF2026A'],
    summary: 'KYC & account operations persona',
  },
]

const packageDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const seedSqlPath = resolve(packageDir, '..', '..', '..', 'docs', 'database', 'seed.sql')
const seedSql = readFileSync(seedSqlPath, 'utf8')

const client = new Client({ connectionString: databaseUrl })

try {
  await client.connect()
  await client.query(seedSql)
  console.log('[database] Idempotent demo seed applied successfully.')
  console.log('')
  console.log('================================================================================')
  console.log('  LOCAL DEVELOPMENT ONLY — DO NOT USE IN PRODUCTION')
  console.log('================================================================================')
  console.log('  Seeded demo persona credentials (BCrypt cost-12 hashes, AES-256-GCM ciphertexts')
  console.log('  using .env.example MFA_ENCRYPTION_KEY, and HMAC-SHA256 backup codes using')
  console.log('  .env.example BACKUP_CODE_PEPPER):')
  console.log('')
  console.log(
    `  ${'Email'.padEnd(21)} ${'Role'.padEnd(14)} ${'Local Password'.padEnd(22)} ${'TOTP Base32 Secret'.padEnd(34)} Backup Code`,
  )
  console.log(
    `  ${'-'.repeat(21)} ${'-'.repeat(14)} ${'-'.repeat(22)} ${'-'.repeat(34)} ${'-'.repeat(12)}`,
  )
  for (const persona of LOCAL_DEMO_PERSONAS) {
    console.log(
      `  ${persona.email.padEnd(21)} ${persona.role.padEnd(14)} ${persona.password.padEnd(22)} ${persona.totpSecret.padEnd(34)} ${persona.backupCodes[0]}`,
    )
  }
  console.log('================================================================================')
  console.log('')
  console.log('[database] Seeded accounts & reference data:')
  for (const persona of LOCAL_DEMO_PERSONAS) {
    console.log(
      `  - ${persona.label.padEnd(15)} : ${persona.email.padEnd(20)} (${persona.summary})`,
    )
  }
  console.log(
    '  - Merchants       : UTIL-POWER-01 ($0.0000), TELECOM-FIBER-01 ($1.5000), UTIL-WATER-01 ($0.0000)',
  )
  console.log(
    '  - Opening balances posted as DEPOSIT journal pairs against CASH_CLEARING (balance = journal sum).',
  )
} finally {
  await client.end()
}
