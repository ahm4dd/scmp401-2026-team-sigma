import { spawnSync } from 'node:child_process'
import { createDecipheriv, createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { verifyBcryptHash } from './support/bcrypt-verify.js'
import { connectTestDatabase } from './support/database.js'

import type { Client } from 'pg'

const SEED_SQL_URL = new URL('../../../../../docs/database/seed.sql', import.meta.url)
const ENV_EXAMPLE_URL = new URL('../../../../../.env.example', import.meta.url)
const SEED_SCRIPT_URL = new URL('../../../../packages/database/scripts/seed.mjs', import.meta.url)

const ENVELOPE_PREFIX = 'v1'
const AES_GCM_IV_BYTES = 12
const AES_GCM_TAG_BYTES = 16
const BASE32_TOTP_SECRET_PATTERN = /^[A-Z2-7]{32}$/u

interface ExpectedDemoPersona {
  readonly userId: string
  readonly email: string
  readonly role: 'CUSTOMER' | 'ADMIN_AUDITOR' | 'BANK_STAFF'
  readonly password: string
  readonly phoneNumber: string
  readonly kycId: string | null
  readonly totpSecret: string
  readonly backupCodes: readonly string[]
}

const EXPECTED_DEMO_PERSONAS: readonly ExpectedDemoPersona[] = [
  {
    userId: '11111111-1111-4111-8111-111111111111',
    email: 'alice@sigma.local',
    role: 'CUSTOMER',
    password: 'SigmaDev!Alice2026',
    phoneNumber: '+1-555-0101',
    kycId: 'KYC-DEV-ALICE-0001',
    totpSecret: 'SIGMADEVALICETOTPSECRET234567234',
    backupCodes: ['ALICE2026A', 'ALICE2026B'],
  },
  {
    userId: '22222222-2222-4222-8222-222222222222',
    email: 'bob@sigma.local',
    role: 'CUSTOMER',
    password: 'SigmaDev!Bob2026',
    phoneNumber: '+1-555-0102',
    kycId: 'KYC-DEV-BOB-0002',
    totpSecret: 'SIGMADEVBOBTOTPSECRET23456723456',
    backupCodes: ['BOBDEV2026', 'BOBDEV2027'],
  },
  {
    userId: '33333333-3333-4333-8333-333333333333',
    email: 'auditor@sigma.local',
    role: 'ADMIN_AUDITOR',
    password: 'SigmaDev!Auditor2026',
    phoneNumber: '+1-555-0190',
    kycId: null,
    totpSecret: 'SIGMADEVAUDITORTOTPSECRET2345672',
    backupCodes: ['AUDIT2026A'],
  },
  {
    userId: '44444444-4444-4444-8444-444444444444',
    email: 'staff@sigma.local',
    role: 'BANK_STAFF',
    password: 'SigmaDev!Staff2026',
    phoneNumber: '+1-555-0191',
    kycId: null,
    totpSecret: 'SIGMADEVSTAFFTOTPSECRET234567234',
    backupCodes: ['STAFF2026A'],
  },
]

function parseEnvExample(pathUrl: URL): Record<string, string> {
  const entries: Record<string, string> = {}
  const content = readFileSync(fileURLToPath(pathUrl), 'utf8')
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const eqIndex = line.indexOf('=')
    if (eqIndex > 0) {
      const key = line.slice(0, eqIndex).trim()
      const value = line.slice(eqIndex + 1).trim()
      entries[key] = value
    }
  }
  return entries
}

function decryptAes256GcmEnvelope(
  envelope: string,
  key: Buffer,
): { plaintext: string; ivBase64: string } {
  const parts = envelope.split(':')
  if (parts.length !== 4) {
    throw new Error(`Expected 4 colon-separated envelope segments, got ${parts.length}.`)
  }
  const [version, ivBase64, tagBase64, ciphertextBase64] = parts
  if (version !== ENVELOPE_PREFIX) {
    throw new Error(`Expected envelope version "${ENVELOPE_PREFIX}", got "${version}".`)
  }

  const iv = Buffer.from(ivBase64!, 'base64')
  const tag = Buffer.from(tagBase64!, 'base64')
  const ciphertext = Buffer.from(ciphertextBase64!, 'base64')

  if (iv.length !== AES_GCM_IV_BYTES) {
    throw new Error(`Expected ${AES_GCM_IV_BYTES}-byte GCM IV, got ${iv.length}.`)
  }
  if (tag.length !== AES_GCM_TAG_BYTES) {
    throw new Error(`Expected ${AES_GCM_TAG_BYTES}-byte GCM auth tag, got ${tag.length}.`)
  }
  if (
    iv.toString('base64') !== ivBase64 ||
    tag.toString('base64') !== tagBase64 ||
    ciphertext.toString('base64') !== ciphertextBase64
  ) {
    throw new Error('Envelope segments must be canonical base64.')
  }

  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  return { plaintext, ivBase64: ivBase64! }
}

