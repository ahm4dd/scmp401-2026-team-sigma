import { createHmac, randomBytes, randomUUID } from 'node:crypto'

import { TOTP_PORT_TOKEN } from '@/modules/auth/application/ports/totp.port.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'

import { responseBody } from './assertions.js'
import { authedPost, login, mintStepUpProof } from './session.js'

import type { RtmHarness } from './app-harness.js'
import type { Session } from './session.js'
import type { TotpPort } from '@/modules/auth/application/ports/totp.port.js'
import type { TrustScoreComponentsInput } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'

/**
 * Trust Score components per tier (SR-2.1, `T = K + H + B - F`). Every fixture is a fresh
 * ephemeral clone (personas.md section 3), so no suite ever touches the seeded personas.
 */
export const TRUST_COMPONENTS = {
  /** T = 88: Low, Current L_max 500.0000. */
  LOW: { kycScore: 38, creditScore: 30, tenureScore: 20 },
  /** T = 60: Medium, Current L_max 200.0000. */
  MEDIUM: { kycScore: 30, creditScore: 18, tenureScore: 12 },
  /** T = 40: High, Savings only, B_min 100.0000. */
  HIGH: { kycScore: 25, creditScore: 15, tenureScore: 0 },
  /** T = 25: Critical, manual staff review. */
  CRITICAL: { kycScore: 10, creditScore: 10, tenureScore: 5 },
} as const satisfies Record<string, TrustScoreComponentsInput>

export interface TestUser {
  readonly userId: string
  readonly email: string
  readonly role: RoleValue
  /** Base32 TOTP secret, or `null` for a user without MFA. */
  readonly totpSecret: string | null
  /** Single-use recovery codes seeded for this user (hashed in the database). */
  readonly backupCodes: readonly string[]
}

export interface CreateUserOptions {
  readonly tag: string
  readonly role?: RoleValue
  readonly mfa?: boolean
  readonly kycVerified?: boolean
  readonly authStatus?: 'ACTIVE' | 'LOCKED' | 'FROZEN'
  readonly lockedUntil?: Date
  /** Backup codes to seed when `mfa` is true (default: one random code). */
  readonly backupCodeCount?: number
}

/**
 * Identity bootstrap. Users and MFA factors have no public endpoint in v1 (pre-provisioned,
 * #138), so they are inserted directly as the application role, which holds INSERT on
 * `auth_schema.users` and `auth_schema.mfa_factors` (schema.sql, ADR 0003). Each user gets a
 * fresh UUID and an e2ePrefix-namespaced email, and the suite shares one bcrypt hash.
 */
export async function createUser(
  harness: RtmHarness,
  options: CreateUserOptions,
): Promise<TestUser> {
  const userId = randomUUID()
  const role = options.role ?? Role.CUSTOMER
  const mfa = options.mfa ?? false
  const email =
    `${globalThis.e2ePrefix}_${options.tag}_${userId.slice(0, 8)}@sigma.test`.toLowerCase()
  await harness.pool.query(
    `INSERT INTO auth_schema.users
       (user_id, email, full_name, phone_number, password_hash, role, auth_status,
        mfa_enabled, kyc_verified, kyc_id_encrypted, failed_login_count, locked_until)
     VALUES ($1, $2, $3, $4, $5, $6, $10, $7, $8, $9, $11, $12)`,
    [
      userId,
      email,
      `RTM ${options.tag}`,
      harness.fieldCrypto.encrypt('+15550100001'),
      harness.passwordHash,
      role,
      mfa,
      options.kycVerified ?? true,
      harness.fieldCrypto.encrypt(`KYC-${userId.slice(0, 8)}`),
      options.authStatus ?? 'ACTIVE',
      options.authStatus === 'LOCKED' ? 3 : 0,
      options.lockedUntil ?? null,
    ],
  )
  // The current password is the first entry of the SR-1.3 last-five history.
  await harness.pool.query(
    'INSERT INTO auth_schema.password_history (user_id, password_hash) VALUES ($1, $2)',
    [userId, harness.passwordHash],
  )

  let totpSecret: string | null = null
  if (mfa) {
    totpSecret = harness.app.get<TotpPort>(TOTP_PORT_TOKEN).generateSecret()
    await harness.pool.query(
      `INSERT INTO auth_schema.mfa_factors
         (mfa_factor_id, user_id, factor_type, mfa_secret_encrypted, is_active, verified_at)
       VALUES ($1, $2, 'TOTP', $3, true, now())`,
      [randomUUID(), userId, harness.fieldCrypto.encrypt(totpSecret)],
    )
  }

  const backupCodes: string[] = []
  if (mfa) {
    for (let index = 0; index < (options.backupCodeCount ?? 1); index += 1) {
      backupCodes.push(randomBytes(5).toString('hex').toUpperCase())
    }
    for (const code of backupCodes) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of rows, order is irrelevant
      await harness.pool.query(
        'INSERT INTO auth_schema.mfa_backup_codes (user_id, backup_code_hash) VALUES ($1, $2)',
        [userId, createHmac('sha256', harness.backupCodePepper).update(code, 'utf8').digest('hex')],
      )
    }
  }
  return { userId, email, role, totpSecret, backupCodes }
}

/** Customer with an onboarded trust profile, through the risk context's own port. */
export async function createCustomer(
  harness: RtmHarness,
  options: Omit<CreateUserOptions, 'role'> & { readonly trust: TrustScoreComponentsInput },
): Promise<TestUser> {
  const user = await createUser(harness, { ...options, role: Role.CUSTOMER })
  await harness.riskPort.onboardCustomerProfile({
    userId: user.userId,
    requestId: `${globalThis.e2ePrefix}_onb_${user.userId.slice(0, 8)}`.slice(0, 64),
    actorRole: Role.CUSTOMER,
    trustScoreComponents: options.trust,
  })
  return user
}

