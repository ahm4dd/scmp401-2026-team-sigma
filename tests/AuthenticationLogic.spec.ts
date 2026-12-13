import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { AUTH_OUTBOX_EVENT_TYPE } from '@/modules/auth/application/services/auth-outbox.mapper.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { bootApp } from './support/app-harness.js'
import {
  auditLogsForEvents,
  expectOutboxCount,
  expectProblem,
  head,
  loginLogsFor,
  responseBody,
  snapshotAccount,
  stringField,
} from './support/assertions.js'
import {
  createCustomer,
  createStaffSession,
  createUser,
  freezeAccountViaApi,
  openAccount,
  TRUST_COMPONENTS,
} from './support/fixtures.js'
import { authedGet, freshTotp, login } from './support/session.js'

import type { RtmHarness } from './support/app-harness.js'
import type { TestUser } from './support/fixtures.js'
import type { Response } from 'supertest'

/** Same digit count, one digit off: a well-formed but wrong 6-digit code. */
function wrongCode(valid: string): string {
  const last = Number(valid.slice(-1))
  return `${valid.slice(0, -1)}${(last + 1) % 10}`
}

/** The value of a `name=value; flags` Set-Cookie header. */
function cookieValue(setCookie: string): string {
  return setCookie.split(';', 1)[0]?.split('=')[1] ?? ''
}

function secretOf(user: TestUser): string {
  return user.totpSecret ?? ''
}

function setCookies(res: Response): readonly string[] {
  const raw: unknown = res.headers['set-cookie']
  return Array.isArray(raw) ? raw.filter((c): c is string => typeof c === 'string') : []
}

