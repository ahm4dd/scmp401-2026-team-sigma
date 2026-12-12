import { CLS_ID, ClsServiceManager } from 'nestjs-cls'
import { pinoHttp as createPinoHttp } from 'pino-http'
import { describe, expect, it } from 'vitest'

import {
  REDACTED_VALUE,
  createLoggerParams,
  isSensitiveLogKey,
  redactLogObject,
} from './logger.config.js'

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { DestinationStream } from 'pino'
import type { Options } from 'pino-http'

function pinoOptions(destination?: DestinationStream): Options {
  const { pinoHttp } = createLoggerParams('info', 'development', destination)
  const options: unknown = Array.isArray(pinoHttp) ? pinoHttp[0] : pinoHttp
  return options as Options
}

function inClsContext<T>(requestId: string, fn: () => T): T {
  const cls = ClsServiceManager.getClsService()
  return cls.run(() => {
    cls.set(CLS_ID, requestId)
    return fn()
  })
}

function nestPayload(depth: number, leaf: Record<string, unknown>): Record<string, unknown> {
  let current: Record<string, unknown> = leaf
  for (let level = depth; level >= 1; level -= 1) {
    current = { [`level${level}`]: current }
  }
  return current
}

const req = {} as IncomingMessage
const res = {} as ServerResponse

describe('logger config request id wiring (Rule 02, issue #75)', () => {
  it('pino-http reads the request id from CLS instead of generating one', () => {
    const { genReqId } = pinoOptions()

    const id = inClsContext('req_from_cls', () => genReqId?.(req, res))

    expect(id).toBe('req_from_cls')
  })

  it('fails loudly when RequestContextMiddleware did not open a CLS context', () => {
    const { genReqId } = pinoOptions()

    expect(() => genReqId?.(req, res)).toThrow(/RequestContextMiddleware must run first/u)
  })

  it('adds requestId from CLS to every line logged inside a request, and nothing outside one', () => {
    const { mixin } = pinoOptions()
    const logger = {} as never

    expect(inClsContext('req_mixin', () => mixin?.({}, 30, logger))).toStrictEqual({
      requestId: 'req_mixin',
    })
    expect(inClsContext('', () => mixin?.({}, 30, logger))).toStrictEqual({})
    expect(mixin?.({}, 30, logger)).toStrictEqual({})
  })

  it('writes to the given destination stream when one is passed', () => {
    const destination: DestinationStream = { write: () => undefined }

    const { pinoHttp } = createLoggerParams('info', 'development', destination)

    expect(Array.isArray(pinoHttp)).toBe(true)
    expect(createLoggerParams('info', 'development').pinoHttp).not.toBeInstanceOf(Array)
  })

  it('stays silent under NODE_ENV=test', () => {
    const { pinoHttp } = createLoggerParams('info', 'test')

    expect((pinoHttp as Options).level).toBe('silent')
  })
})

