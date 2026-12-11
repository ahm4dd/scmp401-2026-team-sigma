import { IncomingMessage, ServerResponse } from 'node:http'

import { ClsServiceManager } from 'nestjs-cls'

import { getRejectedClientRequestId } from '@/app/request-context/request-context.middleware.js'

import type { Params } from 'nestjs-pino'
import type { DestinationStream } from 'pino'
import type { Options } from 'pino-http'

export const REDACTED_VALUE = '[REDACTED]'
const CIRCULAR_VALUE = '[Circular]'
const MAX_DEPTH_VALUE = '[MaxDepth]'
const MAX_REDACT_DEPTH = 64

const REDACTED_KEYS = [
  'password',
  'passwordHash',
  'newPassword',
  'oldPassword',
  'confirmPassword',
  'mfaSecret',
  'totpSecret',
  'otp',
  'totp',
  'resetToken',
  'backupCode',
  'backupCodes',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'jwtSecret',
  'cookieSecret',
  'mfaEncryptionKey',
  'backupCodePepper',
  'pepper',
  'apiKey',
  'privateKey',
  'cardNumber',
  'cvv',
  'authorization',
  'cookie',
  'set-cookie',
  'csrf',
  'x-csrf-token',
  'x-api-key',
  'x-step-up-token',
  'phoneNumber',
  'kycId',
  'kycIdEncrypted',
] as const

const NORMALIZED_EXACT_SENSITIVE_KEYS = new Set([
  'otp',
  'totp',
  'totpcode',
  'otpcode',
  'cvv',
  'cvc',
  'pin',
  'pan',
  'ssn',
  'authorization',
  'proxyauthorization',
  'cardnumber',
  'phone',
  'nationalid',
  'passportnumber',
])

const NORMALIZED_SENSITIVE_SUBSTRINGS = [
  'password',
  'secret',
  'pepper',
  'token',
  'cookie',
  'apikey',
  'privatekey',
  'encryptionkey',
  'backupcode',
  'csrf',
  'kycid',
  'phonenumber',
] as const

const SENSITIVE_ROUTE_PREFIXES = ['/api/v1/auth', '/api/v1/payments']

function normalizeKey(key: string): string {
  return key.toLowerCase().replaceAll(/[-_\s]/gu, '')
}

export function isSensitiveLogKey(key: string): boolean {
  const normalized = normalizeKey(key)
  if (NORMALIZED_EXACT_SENSITIVE_KEYS.has(normalized)) {
    return true
  }
  return NORMALIZED_SENSITIVE_SUBSTRINGS.some((fragment) => normalized.includes(fragment))
}

function redactValue(value: unknown, ancestors: Set<object>, depth: number): unknown {
  if (value === null || typeof value !== 'object') {
    return value
  }

  // Let pino-http's strict allowlist req/res serializers handle HTTP streams directly.
  if (value instanceof IncomingMessage || value instanceof ServerResponse) {
    return value
  }

  if (value instanceof Date || value instanceof RegExp) {
    return value
  }

  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
    return value
  }

  if (ancestors.has(value)) {
    return CIRCULAR_VALUE
  }

  if (depth >= MAX_REDACT_DEPTH) {
    return MAX_DEPTH_VALUE
  }

  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactValue(item, ancestors, depth + 1))
    }

    if (value instanceof Set) {
      return Array.from(value, (item) => redactValue(item, ancestors, depth + 1))
    }

    if (value instanceof Map) {
      const sanitized: Record<string, unknown> = {}
      for (const [entryKey, entryValue] of value.entries()) {
        const keyString = String(entryKey)
        sanitized[keyString] = isSensitiveLogKey(keyString)
          ? REDACTED_VALUE
          : redactValue(entryValue, ancestors, depth + 1)
      }
      return sanitized
    }

    if (value instanceof Error) {
      const sanitizedError: Record<string, unknown> = {
        type: value.name,
        message: value.message,
        stack: value.stack,
      }
      for (const [propKey, propValue] of Object.entries(value)) {
        sanitizedError[propKey] = isSensitiveLogKey(propKey)
          ? REDACTED_VALUE
          : redactValue(propValue, ancestors, depth + 1)
      }
      if ('cause' in value && value.cause !== undefined) {
        sanitizedError['cause'] = redactValue(value.cause, ancestors, depth + 1)
      }
      return sanitizedError
    }

    const sanitized: Record<string, unknown> = {}
    for (const [propKey, propValue] of Object.entries(value)) {
      sanitized[propKey] = isSensitiveLogKey(propKey)
        ? REDACTED_VALUE
        : redactValue(propValue, ancestors, depth + 1)
    }
    return sanitized
  } finally {
    ancestors.delete(value)
  }
}

