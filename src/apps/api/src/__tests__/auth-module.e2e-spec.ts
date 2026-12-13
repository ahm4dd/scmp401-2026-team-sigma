import { createCipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto'

import { Test } from '@nestjs/testing'
import bcrypt from 'bcrypt'
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { AppModule } from '@/app/app.module.js'
import { createLoggerParams } from '@/app/logger/logger.config.js'
import { configureApp } from '@/create-app.js'
import { NOTIFICATION_DISPATCHER_TOKEN } from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import { RECOVERY_COOLDOWN_PORT_TOKEN } from '@/modules/auth/application/ports/recovery-cooldown.port.js'
import { STEP_UP_MFA_PORT_TOKEN } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import { USER_KYC_STATUS_PORT_TOKEN } from '@/modules/auth/application/ports/user-kyc-status.port.js'
import {
  encodeBase32,
  generateTotpCode,
} from '@/modules/auth/infrastructure/adapters/rfc6238-totp.adapter.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { connectTestDatabase } from './support/database.js'
import { createTotpCodeIssuer } from './support/totp-codes.js'

import type {
  LockoutNoticeDispatchInput,
  MfaRecoveryNoticeDispatchInput,
  NotificationDispatcherPort,
  PasswordResetDispatchInput,
} from '@/modules/auth/application/ports/notification-dispatcher.port.js'
import type { RecoveryCooldownPort } from '@/modules/auth/application/ports/recovery-cooldown.port.js'
import type { StepUpMfaPort } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import type { UserKycStatusPort } from '@/modules/auth/application/ports/user-kyc-status.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { Client } from 'pg'
import type { DestinationStream } from 'pino'

const nextTotpCode = createTotpCodeIssuer()

class SpyNotificationDispatcher implements NotificationDispatcherPort {
  passwordResets: PasswordResetDispatchInput[] = []
  lockoutNotices: LockoutNoticeDispatchInput[] = []
  mfaRecoveryNotices: MfaRecoveryNoticeDispatchInput[] = []

  async dispatchPasswordResetToken(input: PasswordResetDispatchInput): Promise<void> {
    this.passwordResets.push(input)
  }

  async dispatchLockoutNotice(input: LockoutNoticeDispatchInput): Promise<void> {
    this.lockoutNotices.push(input)
  }

  async dispatchMfaRecoveryNotice(input: MfaRecoveryNoticeDispatchInput): Promise<void> {
    this.mfaRecoveryNotices.push(input)
  }

  reset(): void {
    this.passwordResets = []
    this.lockoutNotices = []
    this.mfaRecoveryNotices = []
  }
}

class E2eLogCapture implements DestinationStream {
  readonly lines: string[] = []

  write(chunk: string): void {
    for (const raw of chunk.split('\n')) {
      if (raw.trim().length > 0) {
        this.lines.push(raw)
      }
    }
  }
}

interface ProvisionedUser {
  readonly userId: string
  readonly email: string
  readonly password: string
  readonly phoneNumber: string
  readonly role: RoleValue
  readonly totpSecret: string
  readonly backupCode: string
}

function encryptV1(plaintext: string, mfaKeyBase64: string): string {
  const key = Buffer.from(mfaKeyBase64, 'base64')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`
}

function hmacBackup(code: string, pepper: string): string {
  return createHmac('sha256', pepper).update(code.trim().toUpperCase(), 'utf8').digest('hex')
}

function parseSetCookies(rawHeaders: unknown): {
  readonly sessionPair: string
  readonly csrfPair: string
  readonly csrfToken: string
  readonly sessionFlags: string
  readonly csrfFlags: string
} {
  if (!Array.isArray(rawHeaders)) {
    throw new TypeError('Expected Set-Cookie array header.')
  }
  const cookies = rawHeaders.filter((item): item is string => typeof item === 'string')
  const sessionHeader = cookies.find((c) => c.startsWith('sigma_session='))
  const csrfHeader = cookies.find((c) => c.startsWith('sigma_csrf='))
  if (!sessionHeader || !csrfHeader) {
    throw new Error('Missing sigma_session or sigma_csrf cookie in response.')
  }
  const sessionPair = sessionHeader.split(';')[0] ?? sessionHeader
  const csrfPair = csrfHeader.split(';')[0] ?? csrfHeader
  const csrfToken = csrfPair.slice('sigma_csrf='.length)
  return {
    sessionPair,
    csrfPair,
    csrfToken,
    sessionFlags: sessionHeader,
    csrfFlags: csrfHeader,
  }
}

const hasInfra = Boolean(
  process.env['DATABASE_URL'] && process.env['MIGRATOR_DATABASE_URL'] && process.env['REDIS_URL'],
)

describe.runIf(hasInfra)(
  'auth module E2E (UR-1, UR-8, SR-1.1..1.5, SR-4.1, DR-4, UC-01, UC-08)',
  () => {
    const savedEnv: Record<string, string | undefined> = {}
    const notifications = new SpyNotificationDispatcher()
    const logCapture = new E2eLogCapture()

    let app: NestExpressApplication
    let appDb: Client
    let migratorDb: Client
    let mfaKeyBase64: string
    let backupPepper: string
    let stepUpPort: StepUpMfaPort
    let cooldownPort: RecoveryCooldownPort
    let kycPort: UserKycStatusPort

    async function provisionUser(options: {
      readonly tag: string
      readonly role?: RoleValue
      readonly authStatus?: 'ACTIVE' | 'LOCKED' | 'FROZEN'
      readonly lockedUntil?: Date | null
      readonly password?: string
      readonly backupCode?: string
    }): Promise<ProvisionedUser> {
      const userId = randomUUID()
      const email = `${globalThis.e2ePrefix}_${options.tag}_${userId.slice(0, 8)}@sigma.local`
      const password = options.password ?? 'SigmaE2e!Pass2026'
      const phoneNumber = '+1-555-0142'
      const role = options.role ?? Role.CUSTOMER
      const totpSecret = encodeBase32(randomBytes(20))
      const backupCode =
        options.backupCode ?? randomBytes(5).toString('hex').toUpperCase().slice(0, 10)
      const passwordHash = await bcrypt.hash(password, 12)

      await migratorDb.query(
        `INSERT INTO auth_schema.users (
           user_id, email, full_name, phone_number, password_hash, role,
           auth_status, mfa_enabled, kyc_verified, kyc_id_encrypted,
           failed_login_count, locked_until, version
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, true, true, $8, $9, $10, 1)`,
        [
          userId,
          email,
          `E2E ${options.tag}`,
          encryptV1(phoneNumber, mfaKeyBase64),
          passwordHash,
          role,
          options.authStatus ?? 'ACTIVE',
          encryptV1(`KYC-${options.tag}`, mfaKeyBase64),
          options.authStatus === 'LOCKED' ? 3 : 0,
          options.lockedUntil ?? null,
        ],
      )

      await migratorDb.query(
        `INSERT INTO auth_schema.password_history (user_id, password_hash) VALUES ($1, $2)`,
        [userId, passwordHash],
      )

      await migratorDb.query(
        `INSERT INTO auth_schema.mfa_factors (user_id, factor_type, mfa_secret_encrypted, is_active, verified_at)
         VALUES ($1, 'TOTP', $2, true, now())`,
        [userId, encryptV1(totpSecret, mfaKeyBase64)],
      )

      await migratorDb.query(
        `INSERT INTO auth_schema.mfa_backup_codes (user_id, backup_code_hash)
         VALUES ($1, $2)`,
        [userId, hmacBackup(backupCode, backupPepper)],
      )

      return { userId, email, password, phoneNumber, role, totpSecret, backupCode }
    }

    beforeAll(async () => {
      const defaults: Record<string, string> = {
        JWT_SECRET: 'e2e-jwt-secret-at-least-32-characters-long',
        COOKIE_SECRET: 'e2e-cookie-secret-at-least-32-characters-long',
        MFA_ENCRYPTION_KEY: 'cmVwbGFjZS13aXRoLTMyLWJ5dGUtZGV2LW1mYS1rZXk=',
        BACKUP_CODE_PEPPER: 'replace-with-at-least-32-random-characters',
      }
      for (const [key, fallback] of Object.entries(defaults)) {
        savedEnv[key] = process.env[key]
        process.env[key] = process.env[key] || fallback
      }
      // Override auth rate limit inside this multi-user lockout/recovery suite so the
      // 50+ auth calls in 2s exercise SR-1.2/1.3/1.4 without tripping the 5/min perimeter throttle.
      savedEnv['RATE_LIMIT_AUTH_MAX'] = process.env['RATE_LIMIT_AUTH_MAX']
      process.env['RATE_LIMIT_AUTH_MAX'] = '200'
      mfaKeyBase64 = process.env['MFA_ENCRYPTION_KEY'] as string
      backupPepper = process.env['BACKUP_CODE_PEPPER'] as string

      appDb = await connectTestDatabase('DATABASE_URL')
      migratorDb = await connectTestDatabase('MIGRATOR_DATABASE_URL')

      const moduleRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(NOTIFICATION_DISPATCHER_TOKEN)
        .useValue(notifications)
        .overrideProvider(PARAMS_PROVIDER_TOKEN)
        .useValue(createLoggerParams('info', 'development', logCapture))
        .compile()

      app = moduleRef.createNestApplication<NestExpressApplication>({ bufferLogs: true })
      configureApp(app)
      await app.init()

      stepUpPort = moduleRef.get<StepUpMfaPort>(STEP_UP_MFA_PORT_TOKEN)
      cooldownPort = moduleRef.get<RecoveryCooldownPort>(RECOVERY_COOLDOWN_PORT_TOKEN)
      kycPort = moduleRef.get<UserKycStatusPort>(USER_KYC_STATUS_PORT_TOKEN)
    })

    beforeEach(() => {
      notifications.reset()
    })

    afterAll(async () => {
      if (app) {
        await app.close()
      }
      await appDb?.end()
      await migratorDb?.end()
      for (const [key, val] of Object.entries(savedEnv)) {
        if (val === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = val
        }
      }
    })

    it('authenticates via 1-step inline TOTP and 2-step challenge, enforces TOTP replay & logout revocation (SR-1.1, UC-01)', async () => {
      const user = await provisionUser({ tag: 'login' })
      const totp1 = await nextTotpCode(user.userId, user.totpSecret)

      // 1-step inline TOTP login
      const inlineRes = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: user.password, totpCode: totp1 })
        .expect(200)

      expect(inlineRes.headers['cache-control']).toBe('no-store')
      expect(inlineRes.body).toMatchObject({
        mfaRequired: false,
        user: {
          userId: user.userId,
          email: user.email,
          phoneNumber: user.phoneNumber,
          role: Role.CUSTOMER,
          authStatus: 'ACTIVE',
        },
      })
      const inlineCookies = parseSetCookies(inlineRes.headers['set-cookie'])
      expect(inlineCookies.sessionFlags).toContain('HttpOnly')
      expect(inlineCookies.sessionFlags).toContain('Secure')
      expect(inlineCookies.sessionFlags).toContain('SameSite=Strict')
      expect(inlineCookies.sessionFlags).toContain('Path=/')
      expect(inlineCookies.csrfFlags).not.toContain('HttpOnly')
      expect(inlineCookies.csrfFlags).toContain('Secure')
      expect(inlineCookies.csrfFlags).toContain('SameSite=Strict')

      // Replaying the same TOTP code in the same 30s window is rejected
      const replayRes = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: user.email, password: user.password, totpCode: totp1 })
        .expect(401)
      expect(replayRes.body.errorCode).toBe(ErrorCode.ERR_INVALID_CREDENTIALS)

      // GET /api/v1/auth/me works with valid cookie
      const meRes = await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Cookie', `${inlineCookies.sessionPair}; ${inlineCookies.csrfPair}`)
        .expect(200)
      expect(meRes.body.user.userId).toBe(user.userId)
      expect(await kycPort.getUserSecurityContext(user.userId)).toEqual({
        userId: user.userId,
        role: Role.CUSTOMER,
        authStatus: 'ACTIVE',
        kycVerified: true,
      })

      // POST /api/v1/auth/logout revokes Redis JTI + DB session immediately
      await request(app.getHttpServer())
        .post('/api/v1/auth/logout')
        .set('Cookie', `${inlineCookies.sessionPair}; ${inlineCookies.csrfPair}`)
        .set('X-CSRF-Token', inlineCookies.csrfToken)
        .expect(204)

      const afterLogout = await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Cookie', `${inlineCookies.sessionPair}; ${inlineCookies.csrfPair}`)
        .expect(401)
      expect(afterLogout.body.errorCode).toBe(ErrorCode.ERR_UNAUTHORIZED_ACCESS)

      // 2-step MFA challenge flow (using next step TOTP on a second isolated user)
      const user2 = await provisionUser({ tag: 'challenge' })
      const step1 = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: user2.email, password: user2.password })
        .expect(200)

      expect(step1.body.mfaRequired).toBe(true)
      expect(step1.body.challengeToken).toMatch(/^mfa_chg_/u)

      const totp2 = await nextTotpCode(user2.userId, user2.totpSecret)
      const step2 = await request(app.getHttpServer())
        .post('/api/v1/auth/mfa/verify')
        .send({ challengeToken: step1.body.challengeToken, totpCode: totp2 })
        .expect(200)
      expect(step2.body.mfaRequired).toBe(false)

      // Replaying consumed challengeToken fails
      const challengeReplay = await request(app.getHttpServer())
        .post('/api/v1/auth/mfa/verify')
        .send({ challengeToken: step1.body.challengeToken, totpCode: totp2 })
        .expect(401)
      expect(challengeReplay.body.errorCode).toBe(ErrorCode.ERR_INVALID_CREDENTIALS)
    })

    it('enforces 3-in-5m lockout with Retry-After, session revocation, FROZEN block, and expired lockout auto-unlock (SR-1.2, SR-1.5)', async () => {
      const target = await provisionUser({ tag: 'lockout' })
      const priorTotp = await nextTotpCode(target.userId, target.totpSecret)
      const activeLogin = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: target.email, password: target.password, totpCode: priorTotp })
        .expect(200)
      const activeCookies = parseSetCookies(activeLogin.headers['set-cookie'])

      await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Cookie', `${activeCookies.sessionPair}; ${activeCookies.csrfPair}`)
        .expect(200)

      const f1 = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: target.email, password: 'WrongPassword1!' })
        .expect(401)
      expect(f1.body.errorCode).toBe(ErrorCode.ERR_INVALID_CREDENTIALS)

      const f2 = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: target.email, password: 'WrongPassword2!' })
        .expect(401)
      expect(f2.body.errorCode).toBe(ErrorCode.ERR_INVALID_CREDENTIALS)

      const f3 = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: target.email, password: 'WrongPassword3!' })
        .expect(423)
      expect(f3.body.errorCode).toBe(ErrorCode.ERR_ACCOUNT_LOCKED)
      expect(Number(f3.headers['retry-after'])).toBeGreaterThan(0)
      expect(notifications.lockoutNotices).toHaveLength(1)

      // Lockout immediately revokes active sessions in PostgreSQL and Redis (M3)
      await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Cookie', `${activeCookies.sessionPair}; ${activeCookies.csrfPair}`)
        .expect(401)

      // Valid credentials still rejected while actively locked
      const totpValid = await nextTotpCode(target.userId, target.totpSecret)
      const whileLocked = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: target.email, password: target.password, totpCode: totpValid })
        .expect(423)
      expect(whileLocked.body.errorCode).toBe(ErrorCode.ERR_ACCOUNT_LOCKED)

      // Verify DR-4 outbox + login_logs rows exist
      const { rows: outboxRows } = await appDb.query<{ event_type: string }>(
        `SELECT event_type FROM audit_schema.outbox_events WHERE aggregate_id = $1`,
        [target.userId],
      )
      expect(outboxRows.some((r) => r.event_type === 'auth.account_locked')).toBe(true)

      const { rows: logRows } = await appDb.query<{ outcome: string }>(
        `SELECT outcome FROM audit_schema.login_logs WHERE user_id = $1`,
        [target.userId],
      )
      expect(logRows.length).toBeGreaterThanOrEqual(4)

      // FROZEN user cannot log in
      const frozen = await provisionUser({ tag: 'frozen', authStatus: 'FROZEN' })
      const frozenRes = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: frozen.email, password: frozen.password })
        .expect(403)
      expect(frozenRes.body.errorCode).toBe(ErrorCode.ERR_ACCOUNT_FROZEN)

      // Expired LOCKED user auto-unlocks cleanly on login
      const expiredLock = await provisionUser({
        tag: 'autounlock',
        authStatus: 'LOCKED',
        lockedUntil: new Date(Date.now() - 10_000),
      })
      const expiredTotp = await nextTotpCode(expiredLock.userId, expiredLock.totpSecret)
      const unlockedRes = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: expiredLock.email, password: expiredLock.password, totpCode: expiredTotp })
        .expect(200)
      expect(unlockedRes.body.user.authStatus).toBe('ACTIVE')
    })

    it('enforces double-submit CSRF and RBAC with audit logging (SR-4.1, Rule 02)', async () => {
      const customer = await provisionUser({ tag: 'rbac' })
      const totp = await nextTotpCode(customer.userId, customer.totpSecret)
      const loginRes = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: customer.email, password: customer.password, totpCode: totp })
        .expect(200)
      const cookies = parseSetCookies(loginRes.headers['set-cookie'])

      // Missing / mismatched CSRF on unsafe route -> 403 ERR_CSRF_INVALID
      const noCsrf = await request(app.getHttpServer())
        .post('/api/v1/auth/logout')
        .set('Cookie', `${cookies.sessionPair}; ${cookies.csrfPair}`)
        .expect(403)
      expect(noCsrf.body.errorCode).toBe(ErrorCode.ERR_CSRF_INVALID)

      const badCsrf = await request(app.getHttpServer())
        .post('/api/v1/auth/logout')
        .set('Cookie', `${cookies.sessionPair}; ${cookies.csrfPair}`)
        .set('X-CSRF-Token', 'tampered-csrf-token')
        .expect(403)
      expect(badCsrf.body.errorCode).toBe(ErrorCode.ERR_CSRF_INVALID)

      // CUSTOMER calling staff unlock route -> 403 ERR_FORBIDDEN_ROLE + outbox audit
      const forbiddenRole = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/unlock')
        .set('Cookie', `${cookies.sessionPair}; ${cookies.csrfPair}`)
        .set('X-CSRF-Token', cookies.csrfToken)
        .send({ userId: customer.userId, reasonCode: 'UNAUTHORIZED_TEST' })
        .expect(403)
      expect(forbiddenRole.body.errorCode).toBe(ErrorCode.ERR_FORBIDDEN_ROLE)

      const { rows: auditRows } = await appDb.query<{ event_type: string }>(
        `SELECT event_type FROM audit_schema.outbox_events WHERE aggregate_id = $1`,
        [customer.userId],
      )
      expect(auditRows.some((r) => r.event_type === 'auth.forbidden_role')).toBe(true)
    })

    it('issues and consumes single-use payload-bound step-up MFA proofs and locks on 3 bad step-up TOTPs', async () => {
      const customer = await provisionUser({ tag: 'stepup' })
      // Use -30s step for login and current step for step-up so steps do not collide
      const loginTotp = await nextTotpCode(customer.userId, customer.totpSecret)
      const loginRes = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: customer.email, password: customer.password, totpCode: loginTotp })
        .expect(200)
      const cookies = parseSetCookies(loginRes.headers['set-cookie'])

      const fromAccountId = randomUUID()
      const toAccountId = randomUUID()
      const stepUpTotp = await nextTotpCode(customer.userId, customer.totpSecret)
      const stepUpRes = await request(app.getHttpServer())
        .post('/api/v1/auth/mfa/step-up')
        .set('Cookie', `${cookies.sessionPair}; ${cookies.csrfPair}`)
        .set('X-CSRF-Token', cookies.csrfToken)
        .send({
          action: 'TRANSFER',
          totpCode: stepUpTotp,
          fromAccountId,
          toAccountId,
          amount: '3000.00',
        })
        .expect(200)

      const stepUpToken = stepUpRes.body.stepUpToken as string
      expect(stepUpToken).toMatch(/^stp_/u)

      // Mismatched payload fails without burning the valid token
      await expect(
        stepUpPort.verifyAndConsume({
          userId: customer.userId,
          role: Role.CUSTOMER,
          payload: {
            action: 'TRANSFER',
            fromAccountId,
            toAccountId,
            amount: '9999.00',
          },
          token: stepUpToken,
          requestId: 'req_mismatch',
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_STEP_UP_MFA_REQUIRED }))

      // Exact payload succeeds once (even with normalized 4-dp string)
      await expect(
        stepUpPort.verifyAndConsume({
          userId: customer.userId,
          role: Role.CUSTOMER,
          payload: {
            action: 'TRANSFER',
            fromAccountId,
            toAccountId,
            amount: '3000.0000',
          },
          token: stepUpToken,
          requestId: 'req_match',
        }),
      ).resolves.toBeUndefined()

      // Replay fails
      await expect(
        stepUpPort.verifyAndConsume({
          userId: customer.userId,
          role: Role.CUSTOMER,
          payload: {
            action: 'TRANSFER',
            fromAccountId,
            toAccountId,
            amount: '3000.00',
          },
          token: stepUpToken,
          requestId: 'req_replay',
        }),
      ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_STEP_UP_MFA_REQUIRED }))

      // 3 invalid step-up TOTPs lock the user and immediately revoke active session
      for (const badCode of ['000000', '999999']) {
        const res = await request(app.getHttpServer())
          .post('/api/v1/auth/mfa/step-up')
          .set('Cookie', `${cookies.sessionPair}; ${cookies.csrfPair}`)
          .set('X-CSRF-Token', cookies.csrfToken)
          .send({
            action: 'TRANSFER',
            totpCode: badCode,
            fromAccountId,
            toAccountId,
            amount: '3000.00',
          })
          .expect(401)
        expect(res.body.errorCode).toBe(ErrorCode.ERR_INVALID_CREDENTIALS)
      }

      const third = await request(app.getHttpServer())
        .post('/api/v1/auth/mfa/step-up')
        .set('Cookie', `${cookies.sessionPair}; ${cookies.csrfPair}`)
        .set('X-CSRF-Token', cookies.csrfToken)
        .send({
          action: 'TRANSFER',
          totpCode: '111111',
          fromAccountId,
          toAccountId,
          amount: '3000.00',
        })
        .expect(423)
      expect(third.body.errorCode).toBe(ErrorCode.ERR_ACCOUNT_LOCKED)

      await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Cookie', `${cookies.sessionPair}; ${cookies.csrfPair}`)
        .expect(401)
    })

    it('completes password recovery, blocks last-5 password reuse, revokes sessions, and enforces >3 recovery limit (SR-1.3, UC-08)', async () => {
      const customer = await provisionUser({ tag: 'pwreset', password: 'InitialPassword!2026' })
      const loginTotp = await nextTotpCode(customer.userId, customer.totpSecret)
      const loginRes = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: customer.email, password: customer.password, totpCode: loginTotp })
        .expect(200)
      const cookies = parseSetCookies(loginRes.headers['set-cookie'])

      // Uniform 202 for unknown and existing emails
      const unknownReq = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/password/request')
        .send({ email: 'does-not-exist@sigma.local' })
        .expect(202)
      expect(unknownReq.body.accepted).toBe(true)
      expect(notifications.passwordResets).toHaveLength(0)

      const knownReq = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/password/request')
        .send({ email: customer.email })
        .expect(202)
      expect(knownReq.body).toEqual(unknownReq.body)
      expect(notifications.passwordResets).toHaveLength(1)

      const resetToken = notifications.passwordResets[0]!.resetToken
      const currentTotp = await nextTotpCode(customer.userId, customer.totpSecret)

      // Reusing current password fails with 422 ERR_PASSWORD_REUSE_NOT_ALLOWED
      const reuseRes = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/password/confirm')
        .send({
          resetToken,
          newPassword: customer.password,
          totpCode: currentTotp,
        })
        .expect(422)
      expect(reuseRes.body.errorCode).toBe(ErrorCode.ERR_PASSWORD_REUSE_NOT_ALLOWED)

      // Same TOTP code remains valid immediately after 422 password-reuse rejection (M2)
      const newPassword = 'UpdatedSecurePass!2026'
      const confirmRes = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/password/confirm')
        .send({
          resetToken,
          newPassword,
          totpCode: currentTotp,
        })
        .expect(200)
      expect(confirmRes.body).toMatchObject({
        status: 'PASSWORD_RESET_COMPLETED',
        sessionsRevoked: true,
      })

      // Existing session cookie immediately invalid
      await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Cookie', `${cookies.sessionPair}; ${cookies.csrfPair}`)
        .expect(401)

      // Backup-code confirmation also succeeds on a fresh reset token
      await request(app.getHttpServer())
        .post('/api/v1/auth/recover/password/request')
        .send({ email: customer.email })
        .expect(202)
      const backupResetToken = notifications.passwordResets[1]!.resetToken
      await request(app.getHttpServer())
        .post('/api/v1/auth/recover/password/confirm')
        .send({
          resetToken: backupResetToken,
          newPassword: 'SecondSecurePass!2026',
          backupCode: customer.backupCode,
        })
        .expect(200)

      // 3 failures are tolerated (401); the 4th (> 3) triggers ERR_RECOVERY_TOKEN_INVALID & escalation audit
      const limitedUser = await provisionUser({ tag: 'pwlimit' })
      await request(app.getHttpServer())
        .post('/api/v1/auth/recover/password/request')
        .send({ email: limitedUser.email })
        .expect(202)
      const limitedToken = notifications.passwordResets[2]!.resetToken

      await request(app.getHttpServer())
        .post('/api/v1/auth/recover/password/confirm')
        .send({ resetToken: limitedToken, newPassword: 'ValidNewPass!2026', totpCode: '000000' })
        .expect(401)
      await request(app.getHttpServer())
        .post('/api/v1/auth/recover/password/confirm')
        .send({ resetToken: limitedToken, newPassword: 'ValidNewPass!2026', totpCode: '000000' })
        .expect(401)
      await request(app.getHttpServer())
        .post('/api/v1/auth/recover/password/confirm')
        .send({ resetToken: limitedToken, newPassword: 'ValidNewPass!2026', totpCode: '000000' })
        .expect(401)
      const fourthFail = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/password/confirm')
        .send({ resetToken: limitedToken, newPassword: 'ValidNewPass!2026', totpCode: '000000' })
        .expect(400)
      expect(fourthFail.body.errorCode).toBe(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)
    })

    it('recovers MFA via BACKUP_CODE and STAFF_KYC_VERIFICATION with 24h $200/day cooldown and unlocks LOCKED accounts (SR-1.4, SR-1.5)', async () => {
      const customer = await provisionUser({ tag: 'mfarec' })
      const loginTotp = await nextTotpCode(customer.userId, customer.totpSecret)
      const custLogin = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: customer.email, password: customer.password, totpCode: loginTotp })
        .expect(200)
      const custCookies = parseSetCookies(custLogin.headers['set-cookie'])

      // Recover MFA via single-use backup code
      const mfaRecRes = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/mfa')
        .send({
          email: customer.email,
          recoveryMethod: 'BACKUP_CODE',
          backupCode: customer.backupCode,
        })
        .expect(200)
      expect(mfaRecRes.body).toMatchObject({
        status: 'MFA_RECOVERY_COMPLETED',
        sessionsRevoked: true,
        dailyOutboundCap: '200.0000',
        currency: 'USD',
      })

      // Active session revoked & cooldown active via port
      await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Cookie', `${custCookies.sessionPair}; ${custCookies.csrfPair}`)
        .expect(401)

      const cooldown = await cooldownPort.getCooldownStatus(customer.userId)
      expect(cooldown.active).toBe(true)
      expect(cooldown.dailyOutboundCap).toBe('200.0000')

      // Replaying consumed backup code fails
      const replayBackup = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/mfa')
        .send({
          email: customer.email,
          recoveryMethod: 'BACKUP_CODE',
          backupCode: customer.backupCode,
        })
        .expect(400)
      expect(replayBackup.body.errorCode).toBe(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)

      // The new secret is returned once and is the one that now signs the customer in (#124)
      expect(mfaRecRes.headers['cache-control']).toBe('no-store')
      const provisioningUri = new URL(String(mfaRecRes.body.totpProvisioningUri))
      expect(provisioningUri.protocol).toBe('otpauth:')
      const newTotpSecret = String(provisioningUri.searchParams.get('secret'))
      expect(newTotpSecret).toMatch(/^[A-Z2-7]{32}$/u)
      expect(newTotpSecret).not.toBe(customer.totpSecret)

      const oldFactorLogin = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email: customer.email,
          password: customer.password,
          // Old factor after recovery: must be rejected, so it does not need a fresh step.
          totpCode: generateTotpCode(customer.totpSecret),
        })
        .expect(401)
      expect(oldFactorLogin.body.errorCode).toBe(ErrorCode.ERR_INVALID_CREDENTIALS)

      await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email: customer.email,
          password: customer.password,
          // Steps are spent per user, not per secret, so the issuer skips this user's earlier ones.
          totpCode: await nextTotpCode(customer.userId, newTotpSecret),
        })
        .expect(200)

      // Staff KYC verification reference flow
      const staff = await provisionUser({ tag: 'staff', role: Role.BANK_STAFF })
      const staffLoginTotp = await nextTotpCode(staff.userId, staff.totpSecret)
      const staffLogin = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: staff.email, password: staff.password, totpCode: staffLoginTotp })
        .expect(200)
      const staffCookies = parseSetCookies(staffLogin.headers['set-cookie'])

      // Staff issue the KYC reference over HTTP: RBAC, CSRF and a bound step-up proof (#125)
      const kycTarget = await provisionUser({ tag: 'kyctarget' })
      const referenceBody = { userId: kycTarget.userId, reasonCode: 'KYC_REVERIFIED_IN_BRANCH' }
      const referenceRoute = '/api/v1/auth/recover/mfa/staff-reference'

      const targetLogin = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({
          email: kycTarget.email,
          password: kycTarget.password,
          totpCode: await nextTotpCode(kycTarget.userId, kycTarget.totpSecret),
        })
        .expect(200)
      const targetCookies = parseSetCookies(targetLogin.headers['set-cookie'])
      const customerOnRoute = await request(app.getHttpServer())
        .post(referenceRoute)
        .set('Cookie', `${targetCookies.sessionPair}; ${targetCookies.csrfPair}`)
        .set('X-CSRF-Token', targetCookies.csrfToken)
        .send(referenceBody)
        .expect(403)
      expect(customerOnRoute.body.errorCode).toBe(ErrorCode.ERR_FORBIDDEN_ROLE)

      const referenceNoCsrf = await request(app.getHttpServer())
        .post(referenceRoute)
        .set('Cookie', `${staffCookies.sessionPair}; ${staffCookies.csrfPair}`)
        .send(referenceBody)
        .expect(403)
      expect(referenceNoCsrf.body.errorCode).toBe(ErrorCode.ERR_CSRF_INVALID)

      const referenceNoStepUp = await request(app.getHttpServer())
        .post(referenceRoute)
        .set('Cookie', `${staffCookies.sessionPair}; ${staffCookies.csrfPair}`)
        .set('X-CSRF-Token', staffCookies.csrfToken)
        .send(referenceBody)
        .expect(403)
      expect(referenceNoStepUp.body.errorCode).toBe(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)

      const referenceStepUp = await request(app.getHttpServer())
        .post('/api/v1/auth/mfa/step-up')
        .set('Cookie', `${staffCookies.sessionPair}; ${staffCookies.csrfPair}`)
        .set('X-CSRF-Token', staffCookies.csrfToken)
        .send({
          action: 'MFA_RECOVERY_REFERENCE',
          // One use per TOTP step per user: login took the previous step, this takes the
          // current one, and the unlock step-up below takes the next, so they never collide.
          totpCode: await nextTotpCode(staff.userId, staff.totpSecret),
          ...referenceBody,
        })
        .expect(200)

      // A proof bound to another reason code is rejected
      const referenceWrongBinding = await request(app.getHttpServer())
        .post(referenceRoute)
        .set('Cookie', `${staffCookies.sessionPair}; ${staffCookies.csrfPair}`)
        .set('X-CSRF-Token', staffCookies.csrfToken)
        .set('X-Step-Up-Token', referenceStepUp.body.stepUpToken)
        .send({ ...referenceBody, reasonCode: 'SOME_OTHER_REASON' })
        .expect(403)
      expect(referenceWrongBinding.body.errorCode).toBe(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)

      const issuedRes = await request(app.getHttpServer())
        .post(referenceRoute)
        .set('Cookie', `${staffCookies.sessionPair}; ${staffCookies.csrfPair}`)
        .set('X-CSRF-Token', staffCookies.csrfToken)
        .set('X-Step-Up-Token', referenceStepUp.body.stepUpToken)
        .send(referenceBody)
        .expect(201)
      expect(issuedRes.headers['cache-control']).toBe('no-store')
      expect(issuedRes.body).toMatchObject({
        userId: kycTarget.userId,
        issuedBy: staff.userId,
        reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
      })
      const staffReference = String(issuedRes.body.staffVerificationReference)
      expect(staffReference).toMatch(/^KYC-CLR-[0-9A-F]{32}$/u)

      // The step-up proof is single use
      const replayedProof = await request(app.getHttpServer())
        .post(referenceRoute)
        .set('Cookie', `${staffCookies.sessionPair}; ${staffCookies.csrfPair}`)
        .set('X-CSRF-Token', staffCookies.csrfToken)
        .set('X-Step-Up-Token', referenceStepUp.body.stepUpToken)
        .send(referenceBody)
        .expect(403)
      expect(replayedProof.body.errorCode).toBe(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)

      const kycRecover = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/mfa')
        .send({
          email: kycTarget.email,
          recoveryMethod: 'STAFF_KYC_VERIFICATION',
          staffVerificationReference: staffReference,
        })
        .expect(200)
      expect(kycRecover.body.status).toBe('MFA_RECOVERY_COMPLETED')

      // The reference is single use
      const kycReplay = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/mfa')
        .send({
          email: kycTarget.email,
          recoveryMethod: 'STAFF_KYC_VERIFICATION',
          staffVerificationReference: staffReference,
        })
        .expect(400)
      expect(kycReplay.body.errorCode).toBe(ErrorCode.ERR_RECOVERY_TOKEN_INVALID)

      // Staff unlock of LOCKED user with ACCOUNT_UNLOCK step-up MFA (SR-1.5, ADR 0013)
      const lockedTarget = await provisionUser({
        tag: 'unlocktarget',
        authStatus: 'LOCKED',
        lockedUntil: new Date(Date.now() + 600_000),
      })

      const missingStepUp = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/unlock')
        .set('Cookie', `${staffCookies.sessionPair}; ${staffCookies.csrfPair}`)
        .set('X-CSRF-Token', staffCookies.csrfToken)
        .send({
          userId: lockedTarget.userId,
          reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
        })
        .expect(403)
      expect(missingStepUp.body.errorCode).toBe(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)

      const staffStepUpTotp = await nextTotpCode(staff.userId, staff.totpSecret)
      const unlockStepUp = await request(app.getHttpServer())
        .post('/api/v1/auth/mfa/step-up')
        .set('Cookie', `${staffCookies.sessionPair}; ${staffCookies.csrfPair}`)
        .set('X-CSRF-Token', staffCookies.csrfToken)
        .send({
          action: 'ACCOUNT_UNLOCK',
          totpCode: staffStepUpTotp,
          userId: lockedTarget.userId,
          reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
        })
        .expect(200)

      const unlockRes = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/unlock')
        .set('Cookie', `${staffCookies.sessionPair}; ${staffCookies.csrfPair}`)
        .set('X-CSRF-Token', staffCookies.csrfToken)
        .set('X-Step-Up-Token', unlockStepUp.body.stepUpToken)
        .send({
          userId: lockedTarget.userId,
          reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
          complianceNote: 'Verified government ID',
        })
        .expect(200)
      expect(unlockRes.body).toMatchObject({
        userId: lockedTarget.userId,
        authStatus: 'ACTIVE',
        unlockedBy: staff.userId,
        reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
      })

      // ADMIN_AUDITOR attempting to unlock a FROZEN user -> 403 ERR_ACCOUNT_FROZEN
      const auditor = await provisionUser({ tag: 'auditor', role: Role.ADMIN_AUDITOR })
      const frozenTarget = await provisionUser({ tag: 'frozunlock', authStatus: 'FROZEN' })
      const auditorLoginTotp = await nextTotpCode(auditor.userId, auditor.totpSecret)
      const auditorLogin = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ email: auditor.email, password: auditor.password, totpCode: auditorLoginTotp })
        .expect(200)
      const auditorCookies = parseSetCookies(auditorLogin.headers['set-cookie'])

      const auditorStepUpTotp = await nextTotpCode(auditor.userId, auditor.totpSecret)
      const frozenStepUp = await request(app.getHttpServer())
        .post('/api/v1/auth/mfa/step-up')
        .set('Cookie', `${auditorCookies.sessionPair}; ${auditorCookies.csrfPair}`)
        .set('X-CSRF-Token', auditorCookies.csrfToken)
        .send({
          action: 'ACCOUNT_UNLOCK',
          totpCode: auditorStepUpTotp,
          userId: frozenTarget.userId,
          reasonCode: 'FROZEN_ATTEMPT',
        })
        .expect(200)

      const frozenUnlock = await request(app.getHttpServer())
        .post('/api/v1/auth/recover/unlock')
        .set('Cookie', `${auditorCookies.sessionPair}; ${auditorCookies.csrfPair}`)
        .set('X-CSRF-Token', auditorCookies.csrfToken)
        .set('X-Step-Up-Token', frozenStepUp.body.stepUpToken)
        .send({
          userId: frozenTarget.userId,
          reasonCode: 'FROZEN_ATTEMPT',
        })
        .expect(403)
      expect(frozenUnlock.body.errorCode).toBe(ErrorCode.ERR_ACCOUNT_FROZEN)

      // Redaction check: zero sensitive credentials or tokens in Pino logs
      const joinedLogs = logCapture.lines.join('\n')
      expect(joinedLogs).not.toContain('SigmaE2e!Pass2026')
      expect(joinedLogs).not.toContain('UpdatedSecurePass!2026')
      expect(joinedLogs).not.toContain(customer.totpSecret)
      expect(joinedLogs).not.toContain(customer.backupCode)
      expect(joinedLogs).not.toContain(staffReference)
    })
  },
)
