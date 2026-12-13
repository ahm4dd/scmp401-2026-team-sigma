import { randomUUID } from 'node:crypto'

import { createTotpCodeIssuer } from '@/__tests__/support/totp-codes.js'

import type { RtmHarness } from './app-harness.js'
import type { TestUser } from './fixtures.js'
import type { Redis } from 'ioredis'
import type request from 'supertest'

/** One issuer per test file: it tracks the TOTP steps already spent per user (#145). */
const nextTotpCode = createTotpCodeIssuer()

export interface Session {
  readonly user: TestUser
  readonly cookieHeader: string
  readonly csrfToken: string
}

type PendingRequest = ReturnType<ReturnType<typeof request>['post']>

export interface MutateOptions {
  /** `X-Idempotency-Key`; a fresh UUID v4 by default, `null` omits the header. */
  readonly idempotencyKey?: string | null
  readonly stepUpToken?: string
  readonly headers?: Readonly<Record<string, string>>
}

export function parseAuthCookies(rawSetCookie: unknown): {
  cookieHeader: string
  csrfToken: string
} {
  const entries =
    Array.isArray(rawSetCookie) && rawSetCookie.every((c): c is string => typeof c === 'string')
      ? rawSetCookie
      : []
  const sessionPair = entries.find((c) => c.startsWith('sigma_session='))?.split(';', 1)[0]
  const csrfPair = entries.find((c) => c.startsWith('sigma_csrf='))?.split(';', 1)[0]
  if (!sessionPair || !csrfPair) {
    throw new Error('Expected sigma_session and sigma_csrf Set-Cookie headers from login.')
  }
  return {
    cookieHeader: `${sessionPair}; ${csrfPair}`,
    csrfToken: csrfPair.slice('sigma_csrf='.length),
  }
}

/** Logs in through the public API (inline TOTP when the user has MFA) and returns the cookies. */
export async function login(harness: RtmHarness, user: TestUser): Promise<Session> {
  const body =
    user.totpSecret === null
      ? { email: user.email, password: harness.password }
      : {
          email: user.email,
          password: harness.password,
          totpCode: await nextTotpCode(user.userId, user.totpSecret),
        }
  const res = await harness.http().post('/api/v1/auth/login').send(body).expect(200)
  return { user, ...parseAuthCookies(res.headers['set-cookie']) }
}

export function authedGet(harness: RtmHarness, session: Session, path: string) {
  return harness.http().get(path).set('Cookie', session.cookieHeader)
}

/**
 * An unsafe authenticated request: session cookie, matching CSRF header and, by default, a fresh
 * UUID v4 idempotency key (one per call, i.e. one per user intent).
 */
export function authedPost(
  harness: RtmHarness,
  session: Session,
  path: string,
  body: Record<string, unknown>,
  options: MutateOptions = {},
): PendingRequest {
  const req = harness
    .http()
    .post(path)
    .set('Cookie', session.cookieHeader)
    .set('X-CSRF-Token', session.csrfToken)
  const key = options.idempotencyKey === undefined ? randomUUID() : options.idempotencyKey
  if (key !== null) {
    req.set('X-Idempotency-Key', key)
  }
  if (options.stepUpToken !== undefined) {
    req.set('X-Step-Up-Token', options.stepUpToken)
  }
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    req.set(name, value)
  }
  return req.send(body)
}

/** Mints a single-use step-up proof (SR-3.4, ADR 0013) bound to one action payload. */
export async function mintStepUpProof(
  harness: RtmHarness,
  session: Session,
  payload: Record<string, unknown>,
): Promise<string> {
  if (session.user.totpSecret === null) {
    throw new Error('Step-up MFA needs a user with a TOTP secret.')
  }
  const res = await authedPost(
    harness,
    session,
    '/api/v1/auth/mfa/step-up',
    { ...payload, totpCode: await nextTotpCode(session.user.userId, session.user.totpSecret) },
    { idempotencyKey: null },
  ).expect(200)
  const token: unknown = res.body?.stepUpToken
  if (typeof token !== 'string') {
    throw new TypeError('Step-up response carried no stepUpToken.')
  }
  return token
}

/** Mints a step-up proof bound to one transfer payload (> $2,500, SR-3.4). */
export function mintStepUpToken(
  harness: RtmHarness,
  session: Session,
  payload: { fromAccountId: string; toAccountId: string; amount: string },
): Promise<string> {
  return mintStepUpProof(harness, session, { action: 'TRANSFER', ...payload })
}

/** Expires a Redis key (1 ms) and polls, without sleeping, until Redis reports it gone. */
export async function expireRedisKey(redis: Redis, key: string): Promise<void> {
  await redis.pexpire(key, 1)
  for (let poll = 0; poll < 1000; poll += 1) {
    // oxlint-disable-next-line no-await-in-loop -- polling a condition, not a fixed delay
    if ((await redis.exists(key)) === 0) {
      return
    }
  }
  throw new Error(`Redis key ${key} did not expire.`)
}

/** A TOTP code for this user that is valid now and not yet spent (one use per 30 s step, #145). */
export function freshTotp(user: TestUser): Promise<string> {
  if (user.totpSecret === null) {
    throw new Error('This user has no TOTP secret.')
  }
  return nextTotpCode(user.userId, user.totpSecret)
}

/** Ends the session's idle window for real: its Redis key (one per login, SR-1.1) expires. */
export async function expireSession(harness: RtmHarness, session: Session): Promise<void> {
  const jtis = await harness.redis.smembers(`auth:user_sessions:${session.user.userId}`)
  for (const jti of jtis) {
    // oxlint-disable-next-line no-await-in-loop -- one login means one key; order is irrelevant
    await expireRedisKey(harness.redis, `auth:session:${jti}`)
  }
}
