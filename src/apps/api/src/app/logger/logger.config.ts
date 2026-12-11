import { ClsServiceManager } from 'nestjs-cls'

import { getRejectedClientRequestId } from '@/app/request-context/request-context.middleware.js'

import type { Params } from 'nestjs-pino'
import type { IncomingMessage } from 'node:http'
import type { DestinationStream } from 'pino'
import type { Options } from 'pino-http'

const REDACTED_KEYS = [
  'password',
  'passwordHash',
  'newPassword',
  'oldPassword',
  'confirmPassword',
  'mfaSecret',
  'otp',
  'totp',
  'resetToken',
  'backupCodes',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'apiKey',
  'privateKey',
  'cardNumber',
  'cvv',
  'authorization',
  'cookie',
  'set-cookie',
  'x-csrf-token',
  'x-api-key',
  'x-step-up-token',
] as const

const SENSITIVE_ROUTE_PREFIXES = ['/api/v1/auth', '/api/v1/payments']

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
    redact: {
      paths: buildRedactPaths(),
      censor: '[REDACTED]',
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
    },
  }

  return {
    pinoHttp: destination === undefined ? options : [options, destination],
  }
}