function decryptOptionalEnvelope(
  envelope: string | null,
  key: Buffer,
): { plaintext: string | null; ivBase64: string | null } {
  if (envelope === null) {
    return { plaintext: null, ivBase64: null }
  }
  return decryptAes256GcmEnvelope(envelope, key)
}

function collectIv(ivs: string[], ivBase64: string | null): void {
  if (ivBase64 !== null) {
    ivs.push(ivBase64)
  }
}

function computeBackupCodeHmac(pepper: string, code: string): string {
  return createHmac('sha256', pepper).update(code.trim().toUpperCase()).digest('hex')
}

function expectedBackupHashesFor(pepper: string, codes: readonly string[]): string[] {
  return codes.map((code) => computeBackupCodeHmac(pepper, code))
}

describe('seeded demo persona credentials and cryptographic fixtures (Rule 03, F13, F18)', () => {
  let client: Client
  let mfaEncryptionKey: Buffer
  let backupCodePepper: string

  beforeAll(async () => {
    const envExample = parseEnvExample(ENV_EXAMPLE_URL)
    const mfaKeyBase64 = envExample['MFA_ENCRYPTION_KEY']
    const pepper = envExample['BACKUP_CODE_PEPPER']
    if (!mfaKeyBase64 || !pepper) {
      throw new Error('.env.example must define MFA_ENCRYPTION_KEY and BACKUP_CODE_PEPPER.')
    }
    mfaEncryptionKey = Buffer.from(mfaKeyBase64, 'base64')
    if (mfaEncryptionKey.length !== 32) {
      throw new Error(`.env.example MFA_ENCRYPTION_KEY must decode to 32 bytes.`)
    }
    backupCodePepper = pepper

    // Seeds run as sigma_migrator_login (ADR 0003); assertions read as sigma_app_login.
    // Serialize concurrent seed runs across parallel E2E workers on an unseeded CI DB.
    const migrator = await connectTestDatabase('MIGRATOR_DATABASE_URL')
    try {
      await migrator.query('SELECT pg_advisory_lock(401001)')
      const seedSql = readFileSync(fileURLToPath(SEED_SQL_URL), 'utf8')
      // Execute twice to verify strict idempotency.
      await migrator.query(seedSql)
      await migrator.query(seedSql)
    } finally {
      await migrator.query('SELECT pg_advisory_unlock(401001)').catch(() => {})
      await migrator.end()
    }

    client = await connectTestDatabase()
  })

  afterAll(async () => {
    await client.end()
  })

  it('stores verifiable BCrypt cost-12 password hashes matching password_history for every demo persona', async () => {
    const userIds = EXPECTED_DEMO_PERSONAS.map((persona) => persona.userId)
    const { rows: userRows } = await client.query<{
      user_id: string
      email: string
      role: string
      password_hash: string
    }>(
      `SELECT user_id, email, role::text, password_hash
         FROM auth_schema.users
        WHERE user_id = ANY($1::uuid[])
        ORDER BY user_id`,
      [userIds],
    )
    const { rows: historyRows } = await client.query<{ user_id: string; password_hash: string }>(
      `SELECT user_id, password_hash
         FROM auth_schema.password_history
        WHERE user_id = ANY($1::uuid[])
        ORDER BY user_id`,
      [userIds],
    )

    expect(userRows).toHaveLength(EXPECTED_DEMO_PERSONAS.length)
    expect(historyRows).toHaveLength(EXPECTED_DEMO_PERSONAS.length)

    for (const persona of EXPECTED_DEMO_PERSONAS) {
      const user = userRows.find((row) => row.user_id === persona.userId)
      const history = historyRows.find((row) => row.user_id === persona.userId)

      expect(user).toBeDefined()
      expect(history).toBeDefined()
      expect(user!.email).toBe(persona.email)
      expect(user!.role).toBe(persona.role)
      expect(user!.password_hash).toMatch(/^\$2b\$12\$[./A-Za-z0-9]{53}$/u)
      expect(history!.password_hash).toBe(user!.password_hash)

      expect(verifyBcryptHash(persona.password, user!.password_hash)).toBe(true)
      expect(verifyBcryptHash(`${persona.password}-wrong`, user!.password_hash)).toBe(false)
    }
  })

  it('encrypts MFA TOTP secrets, phone numbers, and KYC IDs with .env.example MFA_ENCRYPTION_KEY using unique IVs', async () => {
    const userIds = EXPECTED_DEMO_PERSONAS.map((persona) => persona.userId)
    const { rows: userRows } = await client.query<{
      user_id: string
      phone_number: string
      kyc_id_encrypted: string | null
    }>(
      `SELECT user_id, phone_number, kyc_id_encrypted
         FROM auth_schema.users
        WHERE user_id = ANY($1::uuid[])
        ORDER BY user_id`,
      [userIds],
    )
    const { rows: mfaRows } = await client.query<{
      user_id: string
      factor_type: string
      mfa_secret_encrypted: string
      is_active: boolean
    }>(
      `SELECT user_id, factor_type, mfa_secret_encrypted, is_active
         FROM auth_schema.mfa_factors
        WHERE user_id = ANY($1::uuid[])
        ORDER BY user_id`,
      [userIds],
    )

    expect(userRows).toHaveLength(EXPECTED_DEMO_PERSONAS.length)
    expect(mfaRows).toHaveLength(EXPECTED_DEMO_PERSONAS.length)

    const allIvs: string[] = []

    for (const persona of EXPECTED_DEMO_PERSONAS) {
      const user = userRows.find((row) => row.user_id === persona.userId)
      const mfa = mfaRows.find((row) => row.user_id === persona.userId)
      expect(user).toBeDefined()
      expect(mfa).toBeDefined()
      expect(mfa!.factor_type).toBe('TOTP')
      expect(mfa!.is_active).toBe(true)

      const phone = decryptAes256GcmEnvelope(user!.phone_number, mfaEncryptionKey)
      expect(phone.plaintext).toBe(persona.phoneNumber)
      allIvs.push(phone.ivBase64)

      const kyc = decryptOptionalEnvelope(user!.kyc_id_encrypted, mfaEncryptionKey)
      expect(kyc.plaintext).toBe(persona.kycId)
      collectIv(allIvs, kyc.ivBase64)

      const totp = decryptAes256GcmEnvelope(mfa!.mfa_secret_encrypted, mfaEncryptionKey)
      expect(totp.plaintext).toMatch(BASE32_TOTP_SECRET_PATTERN)
      expect(totp.plaintext).toBe(persona.totpSecret)
      allIvs.push(totp.ivBase64)
    }

    // Rule 06: unique IV per encrypted value under the same AES-256-GCM key.
    expect(allIvs).toHaveLength(10)
    expect(new Set(allIvs).size).toBe(allIvs.length)
  })

  it('stores HMAC-SHA256 backup code hashes matching .env.example BACKUP_CODE_PEPPER', async () => {
    const userIds = EXPECTED_DEMO_PERSONAS.map((persona) => persona.userId)
    const { rows } = await client.query<{ user_id: string; backup_code_hash: string }>(
      `SELECT user_id, backup_code_hash
         FROM auth_schema.mfa_backup_codes
        WHERE user_id = ANY($1::uuid[])
        ORDER BY backup_code_id`,
      [userIds],
    )

    for (const persona of EXPECTED_DEMO_PERSONAS) {
      const actualHashes = rows
        .filter((row) => row.user_id === persona.userId)
        .map((row) => row.backup_code_hash)
      const expectedHashes = expectedBackupHashesFor(backupCodePepper, persona.backupCodes)

      expect(actualHashes).toEqual(expectedHashes)
    }
  })

  it('refuses to run seed.mjs when NODE_ENV=production', () => {
    const seedScriptPath = fileURLToPath(SEED_SCRIPT_URL)
    const result = spawnSync(process.execPath, [seedScriptPath], {
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'production' },
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('NODE_ENV=production')
  })
})
