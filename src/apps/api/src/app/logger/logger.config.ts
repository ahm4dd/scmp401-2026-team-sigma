import type { Params } from 'nestjs-pino'
import type { IncomingMessage } from 'node:http'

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

export function createLoggerParams(level: string, nodeEnv: string): Params {
  return {
    pinoHttp: {
      level: nodeEnv === 'test' ? 'silent' : level,
      genReqId: (req: IncomingMessage) => {
        const existing = req.headers['x-request-id']
        return typeof existing === 'string' && existing.trim().length > 0
          ? existing.trim()
          : `req_${globalThis.crypto.randomUUID()}`
      },
      customProps: (req: IncomingMessage) => ({
        requestId: req.id,
      }),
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
    },
  }
}