export interface OpenedAccount {
  readonly accountId: string
  readonly body: Record<string, unknown>
}

/** Opens an account through `POST /api/v1/accounts`, so the opening deposit is ledger-posted. */
export async function openAccount(
  harness: RtmHarness,
  session: Session,
  accountType: 'CURRENT' | 'SAVINGS',
  openingDeposit?: string,
): Promise<OpenedAccount> {
  const res = await authedPost(
    harness,
    session,
    '/api/v1/accounts',
    openingDeposit === undefined ? { accountType } : { accountType, openingDeposit },
    { idempotencyKey: null },
  ).expect(201)
  const body = responseBody(res)
  const accountId = body['accountId']
  if (typeof accountId !== 'string') {
    throw new TypeError('Account creation response carried no accountId.')
  }
  return { accountId, body }
}

/** Alice-shaped clone account: Low tier, Current, balance 1250.0000, L_max 500.0000. */
export function openAliceAccount(harness: RtmHarness, session: Session): Promise<OpenedAccount> {
  return openAccount(harness, session, 'CURRENT', '1250.00')
}

/** Bob-shaped clone account: High tier, Savings, balance 500.0000, B_min 100.0000. */
export function openBobAccount(harness: RtmHarness, session: Session): Promise<OpenedAccount> {
  return openAccount(harness, session, 'SAVINGS', '500.00')
}

/** Customer plus logged-in session, the common starting point of a scenario. */
export async function createCustomerSession(
  harness: RtmHarness,
  options: Omit<CreateUserOptions, 'role'> & { readonly trust: TrustScoreComponentsInput },
): Promise<Session> {
  return login(harness, await createCustomer(harness, options))
}

/**
 * Freezes an account (SR-4.4) by writing `accounts.status` directly. The application role holds
 * column-level UPDATE on status, freeze_reason_code and version, which is what the freeze use
 * case itself writes; the admin freeze flow (If-Match, dual-logged audit) is covered by
 * AdminRiskReporting, so here only the resulting state is needed.
 */
export async function setAccountFrozen(harness: RtmHarness, accountId: string): Promise<void> {
  await harness.pool.query(
    `UPDATE accounts_schema.accounts
        SET status = 'FROZEN', freeze_reason_code = 'RTM_FIXTURE', version = version + 1
      WHERE account_id = $1`,
    [accountId],
  )
}

/** BANK_STAFF or ADMIN_AUDITOR with MFA (both need step-up for freeze/unlock), already logged in. */
export async function createStaffSession(
  harness: RtmHarness,
  role: typeof Role.BANK_STAFF | typeof Role.ADMIN_AUDITOR,
  tag: string,
): Promise<Session> {
  return login(harness, await createUser(harness, { tag, role, mfa: true }))
}

export async function accountVersion(harness: RtmHarness, accountId: string): Promise<number> {
  const result = await harness.pool.query<{ version: number }>(
    'SELECT version FROM accounts_schema.accounts WHERE account_id = $1',
    [accountId],
  )
  const row = result.rows[0]
  if (row === undefined) {
    throw new Error('Account not found.')
  }
  return row.version
}

/**
 * The real freeze flow (SR-4.4, ADR 0013/0015): step-up proof bound to the account and reason,
 * `If-Match` on the current version, then `POST /accounts/:id/freeze`. Returns the raw request so
 * the caller asserts the status it expects.
 */
export async function freezeAccountViaApi(
  harness: RtmHarness,
  actor: Session,
  accountId: string,
  options: { readonly reasonCode?: string; readonly ifMatch?: string | null } = {},
) {
  const reasonCode = options.reasonCode ?? 'FRAUD_SUSPECTED'
  const stepUpToken = await mintStepUpProof(harness, actor, {
    action: 'ACCOUNT_FREEZE',
    accountId,
    reasonCode,
  })
  const ifMatch =
    options.ifMatch === undefined
      ? `"v${await accountVersion(harness, accountId)}"`
      : options.ifMatch
  return authedPost(
    harness,
    actor,
    `/api/v1/accounts/${accountId}/freeze`,
    { reasonCode, notes: 'RTM velocity alert' },
    {
      idempotencyKey: null,
      stepUpToken,
      headers: ifMatch === null ? {} : { 'If-Match': ifMatch },
    },
  )
}

export async function unfreezeAccountViaApi(
  harness: RtmHarness,
  actor: Session,
  accountId: string,
  options: { readonly ifMatch?: string | null } = {},
) {
  const ifMatch =
    options.ifMatch === undefined
      ? `"v${await accountVersion(harness, accountId)}"`
      : options.ifMatch
  return authedPost(
    harness,
    actor,
    `/api/v1/accounts/${accountId}/unfreeze`,
    {
      reasonCode: 'COMPLIANCE_CLEARED',
      complianceReference: 'COMP-RTM-0001',
      approverNote: 'Dual approval verified',
    },
    { idempotencyKey: null, headers: ifMatch === null ? {} : { 'If-Match': ifMatch } },
  )
}

/** Freezes through the real flow and fails the test unless the API answers 200. */
export async function freezeOk(
  harness: RtmHarness,
  actor: Session,
  accountId: string,
): Promise<void> {
  const res = await freezeAccountViaApi(harness, actor, accountId)
  if (res.status !== 200) {
    throw new Error(`Freeze fixture expected 200, got ${res.status}.`)
  }
}