describe('authentication logic (UR-1, SR-1.1, SR-1.2, DR-4, UC-01)', () => {
  let harness: RtmHarness

  beforeAll(async () => {
    harness = await bootApp({ suite: 'authentication' })
  })

  afterAll(async () => {
    await harness.close()
  })

  async function mfaCustomer(tag: string): Promise<TestUser> {
    return createCustomer(harness, { tag, mfa: true, trust: TRUST_COMPONENTS.LOW })
  }

  function postLogin(body: Record<string, unknown>) {
    return harness.http().post('/api/v1/auth/login').send(body)
  }

  describe('S1 two-step and inline login with an MFA challenge (SR-1.1, UC-01)', () => {
    it('S1 SR-1.1 signs in inline with password and TOTP: HttpOnly Secure SameSite=Strict session cookie, readable CSRF cookie, no-store', async () => {
      const user = await mfaCustomer('s1_inline')

      const res = await postLogin({
        email: user.email,
        password: harness.password,
        totpCode: await freshTotp(user),
      }).expect(200)

      expect(res.headers['cache-control']).toBe('no-store')
      expect(responseBody(res)).toMatchObject({
        mfaRequired: false,
        user: { userId: user.userId, email: user.email, role: 'CUSTOMER', authStatus: 'ACTIVE' },
      })
      expect(typeof responseBody(res)['sessionIdleExpiresAt']).toBe('string')
      expect(typeof responseBody(res)['sessionAbsoluteExpiresAt']).toBe('string')

      const cookies = setCookies(res)
      const session = head(
        cookies.filter((c) => c.startsWith('sigma_session=')),
        'session cookie',
      )
      const csrf = head(
        cookies.filter((c) => c.startsWith('sigma_csrf=')),
        'csrf cookie',
      )
      for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) {
        expect(session, `session cookie flag ${flag}`).toContain(flag)
      }
      expect(csrf).not.toContain('HttpOnly')
      expect(csrf).toContain('Secure')
      expect(csrf).toContain('SameSite=Strict')
      // The access token never travels in a body.
      expect(JSON.stringify(res.body)).not.toContain(cookieValue(session))

      const me = await authedGet(harness, await login(harness, user), '/api/v1/auth/me').expect(200)
      expect(responseBody(me)['user']).toMatchObject({ userId: user.userId })
    })

    it('S1 SR-1.1 completes the two-step flow: a challenge token first, then the session on POST /auth/mfa/verify', async () => {
      const user = await mfaCustomer('s1_two_step')

      const first = await postLogin({ email: user.email, password: harness.password }).expect(200)
      expect(responseBody(first)).toMatchObject({ mfaRequired: true })
      const challengeToken = stringField(responseBody(first), 'challengeToken')
      expect(challengeToken).toMatch(/^mfa_chg_/u)
      expect(typeof responseBody(first)['challengeExpiresAt']).toBe('string')
      expect(setCookies(first)).toHaveLength(0)

      const second = await harness
        .http()
        .post('/api/v1/auth/mfa/verify')
        .send({ challengeToken, totpCode: await freshTotp(user) })
        .expect(200)
      expect(responseBody(second)).toMatchObject({
        mfaRequired: false,
        user: { userId: user.userId },
      })
      expect(setCookies(second).some((c) => c.startsWith('sigma_session='))).toBe(true)

      // The challenge is single use.
      const replay = await harness
        .http()
        .post('/api/v1/auth/mfa/verify')
        .send({ challengeToken, totpCode: await freshTotp(user) })
      expectProblem(replay, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
    })

    it('S1 UC-01 rejects a malformed TOTP code with 422 and a /totpCode JSON Pointer that never echoes the value', async () => {
      const user = await mfaCustomer('s1_validation')

      const res = await postLogin({
        email: user.email,
        password: harness.password,
        totpCode: '123',
      })

      const body = expectProblem(res, 422, ErrorCode.ERR_VALIDATION_FAILED, {
        neverEchoes: [harness.password],
      })
      const errors = body['errors']
      expect(Array.isArray(errors)).toBe(true)
      expect(errors).toEqual([expect.objectContaining({ pointer: '/totpCode' })])
      expect(JSON.stringify(errors)).not.toContain('"123"')
    })

    it('S1 UC-01 answers an expired or unknown challenge token with 401 ERR_INVALID_CREDENTIALS', async () => {
      const user = await mfaCustomer('s1_expired')
      const first = await postLogin({ email: user.email, password: harness.password }).expect(200)
      const challengeToken = stringField(responseBody(first), 'challengeToken')
      // The 5-minute challenge lives in Redis under the SHA-256 of its token; expire it for real.
      const challengeKey = `auth:mfa_challenge:${harness.fieldCrypto.sha256Hex(challengeToken)}`
      expect(await harness.redis.exists(challengeKey)).toBe(1)
      await harness.redis.del(challengeKey)

      const expired = await harness
        .http()
        .post('/api/v1/auth/mfa/verify')
        .send({ challengeToken, totpCode: await freshTotp(user) })
      const unknown = await harness
        .http()
        .post('/api/v1/auth/mfa/verify')
        .send({ challengeToken: `mfa_chg_${randomUUID()}`, totpCode: await freshTotp(user) })

      expectProblem(expired, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      expectProblem(unknown, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      expect(setCookies(expired)).toHaveLength(0)
    })

    it('S1 DR-4 writes a SUCCESS login_logs row and an auth.login_succeeded outbox event that the worker chains into audit_logs', async () => {
      const user = await mfaCustomer('s1_audit')

      await login(harness, user)

      const logs = await loginLogsFor(harness.pool, user.userId)
      expect(logs).toHaveLength(1)
      expect(logs[0]).toMatchObject({ outcome: 'SUCCESS' })
      expect(head(logs, 'login log').request_id.length).toBeGreaterThan(0)
      const events = await expectOutboxCount(
        harness.pool,
        {
          eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_SUCCEEDED,
          aggregateId: user.userId,
          outcome: 'SUCCESS',
        },
        1,
      )
      await harness.drainOutbox({ eventIds: events.map((event) => event.event_id) })
      const audited = await auditLogsForEvents(
        harness.pool,
        events.map((event) => event.event_id),
      )
      expect(audited).toHaveLength(1)
      expect(audited[0]).toMatchObject({
        action: AUTH_OUTBOX_EVENT_TYPE.LOGIN_SUCCEEDED,
        outcome: 'SUCCESS',
      })
      expect(head(audited, 'audit record').entry_hash).toMatch(/^[0-9a-f]{64}$/u)
    })

    it('S1 DR-4 never returns a password, TOTP code or TOTP secret in any login response body', async () => {
      const user = await mfaCustomer('s1_secrets')
      const totp = await freshTotp(user)
      const responses = [
        await postLogin({ email: user.email, password: harness.password, totpCode: totp }),
        await postLogin({ email: user.email, password: `${harness.password}x`, totpCode: totp }),
        await postLogin({ email: user.email, password: harness.password, totpCode: '123' }),
        await postLogin({ email: user.email, password: harness.password }),
      ]

      const serialized = JSON.stringify(responses.map((res) => res.body))
      expect(serialized).not.toContain(harness.password)
      expect(serialized).not.toContain(totp)
      expect(serialized).not.toContain(secretOf(user))
      expect(serialized).not.toContain(harness.passwordHash)
    })
  })

  describe('S2 wrong password or TOTP and the 3-strike lockout (SR-1.2, UC-01 2a/2b)', () => {
    it('S2 SR-1.2 answers a wrong password and a wrong TOTP with the identical 401 ERR_INVALID_CREDENTIALS, never naming the failed factor', async () => {
      const wrongPasswordUser = await mfaCustomer('s2_uniform_pw')
      const wrongTotpUser = await mfaCustomer('s2_uniform_totp')

      const wrongPassword = await postLogin({
        email: wrongPasswordUser.email,
        password: `${harness.password}-wrong`,
        totpCode: await freshTotp(wrongPasswordUser),
      })
      const wrongTotp = await postLogin({
        email: wrongTotpUser.email,
        password: harness.password,
        totpCode: wrongCode(await freshTotp(wrongTotpUser)),
      })

      const passwordProblem = expectProblem(wrongPassword, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      const totpProblem = expectProblem(wrongTotp, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      expect(totpProblem['detail']).toBe(passwordProblem['detail'])
      expect(totpProblem['title']).toBe(passwordProblem['title'])
      expect(setCookies(wrongPassword)).toHaveLength(0)
      expect(setCookies(wrongTotp)).toHaveLength(0)
    })

    it('S2 SR-1.2 does not count failures older than 5 minutes: two failures, the window ageing out, then a third failure is 401 and the account stays ACTIVE', async () => {
      const user = await mfaCustomer('s2_window')
      expectProblem(
        await postLogin({ email: user.email, password: 'Wrong-1-password' }),
        401,
        ErrorCode.ERR_INVALID_CREDENTIALS,
      )
      expectProblem(
        await postLogin({ email: user.email, password: 'Wrong-2-password' }),
        401,
        ErrorCode.ERR_INVALID_CREDENTIALS,
      )
      // The window is stored on the user row (`first_failed_login_at`), which the app role updates:
      // move it 6 minutes into the past, the same effect as 6 minutes passing.
      const aged = await harness.pool.query(
        `UPDATE auth_schema.users SET first_failed_login_at = first_failed_login_at - interval '6 minutes'
          WHERE user_id = $1 AND failed_login_count = 2`,
        [user.userId],
      )
      expect(aged.rowCount).toBe(1)

      const third = await postLogin({ email: user.email, password: 'Wrong-3-password' })

      expectProblem(third, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      const row = await harness.pool.query<{ auth_status: string; failed: number }>(
        `SELECT auth_status::text AS auth_status, failed_login_count AS failed
           FROM auth_schema.users WHERE user_id = $1`,
        [user.userId],
      )
      expect(row.rows[0]).toEqual({ auth_status: 'ACTIVE', failed: 1 })
    })

    it('S2 SR-1.2 locks on the 3rd failure within 5 minutes: 423 ERR_ACCOUNT_LOCKED with Retry-After, LOCKED for 15 minutes, sessions revoked, notice sent', async () => {
      const user = await mfaCustomer('s2_lockout')
      const active = await login(harness, user)
      await authedGet(harness, active, '/api/v1/auth/me').expect(200)

      const first = await postLogin({ email: user.email, password: 'Wrong-1-password' })
      const second = await postLogin({ email: user.email, password: 'Wrong-2-password' })
      const third = await postLogin({ email: user.email, password: 'Wrong-3-password' })

      expectProblem(first, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      expectProblem(second, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      expectProblem(third, 423, ErrorCode.ERR_ACCOUNT_LOCKED)
      expect(third.headers['retry-after']).toBe('900')
      const row = await harness.pool.query<{ auth_status: string; minutes: number }>(
        `SELECT auth_status::text AS auth_status,
                round(extract(epoch FROM (locked_until - now())) / 60)::int AS minutes
           FROM auth_schema.users WHERE user_id = $1`,
        [user.userId],
      )
      expect(row.rows[0]).toEqual({ auth_status: 'LOCKED', minutes: 15 })
      // The lockout revokes the live session immediately and notifies the customer.
      expectProblem(
        await authedGet(harness, active, '/api/v1/auth/me'),
        401,
        ErrorCode.ERR_UNAUTHORIZED_ACCESS,
      )
      expect(
        harness.notifications.lockoutNotices.filter((n) => n.userId === user.userId),
      ).toHaveLength(1)

      // Valid credentials do not help while the lock is active.
      const whileLocked = await postLogin({
        email: user.email,
        password: harness.password,
        totpCode: await freshTotp(user),
      })
      expectProblem(whileLocked, 423, ErrorCode.ERR_ACCOUNT_LOCKED)
      expect(Number(whileLocked.headers['retry-after'])).toBeGreaterThan(0)
      expect(setCookies(whileLocked)).toHaveLength(0)

      const logs = await loginLogsFor(harness.pool, user.userId)
      // Three failed attempts (the third trips the lock) plus the refused attempt while locked.
      expect(logs.filter((log) => log.outcome === 'FAILURE')).toHaveLength(4)
      const locked = await expectOutboxCount(
        harness.pool,
        { eventType: AUTH_OUTBOX_EVENT_TYPE.ACCOUNT_LOCKED, aggregateId: user.userId },
        1,
      )
      await harness.drainOutbox({ eventIds: locked.map((event) => event.event_id) })
      expect(
        await auditLogsForEvents(
          harness.pool,
          locked.map((event) => event.event_id),
        ),
      ).toHaveLength(1)
    })

    it('S2 SR-1.2 counts a wrong TOTP like a wrong password: password, TOTP, password locks the account', async () => {
      const user = await mfaCustomer('s2_mixed')

      const first = await postLogin({ email: user.email, password: 'Wrong-1-password' })
      const second = await postLogin({
        email: user.email,
        password: harness.password,
        totpCode: wrongCode(await freshTotp(user)),
      })
      const third = await postLogin({ email: user.email, password: 'Wrong-3-password' })

      expectProblem(first, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      expectProblem(second, 401, ErrorCode.ERR_INVALID_CREDENTIALS)
      expectProblem(third, 423, ErrorCode.ERR_ACCOUNT_LOCKED)
    })

    it('S2 SR-1.2 lets login succeed once locked_until has passed and resets the failure counter', async () => {
      const user = await createUser(harness, {
        tag: 's2_expired_lock',
        mfa: true,
        authStatus: 'LOCKED',
        lockedUntil: new Date(Date.now() - 10_000),
      })

      const res = await postLogin({
        email: user.email,
        password: harness.password,
        totpCode: await freshTotp(user),
      }).expect(200)

      expect(responseBody(res)).toMatchObject({ user: { authStatus: 'ACTIVE' } })
      const row = await harness.pool.query<{ auth_status: string; failed_login_count: number }>(
        `SELECT auth_status::text AS auth_status, failed_login_count
           FROM auth_schema.users WHERE user_id = $1`,
        [user.userId],
      )
      expect(row.rows[0]).toEqual({ auth_status: 'ACTIVE', failed_login_count: 0 })
    })
  })

  describe('S3 frozen account login block (SR-1.5, ADR 0015, UC-01 1a)', () => {
    it('S3 SR-1.5 refuses login with 403 ERR_ACCOUNT_FROZEN and no cookies once staff froze the account through the real freeze flow', async () => {
      const owner = await mfaCustomer('s3_owner')
      const ownerSession = await login(harness, owner)
      const { accountId } = await openAccount(harness, ownerSession, 'CURRENT', '300.00')
      const staff = await createStaffSession(harness, 'BANK_STAFF', 's3_staff')
      const frozen = await freezeAccountViaApi(harness, staff, accountId)
      expect(frozen.status).toBe(200)
      const before = await snapshotAccount(harness.pool, accountId, owner.userId)

      const res = await postLogin({
        email: owner.email,
        password: harness.password,
        totpCode: await freshTotp(owner),
      })

      const problem = expectProblem(res, 403, ErrorCode.ERR_ACCOUNT_FROZEN)
      expect(problem['detail']).toBe(
        'Account is frozen. Contact bank staff for compliance clearance.',
      )
      expect(setCookies(res)).toHaveLength(0)
      const status = await harness.pool.query<{ auth_status: string }>(
        'SELECT auth_status::text AS auth_status FROM auth_schema.users WHERE user_id = $1',
        [owner.userId],
      )
      expect(status.rows[0]?.auth_status).toBe('FROZEN')
      const logs = await loginLogsFor(harness.pool, owner.userId)
      expect(logs.at(-1)).toMatchObject({
        outcome: 'FAILURE',
        failure_reason: ErrorCode.ERR_ACCOUNT_FROZEN,
      })
      await expectOutboxCount(
        harness.pool,
        {
          eventType: AUTH_OUTBOX_EVENT_TYPE.LOGIN_BLOCKED_FROZEN,
          aggregateId: owner.userId,
          outcome: 'FAILURE',
        },
        1,
      )
      // A blocked login moves no money.
      expect(await snapshotAccount(harness.pool, accountId, owner.userId)).toEqual(before)
    })
  })
})