/**
 * Recursively redacts sensitive keys at arbitrary nesting depth (Rule 02, F22)
 * without mutating the caller's object and without throwing on circular references.
 */
export function redactLogObject<T extends Record<string, unknown>>(
  obj: T,
): Record<string, unknown> {
  const sanitized = redactValue(obj, new Set<object>(), 0)
  return typeof sanitized === 'object' && sanitized !== null && !Array.isArray(sanitized)
    ? (sanitized as Record<string, unknown>)
    : {}
}

function buildRedactPaths(): string[] {
  const paths: string[] = [
    'req.headers.authorization',
    'req.headers.cookie',
    'req.headers["set-cookie"]',
    'req.headers["x-csrf-token"]',
    'req.headers["x-api-key"]',
    'req.headers["x-step-up-token"]',
    'res.headers["set-cookie"]',
  ]

  for (const key of REDACTED_KEYS) {
    const quoted = key.includes('-') ? `["${key}"]` : `.${key}`
    paths.push(
      key.includes('-') ? `["${key}"]` : key,
      `*${quoted}`,
      `*.*${quoted}`,
      `*.*.*${quoted}`,
      `req.body${quoted}`,
      `res.body${quoted}`,
    )
  }

  return paths
}

/**
 * The request id comes only from CLS, set by RequestContextMiddleware, which
 * `configureApp()` mounts before every other middleware (Rule 02, issue #75).
 * pino-http never generates one: if the context is missing, the wiring is
 * broken and the request fails loudly instead of logging an uncorrelated id.
 */
function readRequestIdFromCls(): string {
  const requestId: unknown = ClsServiceManager.getClsService().getId()
  if (typeof requestId !== 'string' || requestId.length === 0) {
    throw new Error('Request context is not initialised: RequestContextMiddleware must run first.')
  }
  return requestId
}

/** Adds the correlation id (and a replaced client value) to the access-log line. */
function withRequestId(req: IncomingMessage, value: object): object {
  const rejectedClientRequestId = getRejectedClientRequestId(req)
  return {
    ...value,
    requestId: req.id,
    ...(rejectedClientRequestId === undefined ? {} : { rejectedClientRequestId }),
  }
}

/**
 * `destination` lets tests capture log lines deterministically; production
 * writes to stdout.
 */
export function createLoggerParams(
  level: string,
  nodeEnv: string,
  destination?: DestinationStream,
): Params {
  const options: Options = {
    level: nodeEnv === 'test' ? 'silent' : level,
    genReqId: readRequestIdFromCls,
    // Every line logged inside a request carries the CLS id as `requestId`.
    mixin: () => {
      const requestId: unknown = ClsServiceManager.getClsService().getId()
      return typeof requestId === 'string' && requestId.length > 0 ? { requestId } : {}
    },
    customSuccessObject: (req, _res, value: object) => withRequestId(req, value),
    customErrorObject: (req, _res, _error, value: object) => withRequestId(req, value),
    formatters: {
      log: (object) => redactLogObject(object),
      bindings: (bindings) => redactLogObject(bindings),
    },
    redact: {
      paths: buildRedactPaths(),
      censor: REDACTED_VALUE,
    },
    serializers: {
      req: (req: IncomingMessage & { id?: unknown; remoteAddress?: string }) => {
        const url = req.url ?? '/'
        const isSensitive = SENSITIVE_ROUTE_PREFIXES.some((prefix) => url.startsWith(prefix))
        return {
          id: req.id,
          method: req.method,
          url: url.split('?')[0],
          ...(isSensitive ? { bodyRedacted: true } : {}),
        }
      },
      res: (res: { statusCode?: number }) => ({
        statusCode: res.statusCode,
      }),
      err: (err: unknown) => {
        if (err instanceof Error) {
          return redactValue(err, new Set<object>(), 0)
        }
        return typeof err === 'object' && err !== null
          ? redactLogObject(err as Record<string, unknown>)
          : err
      },
    },
  }

  return {
    pinoHttp: destination === undefined ? options : [options, destination],
  }
}
