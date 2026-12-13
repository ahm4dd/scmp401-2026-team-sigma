import { randomUUID } from 'node:crypto'

import { Pool } from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { AUTH_OUTBOX_EVENT_TYPE } from '@/modules/auth/application/services/auth-outbox.mapper.js'
import { PAYMENTS_OUTBOX_EVENT_TYPE } from '@/modules/payments/application/services/payments-outbox.mapper.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { bootApp } from './support/app-harness.js'
import {
  auditLogsForEvents,
  expectLedgerConserved,
  expectOutboxCount,
  expectOutboxEvent,
  expectProblem,
  head,
  outboxEventsFor,
  readBalance,
  responseBody,
  single,
  stringField,
} from './support/assertions.js'
import {
  createCustomer,
  createStaffSession,
  createUser,
  openAccount,
  TRUST_COMPONENTS,
} from './support/fixtures.js'
import { authedGet, authedPost, freshTotp, login, mintStepUpProof } from './support/session.js'

import type { RtmHarness } from './support/app-harness.js'
import type { TestUser } from './support/fixtures.js'

// Every TOTP use waits for a fresh 30 s step (one use per step, #145).
vi.setConfig({ testTimeout: 150_000 })

const newPassword = (label: string): string => `Rtm!${label}-${randomUUID()}`

function newFactor(user: TestUser, res: { body: unknown }): TestUser {
  const uri = String(
    typeof res.body === 'object' && res.body !== null
      ? (res.body as Record<string, unknown>)['totpProvisioningUri']
      : '',
  )
  return { ...user, totpSecret: new URL(uri).searchParams.get('secret') }
}

const RESET_COMPLETED = 'PASSWORD_RESET_COMPLETED'