describe('logger recursive deep redaction (Rule 02, F22)', () => {
  it.each([
    'password',
    'PASSWORD',
    'passwordHash',
    'password_hash',
    'mfaSecret',
    'mfa_secret',
    'totpSecret',
    'otp',
    'totp',
    'token',
    'resetToken',
    'backupCode',
    'backupCodes',
    'backup_codes',
    'authorization',
    'Authorization',
    'cookie',
    'set-cookie',
    'Set-Cookie',
    'csrf',
    'x-csrf-token',
    'X-CSRF-Token',
    'phoneNumber',
    'phone_number',
    'kycId',
    'kyc_id_encrypted',
    'kycIdEncrypted',
    'secret',
    'pepper',
    'BACKUP_CODE_PEPPER',
    'apiKey',
    'x-api-key',
    'cardNumber',
    'cvv',
    'privateKey',
    'totpProvisioningUri',
    'provisioning_uri',
    'staffVerificationReference',
  ])('classifies sensitive key %s (case/separator insensitive)', (key) => {
    expect(isSensitiveLogKey(key)).toBe(true)
  })

  it.each([
    'requestId',
    'accountId',
    'userId',
    'errorCode',
    'status',
    'statusCode',
    'amount',
    'idempotencyKey',
    'option',
    'opinion',
  ])('does not falsely redact benign key %s', (key) => {
    expect(isSensitiveLogKey(key)).toBe(false)
  })

  it.each([1, 3, 5, 10, 15])(
    'redacts sensitive fields at nesting depth %i through the real pino pipeline',
    (depth) => {
      const captured: Record<string, unknown>[] = []
      const destination: DestinationStream = {
        write: (chunk: string) => {
          captured.push(JSON.parse(chunk) as Record<string, unknown>)
        },
      }

      const middleware = createPinoHttp(pinoOptions(), destination)
      const payload = nestPayload(depth, {
        'password': 'plain-password-leak',
        'passwordHash': '$2b$12$hash-leak',
        'mfaSecret': 'JBSWY3DPEHPK3PXP',
        'totpSecret': 'TOTP-SECRET-LEAK',
        'otp': '123456',
        'resetToken': 'reset-token-leak',
        'backupCodes': ['CODE-11111', 'CODE-22222'],
        'authorization': 'Bearer jwt-leak',
        'set-cookie': 'sigma_session=cookie-leak',
        'X-CSRF-Token': 'csrf-leak',
        'phone_number': '+1-555-0100',
        'kycIdEncrypted': 'enc-kyc-leak',
        'pepper': 'pepper-leak',
        'apiKey': 'api-key-leak',
        'safeField': 'visible-value',
      })

      middleware.logger.info(payload, 'deep redaction check')

      expect(captured).toHaveLength(1)
      const serialized = JSON.stringify(captured[0])
      expect(serialized).toContain('visible-value')
      expect(serialized).toContain(REDACTED_VALUE)
      for (const secret of [
        'plain-password-leak',
        '$2b$12$hash-leak',
        'JBSWY3DPEHPK3PXP',
        'TOTP-SECRET-LEAK',
        '123456',
        'reset-token-leak',
        'CODE-11111',
        'jwt-leak',
        'cookie-leak',
        'csrf-leak',
        '+1-555-0100',
        'enc-kyc-leak',
        'pepper-leak',
        'api-key-leak',
      ]) {
        expect(serialized).not.toContain(secret)
      }
    },
  )

  it('redacts sensitive fields inside deeply nested arrays without mutating input', () => {
    const original = {
      batches: [
        {
          items: [
            {
              users: [
                {
                  id: 'usr-1',
                  password: 'array-password-secret',
                  backupCode: 'BC-99999999',
                  headers: [{ 'X-CSRF-Token': 'csrf-in-array' }],
                },
              ],
            },
          ],
        },
      ],
    }

    const sanitized = redactLogObject(original)
    const serialized = JSON.stringify(sanitized)

    expect(serialized).toContain('usr-1')
    expect(serialized).not.toContain('array-password-secret')
    expect(serialized).not.toContain('BC-99999999')
    expect(serialized).not.toContain('csrf-in-array')
    // Original object is untouched
    expect(original.batches[0]?.items[0]?.users[0]?.password).toBe('array-password-secret')
  })

  it('handles circular references and shared DAG objects without throwing', () => {
    const shared = { secret: 'shared-secret-value', label: 'ok' }
    const circular: Record<string, unknown> = {
      name: 'root',
      token: 'root-token-secret',
      first: shared,
      second: shared,
      nested: {
        kycId: 'SSN-999-99',
      },
    }
    circular['self'] = circular
    ;(circular['nested'] as Record<string, unknown>)['backToRoot'] = circular

    const captured: Record<string, unknown>[] = []
    const destination: DestinationStream = {
      write: (chunk: string) => {
        captured.push(JSON.parse(chunk) as Record<string, unknown>)
      },
    }

    const middleware = createPinoHttp(pinoOptions(), destination)
    expect(() => middleware.logger.info(circular, 'circular payload')).not.toThrow()

    expect(captured).toHaveLength(1)
    const serialized = JSON.stringify(captured[0])
    expect(serialized).toContain('[Circular]')
    expect(serialized).toContain('ok')
    expect(serialized).not.toContain('root-token-secret')
    expect(serialized).not.toContain('shared-secret-value')
    expect(serialized).not.toContain('SSN-999-99')
  })

  it('redacts sensitive fields attached to Error instances and child logger bindings', () => {
    const captured: Record<string, unknown>[] = []
    const destination: DestinationStream = {
      write: (chunk: string) => {
        captured.push(JSON.parse(chunk) as Record<string, unknown>)
      },
    }

    const middleware = createPinoHttp(pinoOptions(), destination)
    const child = middleware.logger.child({
      service: 'auth',
      jwtSecret: 'binding-secret-leak',
    })

    const err = Object.assign(new Error('auth failed'), {
      password: 'error-password-leak',
      cause: { otp: '654321', reason: 'mismatch' },
    })

    child.error({ err }, 'failed with error metadata')

    expect(captured).toHaveLength(1)
    const serialized = JSON.stringify(captured[0])
    expect(serialized).toContain('mismatch')
    expect(serialized).not.toContain('binding-secret-leak')
    expect(serialized).not.toContain('error-password-leak')
    expect(serialized).not.toContain('654321')
  })

  it('scrubs credential URIs, bearer/JWT tokens, cookies, emails, secrets, and Buffers from Error messages, stacks, and payloads (M6)', () => {
    const captured: Record<string, unknown>[] = []
    const destination: DestinationStream = {
      write: (chunk: string) => {
        captured.push(JSON.parse(chunk) as Record<string, unknown>)
      },
    }

    const middleware = createPinoHttp(pinoOptions(), destination)
    const jwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c3ItMSJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'
    const hexSecret = 'a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556677889900aabbccddeeff'
    const base64Secret = 'dGVzdC1tZmEtZW5jcnlwdGlvbi1rZXktMzItYnl0ZXM='
    const err = Object.assign(
      new Error(
        `DB failed postgres://sigma_app_login:super-secret-db-pw@pg.internal:5432/sigma_bank Authorization: Bearer bearer-secret-123 jwt=${jwt} sigma_session=sess-cookie-xyz email=alice@bank.local otp=987654 key=${hexSecret} mfa=${base64Secret}`,
      ),
      {
        rawKeyBuffer: Buffer.from('secret-aes-key-bytes'),
        rawView: new Uint8Array([1, 2, 3, 4]),
        cause: new Error('redis://:redis-pass-999@redis.internal:6379 password="raw-cause-pw"'),
      },
    )

    middleware.logger.error(
      {
        err,
        attachedBuffer: Buffer.from('attached-secret-buffer'),
        requestId: 'req_550e8400-e29b-41d4-a716-446655440000',
      },
      'unhandled failure',
    )

    expect(captured).toHaveLength(1)
    const serialized = JSON.stringify(captured[0])

    expect(serialized).toContain('req_550e8400-e29b-41d4-a716-446655440000')
    expect(serialized).toContain('postgres://[REDACTED]@pg.internal:5432/sigma_bank')
    expect(serialized).toContain('redis://[REDACTED]@redis.internal:6379')
    expect(serialized).toContain('[REDACTED_BUFFER]')

    for (const sensitive of [
      'super-secret-db-pw',
      'bearer-secret-123',
      jwt,
      'sess-cookie-xyz',
      'alice@bank.local',
      '987654',
      hexSecret,
      base64Secret,
      'redis-pass-999',
      'raw-cause-pw',
      'secret-aes-key-bytes',
      'attached-secret-buffer',
    ]) {
      expect(serialized).not.toContain(sensitive)
    }
  })
})
