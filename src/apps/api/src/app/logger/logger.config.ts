import { IncomingMessage, ServerResponse } from 'node:http'

import { ClsServiceManager } from 'nestjs-cls'

import { getRejectedClientRequestId } from '@/app/request-context/request-context.middleware.js'

import type { Params } from 'nestjs-pino'
import type { DestinationStream, LogFn, Logger as PinoBaseLogger } from 'pino'
import type { Options } from 'pino-http'

export const REDACTED_VALUE = '[REDACTED]'
export const REDACTED_BUFFER_VALUE = '[REDACTED_BUFFER]'
export const REDACTED_EMAIL_VALUE = '[REDACTED_EMAIL]'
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
  'totpProvisioningUri',
  'staffVerificationReference',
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
  'provisioninguri',
  'verificationreference',
] as const

const SENSITIVE_ROUTE_PREFIXES = ['/api/v1/auth', '/api/v1/payments']

const CREDENTIAL_URI_PATTERN = /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@?#]+)@/giu
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/gu
const BEARER_PATTERN = /(\bBearer\s+)[A-Za-z0-9._~+/-]+=*/giu
const BASIC_AUTH_PATTERN = /(\bBasic\s+)[A-Za-z0-9+/]{8,}={0,2}/giu
const COOKIE_HEADER_PATTERN = /(\b(?:cookie|set-cookie)\s*[:=]\s*)([^\r\n]+)/giu
const NAMED_COOKIE_PATTERN =
  /\b(sigma_session|sigma_csrf|connect\.sid|session_id|refresh_token)=([^;\s,'"\r\n]+)/giu
const PG_KEY_DETAIL_PATTERN =
  /(\bKey\s*\([^)]*(?:email|phone|kyc|password|secret|token|otp|totp|csrf|cookie|pepper|backup)[^)]*\)\s*=\s*\()([^)]*)(\))/giu
const SENSITIVE_TEXT_KEY =
  '(?:[A-Za-z0-9_.-]*(?:password|secret|pepper|token|cookie|api[_-]?key|private[_-]?key|encryption[_-]?key|backup[_-]?code|csrf|kyc[_-]?id|phone[_-]?number)|otp(?:[_-]?code)?|totp(?:[_-]?code)?|cvv|cvc|ssn|authorization|proxy[_-]?authorization|card[_-]?number|national[_-]?id|passport[_-]?number|phone)'
const QUOTED_SENSITIVE_KV_PATTERN = new RegExp(
  `((?:["']?)${SENSITIVE_TEXT_KEY}(?:["']?)\\s*[:=]\\s*)(?:"[^"\\r\\n]*"|'[^'\\r\\n]*'|\`[^\`\\r\\n]*\`)`,
  'giu',
)
const UNQUOTED_SENSITIVE_KV_PATTERN = new RegExp(
  `(\\b${SENSITIVE_TEXT_KEY}\\s*[:=]\\s*)([^\\s,;)}\\]\\r\\n]+)`,
  'giu',
)
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu
const LONG_HEX_SECRET_PATTERN = /\b[0-9a-f]{32,}\b/giu
const PADDED_BASE64_SECRET_PATTERN =
  /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{32,}={1,2}(?![A-Za-z0-9+/=])/gu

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

/**
 * Scrubs credential URIs, bearer/JWT tokens, cookies, emails, sensitive key-value pairs,
 * and long hex/base64 secrets from unstructured error messages and stack traces (M6).
 */
export function scrubSensitiveString(input: string): string {
  return input
    .replaceAll(CREDENTIAL_URI_PATTERN, `$1${REDACTED_VALUE}@`)
    .replaceAll(JWT_PATTERN, REDACTED_VALUE)
    .replaceAll(BEARER_PATTERN, `$1${REDACTED_VALUE}`)
    .replaceAll(BASIC_AUTH_PATTERN, `$1${REDACTED_VALUE}`)
    .replaceAll(COOKIE_HEADER_PATTERN, `$1${REDACTED_VALUE}`)
    .replaceAll(NAMED_COOKIE_PATTERN, `$1=${REDACTED_VALUE}`)
    .replaceAll(PG_KEY_DETAIL_PATTERN, `$1${REDACTED_VALUE}$3`)
    .replaceAll(QUOTED_SENSITIVE_KV_PATTERN, `$1"${REDACTED_VALUE}"`)
    .replaceAll(UNQUOTED_SENSITIVE_KV_PATTERN, `$1${REDACTED_VALUE}`)
    .replaceAll(EMAIL_PATTERN, REDACTED_EMAIL_VALUE)
    .replaceAll(LONG_HEX_SECRET_PATTERN, REDACTED_VALUE)
    .replaceAll(PADDED_BASE64_SECRET_PATTERN, REDACTED_VALUE)
}