describe('credential recovery (UR-8, SR-1.3, SR-1.4, SR-1.5, UC-08)', () => {
  let harness: RtmHarness
  let migrator: Pool

  beforeAll(async () => {
    harness = await bootApp({ suite: 'credential-recovery' })
    migrator = new Pool({ connectionString: process.env['MIGRATOR_DATABASE_URL'], max: 1 })
  })

  afterAll(async () => {
    await migrator.end()
    await harness.close()
  })

  async function customer(tag: string, backupCodeCount = 1): Promise<TestUser> {
    return createCustomer(harness, {
      tag,
      mfa: true,
      backupCodeCount,
      trust: TRUST_COMPONENTS.LOW,
    })
  }

  /** Requests a reset and returns the token the notification adapter was handed (never HTTP). */
  async function requestResetToken(user: TestUser): Promise<string> {
    const before = harness.notifications.passwordResets.length
    await harness
      .http()
      .post('/api/v1/auth/recover/password/request')
      .send({ email: user.email })
      .expect(202)
    const mine = harness.notifications.passwordResets
      .slice(before)
      .filter((dispatch) => dispatch.userId === user.userId)
    return single(mine, 'password reset dispatch').resetToken
  }

  function confirm(body: Record<string, unknown>) {
    return harness.http().post('/api/v1/auth/recover/password/confirm').send(body)
  }

  async function recoverMfa(user: TestUser) {
    const res = await harness
      .http()
      .post('/api/v1/auth/recover/mfa')
      .send({
        email: user.email,
        recoveryMethod: 'BACKUP_CODE',
        backupCode: head(user.backupCodes, 'backup code'),
      })
    return res
  }

  async function lockedUser(tag: string): Promise<TestUser> {
    return createUser(harness, {
      tag,
      mfa: true,
      authStatus: 'LOCKED',
      lockedUntil: new Date(Date.now() + 600_000),
    })
  }

  function unlock(
    session: Awaited<ReturnType<typeof createStaffSession>>,
    userId: string,
    stepUpToken?: string,
  ) {
    return authedPost(
      harness,
      session,
      '/api/v1/auth/recover/unlock',
      {
        userId,
        reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
        complianceNote: 'ID verified',
      },
      { idempotencyKey: null, ...(stepUpToken === undefined ? {} : { stepUpToken }) },
    )
  }

  /** A recovered customer with a funded account, a zero-fee merchant and a Bob-shaped destination. */
  async function cooldownFixture(tag: string) {
    const user = await customer(tag)
    const owner = await login(harness, user)
    const source = await openAccount(harness, owner, 'CURRENT', '1250.00')
    const bob = await createCustomer(harness, { tag: `${tag}_bob`, trust: TRUST_COMPONENTS.HIGH })
    const destination = await openAccount(harness, await login(harness, bob), 'SAVINGS', '500.00')
    const merchantId = randomUUID()
    await harness.pool.query(
      `INSERT INTO ledger_schema.merchants (merchant_id, merchant_code, name, category, fee_amount)
       VALUES ($1, $2, 'RTM Cooldown Merchant', 'RTM', '0.0000')`,
      [merchantId, `RTM-${merchantId.slice(0, 8)}`.toUpperCase()],
    )
    const res = await recoverMfa(user)
    expect(res.status).toBe(200)
    const session = await login(harness, newFactor(user, res))
    return { session, source: source.accountId, destination: destination.accountId, merchantId }
  }

  function outbound(
    fixture: Awaited<ReturnType<typeof cooldownFixture>>,
    kind: 'transfer' | 'payment',
    amount: string,
  ) {
    return kind === 'transfer'
      ? authedPost(harness, fixture.session, '/api/v1/transfers', {
          fromAccountId: fixture.source,
          toAccountId: fixture.destination,
          amount,
        })
      : authedPost(harness, fixture.session, '/api/v1/payments', {
          fromAccountId: fixture.source,
          merchantId: fixture.merchantId,
          invoiceReference: `INV-${randomUUID().slice(0, 8)}`,
          amount,
        })
  }

  describe('S12 password recovery (SR-1.3, UC-08)', () => {
    it('S12 SR-1.3 answers a recovery request with the same 202 body for a known and an unknown email and only dispatches a token for the known one', async () => {
      const user = await customer('s12_uniform')
      const dispatched = harness.notifications.passwordResets.length

      const known = await harness
        .http()
        .post('/api/v1/auth/recover/password/request')
        .send({ email: user.email })
      const unknown = await harness
        .http()
        .post('/api/v1/auth/recover/password/request')
        .send({ email: `${globalThis.e2ePrefix}_nobody_${randomUUID()}@sigma.test` })

      expect(known.status).toBe(202)
      expect(unknown.status).toBe(202)
      expect(known.body).toMatchObject({ accepted: true, tokenTtlMinutes: 15 })
      expect(unknown.body).toEqual(known.body)
      expect(harness.notifications.passwordResets.length).toBe(dispatched + 1)
      await expectOutboxCount(
        harness.pool,
        {
          eventType: AUTH_OUTBOX_EVENT_TYPE.PASSWORD_RECOVERY_REQUESTED,
          aggregateId: user.userId,
        },
        1,
      )
    })

    it('S12 SR-1.3 resets the password with a TOTP, revokes every old session, and moves the login to the new password only', async () => {
      const user = await customer('s12_totp')
      const oldSession = await login(harness, user)
      const token = await requestResetToken(user)
      const password = newPassword('totp')

      const res = await confirm({
        resetToken: token,
        newPassword: password,
        totpCode: await freshTotp(user),
      })

      expect(res.status).toBe(200)
      expect(responseBody(res)).toMatchObject({ status: RESET_COMPLETED, sessionsRevoked: true })
      expectProblem(
        await authedGet(harness, oldSession, '/api/v1/auth/me'),
        401,
        ErrorCode.ERR_UNAUTHORIZED_ACCESS,
      )
      const withOld = await harness
        .http()
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: harness.password, totpCode: await freshTotp(user) })
      expectProblem(withOld, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      await harness
        .http()
        .post('/api/v1/auth/login')
        .send({ email: user.email, password, totpCode: await freshTotp(user) })
        .expect(200)
      const completed = await expectOutboxCount(
        harness.pool,
        { eventType: AUTH_OUTBOX_EVENT_TYPE.PASSWORD_RESET_COMPLETED, aggregateId: user.userId },
        1,
      )
      await harness.drainOutbox({ eventIds: completed.map((event) => event.event_id) })
      expect(
        await auditLogsForEvents(
          harness.pool,
          completed.map((event) => event.event_id),
        ),
      ).toHaveLength(1)
    })

    it('S12 SR-1.3 resets the password with a single-use backup code, which cannot be used again', async () => {
      const user = await customer('s12_backup', 2)
      const [first, second] = user.backupCodes
      const token = await requestResetToken(user)

      const res = await confirm({
        resetToken: token,
        newPassword: newPassword('backup'),
        backupCode: first,
      })
      expect(res.status).toBe(200)

      const again = await requestResetToken(user)
      const replay = await confirm({
        resetToken: again,
        newPassword: newPassword('replay'),
        backupCode: first,
      })
      expectProblem(replay, 400, ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
      const withSecond = await confirm({
        resetToken: again,
        newPassword: newPassword('second'),
        backupCode: second,
      })
      expect(withSecond.status).toBe(200)
    })

    it('S12 SR-1.3 refuses to reuse any of the last five passwords with 422 ERR_PASSWORD_REUSE_NOT_ALLOWED, and allows the sixth-oldest', async () => {
      const user = await customer('s12_history', 6)
      const passwords = [harness.password]
      for (const [index, code] of user.backupCodes.slice(0, 5).entries()) {
        const next = newPassword(`h${index + 1}`)
        // oxlint-disable-next-line no-await-in-loop -- each reset builds on the previous one
        const token = await requestResetToken(user)
        // oxlint-disable-next-line no-await-in-loop -- strictly sequential resets
        await confirm({ resetToken: token, newPassword: next, backupCode: code }).expect(200)
        passwords.push(next)
      }
      // History is now P0..P5; the last five are P1..P5.
      const lastFive = passwords.slice(1)
      const token = await requestResetToken(user)
      const sixthCode = head(user.backupCodes.slice(5), 'unused backup code')

      const attempts = await Promise.all(
        lastFive.map((candidate) =>
          confirm({ resetToken: token, newPassword: candidate, backupCode: sixthCode }),
        ),
      )
      for (const attempt of attempts) {
        expectProblem(attempt, 422, ErrorCode.ERR_PASSWORD_REUSE_NOT_ALLOWED, {
          neverEchoes: lastFive,
        })
      }

      const oldest = await confirm({
        resetToken: token,
        newPassword: head(passwords, 'original password'),
        backupCode: sixthCode,
      })
      expect(oldest.status).toBe(200)
    })

    it('S12 SR-1.3 rejects an unknown, an expired and an already used reset token with 400 ERR_RECOVERY_TOKEN_INVALID', async () => {
      const user = await customer('s12_tokens', 2)
      const [first, second] = user.backupCodes
      const used = await requestResetToken(user)
      await confirm({
        resetToken: used,
        newPassword: newPassword('used'),
        backupCode: first,
      }).expect(200)
      const expired = await requestResetToken(user)
      // The application role cannot edit recovery tokens, so the migrator ages this one: the
      // stored hash and the app's verification are untouched, only the clock evidence moves.
      await migrator.query(
        `UPDATE auth_schema.recovery_tokens
            SET created_at = now() - interval '20 minutes', expires_at = now() - interval '5 minutes'
          WHERE user_id = $1 AND used_at IS NULL`,
        [user.userId],
      )

      const body = (resetToken: string) => ({
        resetToken,
        newPassword: newPassword('x'),
        backupCode: second,
      })
      const responses = await Promise.all([
        confirm(body(used)),
        confirm(body(expired)),
        confirm(body(randomUUID().replaceAll('-', '').repeat(2))),
      ])

      for (const res of responses) {
        expectProblem(res, 400, ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
      }
    })
  })

  async function passwordHash(userId: string): Promise<string> {
    const result = await harness.pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM auth_schema.users WHERE user_id = $1',
      [userId],
    )
    return single(result.rows, 'user row').password_hash
  }

  describe('S12 recovery attempt limit (SR-1.3, UC-08 2a; known defect #150)', () => {
    interface Fixture {
      readonly user: TestUser
      readonly token: string
    }
    let limit: Fixture
    let boundary: Fixture
    let liveSession: Awaited<ReturnType<typeof login>>
    let hashBefore: string

    // All setup (users, tokens through the notification dispatch port, a live session) lives here
    // so a setup failure can never be mistaken for the expected failure of the `it.fails` below.
    beforeAll(async () => {
      const limitUser = await customer('s12_limit')
      limit = { user: limitUser, token: await requestResetToken(limitUser) }
      liveSession = await login(harness, limitUser)
      hashBefore = await passwordHash(limitUser.userId)
      const boundaryUser = await customer('s12_boundary')
      boundary = { user: boundaryUser, token: await requestResetToken(boundaryUser) }
    })

    it('S12 SR-1.3 UC-08 2a has two live reset tokens, a live session and a stored password hash to start from (setup)', async () => {
      expect(limit.token.length).toBeGreaterThan(0)
      expect(boundary.token.length).toBeGreaterThan(0)
      expect(hashBefore.length).toBeGreaterThan(0)
      expect((await authedGet(harness, liveSession, '/api/v1/auth/me')).status).toBe(200)
    })

    it('S12 SR-1.3 UC-08 2a answers wrong attempts 1 and 2 with 401 ERR_INVALID_CREDENTIALS, then a burned token is dead even for a correct TOTP, changing neither the password nor the sessions', async () => {
      const wrong = { resetToken: limit.token, newPassword: newPassword('bf'), totpCode: '000000' }

      expectProblem(await confirm(wrong), 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      expectProblem(await confirm(wrong), 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      // Whether the 3rd or the 4th wrong attempt burns the token is #150; after the 4th it is burned.
      await confirm(wrong)
      expectProblem(await confirm(wrong), 400, ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
      // A correct TOTP no longer helps. Each refused attempt on the burned token audits exactly one
      // recovery.limit_exceeded event (a delta, so it holds whichever failure burns the token).
      const limitEvents = () =>
        outboxEventsFor(harness.pool, {
          eventType: AUTH_OUTBOX_EVENT_TYPE.RECOVERY_LIMIT_EXCEEDED,
          aggregateId: limit.user.userId,
        })
      const eventsBefore = (await limitEvents()).length
      const withTotp = await confirm({
        resetToken: limit.token,
        newPassword: newPassword('bf2'),
        totpCode: await freshTotp(limit.user),
      })
      expectProblem(withTotp, 400, ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
      expect((await limitEvents()).length - eventsBefore).toBe(1)

      expect(await passwordHash(limit.user.userId)).toBe(hashBefore)
      expect((await authedGet(harness, liveSession, '/api/v1/auth/me')).status).toBe(200)
      await login(harness, limit.user)
    })

    // When #150 is resolved this test turns red; update it, and the existing auth-module e2e, and remove `.fails` in that PR.
    it.fails('S12 SR-1.3 UC-08 2a allows 3 wrong attempts and invalidates the token only after more than 3: the 3rd is 401 ERR_INVALID_CREDENTIALS, the 4th 400 ERR_RECOVERY_TOKEN_INVALID (known defect #150: token is invalidated on the 3rd failure, SRS says more than 3)', async () => {
      const wrong = {
        resetToken: boundary.token,
        newPassword: newPassword('edge'),
        totpCode: '000000',
      }

      expectProblem(await confirm(wrong), 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      expectProblem(await confirm(wrong), 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      expectProblem(await confirm(wrong), 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      expectProblem(await confirm(wrong), 400, ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
    })
  })

  describe('S13 MFA recovery and the 200.00 cooldown cap (SR-1.4)', () => {
    it('S13 SR-1.4 recovers MFA with a backup code: sessions revoked, 24 h cooldown with a 200.0000 cap, a new TOTP secret, the old factor dead, the code spent', async () => {
      const user = await customer('s13_recover')
      const oldSession = await login(harness, user)

      const res = await recoverMfa(user)

      expect(res.status).toBe(200)
      expect(res.headers['cache-control']).toBe('no-store')
      const body = responseBody(res)
      expect(body).toMatchObject({
        status: 'MFA_RECOVERY_COMPLETED',
        sessionsRevoked: true,
        dailyOutboundCap: '200.0000',
        currency: 'USD',
      })
      const until = new Date(stringField(body, 'recoveryCooldownUntil')).getTime()
      expect(until - Date.now()).toBeGreaterThan(23.9 * 3_600_000)
      expect(until - Date.now()).toBeLessThanOrEqual(24 * 3_600_000)
      expectProblem(
        await authedGet(harness, oldSession, '/api/v1/auth/me'),
        401,
        ErrorCode.ERR_UNAUTHORIZED_ACCESS,
      )
      const fresh = newFactor(user, res)
      expect(fresh.totpSecret).not.toBe(user.totpSecret)
      const oldFactor = await harness
        .http()
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: harness.password, totpCode: await freshTotp(user) })
      expectProblem(oldFactor, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      await login(harness, fresh)

      const replay = await recoverMfa(user)
      expectProblem(replay, 400, ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
      expect(harness.notifications.mfaRecoveryNotices.some((n) => n.userId === user.userId)).toBe(
        true,
      )
      await expectOutboxCount(
        harness.pool,
        { eventType: AUTH_OUTBOX_EVENT_TYPE.MFA_RECOVERY_COMPLETED, aggregateId: user.userId },
        1,
      )
    })

    it('S13 SR-1.4 caps combined outbound at 200.00 over 24 h: transfer 150.00 plus payment 50.00 succeeds, a further 0.01 is 422 ERR_RECOVERY_COOLDOWN_LIMIT', async () => {
      const fixture = await cooldownFixture('s13_boundary')

      const transfer = await outbound(fixture, 'transfer', '150.00')
      const payment = await outbound(fixture, 'payment', '50.00')
      const over = await outbound(fixture, 'transfer', '0.01')

      expect(transfer.status).toBe(201)
      expect(payment.status).toBe(201)
      expectProblem(over, 422, ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT)
      expect(await readBalance(harness.pool, fixture.source)).toBe('1050.0000')
      await expectLedgerConserved(harness.pool, [fixture.source, fixture.destination])
    })

    it('S13 SR-1.4 rejects a payment of 50.01 after a 150.00 transfer (combined 200.01) with 422 ERR_RECOVERY_COOLDOWN_LIMIT and audits payment.failed', async () => {
      const fixture = await cooldownFixture('s13_over')
      await outbound(fixture, 'transfer', '150.00').expect(201)

      const payment = await outbound(fixture, 'payment', '50.01')

      expectProblem(payment, 422, ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT)
      expect(await readBalance(harness.pool, fixture.source)).toBe('1100.0000')
      await expectOutboxEvent(harness.pool, {
        eventType: PAYMENTS_OUTBOX_EVENT_TYPE.PAYMENT_FAILED,
        accountId: fixture.source,
        outcome: 'FAILURE',
        reasonCode: ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT,
      })
    })
  })

  describe('S13 staff unlock with step-up MFA (SR-1.5, ADR 0013)', () => {
    it('S13 SR-1.5 lets BANK_STAFF unlock a LOCKED customer with an ACCOUNT_UNLOCK step-up proof, who can then sign in', async () => {
      const target = await lockedUser('s13_unlock')
      const staff = await createStaffSession(harness, 'BANK_STAFF', 's13_staff')
      const proof = await mintStepUpProof(harness, staff, {
        action: 'ACCOUNT_UNLOCK',
        userId: target.userId,
        reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
      })

      const res = await unlock(staff, target.userId, proof)

      expect(res.status).toBe(200)
      expect(responseBody(res)).toMatchObject({
        userId: target.userId,
        authStatus: 'ACTIVE',
        unlockedBy: staff.user.userId,
        reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
      })
      await login(harness, target)
      await expectOutboxCount(
        harness.pool,
        { eventType: AUTH_OUTBOX_EVENT_TYPE.ACCOUNT_UNLOCKED, aggregateId: target.userId },
        1,
      )
    })

    it('S13 SR-1.5 refuses an unlock without a step-up proof (403 ERR_STEP_UP_MFA_REQUIRED) and from a customer (403 ERR_FORBIDDEN_ROLE)', async () => {
      const target = await lockedUser('s13_refused')
      const staff = await createStaffSession(harness, 'BANK_STAFF', 's13_staff2')
      const intruder = await login(
        harness,
        await createCustomer(harness, { tag: 's13_intruder', trust: TRUST_COMPONENTS.LOW }),
      )

      const withoutProof = await unlock(staff, target.userId)
      const asCustomer = await unlock(intruder, target.userId)

      expectProblem(withoutProof, 403, ErrorCode.ERR_STEP_UP_MFA_REQUIRED)
      expectProblem(asCustomer, 403, ErrorCode.ERR_FORBIDDEN_ROLE)
      const status = await harness.pool.query<{ auth_status: string }>(
        'SELECT auth_status::text AS auth_status FROM auth_schema.users WHERE user_id = $1',
        [target.userId],
      )
      expect(status.rows[0]?.auth_status).toBe('LOCKED')
    })
  })
})