function redactValue(
  value: unknown,
  ancestors: Set<object>,
  depth: number,
  scrubStrings = false,
): unknown {
  if (typeof value === 'string') {
    return scrubStrings ? scrubSensitiveString(value) : value
  }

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

  if (value instanceof ArrayBuffer || Buffer.isBuffer(value) || ArrayBuffer.isView(value)) {
    return REDACTED_BUFFER_VALUE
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
      return value.map((item) => redactValue(item, ancestors, depth + 1, scrubStrings))
    }

    if (value instanceof Set) {
      return Array.from(value, (item) => redactValue(item, ancestors, depth + 1, scrubStrings))
    }

    if (value instanceof Map) {
      const sanitized: Record<string, unknown> = {}
      for (const [entryKey, entryValue] of value.entries()) {
        const keyString = String(entryKey)
        sanitized[keyString] = isSensitiveLogKey(keyString)
          ? REDACTED_VALUE
          : redactValue(entryValue, ancestors, depth + 1, scrubStrings)
      }
      return sanitized
    }

    if (value instanceof Error) {
      const sanitizedError: Record<string, unknown> = {
        type: value.name,
        message: scrubSensitiveString(value.message),
        stack: value.stack === undefined ? undefined : scrubSensitiveString(value.stack),
      }
      for (const [propKey, propValue] of Object.entries(value)) {
        sanitizedError[propKey] = isSensitiveLogKey(propKey)
          ? REDACTED_VALUE
          : redactValue(propValue, ancestors, depth + 1, true)
      }
      if ('cause' in value && value.cause !== undefined) {
        sanitizedError['cause'] = redactValue(value.cause, ancestors, depth + 1, true)
      }
      return sanitizedError
    }

    const sanitized: Record<string, unknown> = {}
    for (const [propKey, propValue] of Object.entries(value)) {
      sanitized[propKey] = isSensitiveLogKey(propKey)
        ? REDACTED_VALUE
        : redactValue(propValue, ancestors, depth + 1, scrubStrings)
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
  const sanitized = redactValue(obj, new Set<object>(), 0, false)
  return typeof sanitized === 'object' && sanitized !== null && !Array.isArray(sanitized)
    ? (sanitized as Record<string, unknown>)
    : {}
}

/**
 * Sanitizes any thrown exception (Error, http-errors object, Buffer, or string) into a
 * log-safe representation before passing to Pino or NestJS Logger (M6).
 */
export function sanitizeErrorForLog(err: unknown): unknown {
  if (err === undefined || err === null) {
    return undefined
  }
  return redactValue(err, new Set<object>(), 0, true)
}

function sanitizeLogArguments(args: unknown[], level: number): unknown[] {
  const isErrorOrHigher = level >= 50
  return args.map((arg, index) => {
    if (arg instanceof ArrayBuffer || Buffer.isBuffer(arg) || ArrayBuffer.isView(arg)) {
      return REDACTED_BUFFER_VALUE
    }
    if (arg instanceof Error) {
      return sanitizeErrorForLog(arg)
    }
    if (typeof arg === 'string') {
      return isErrorOrHigher && index > 0 ? scrubSensitiveString(arg) : arg
    }
    if (typeof arg === 'object' && arg !== null) {
      return redactValue(arg, new Set<object>(), 0, isErrorOrHigher)
    }
    return arg
  })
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
    hooks: {
      // Sanitize Buffers, Errors, and nested sensitive structures before @pinojs/redact traverses them.
      logMethod(this: PinoBaseLogger, args: Parameters<LogFn>, method: LogFn, logLevel: number) {
        const sanitized = sanitizeLogArguments(args as unknown[], logLevel)
        method.apply(this, sanitized as Parameters<LogFn>)
      },
    },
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
      err: (err: unknown) => sanitizeErrorForLog(err),
    },
  }

  return {
    pinoHttp: destination === undefined ? options : [options, destination],
  }
}
