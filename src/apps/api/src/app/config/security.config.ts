import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface.js'
import type { HelmetOptions } from 'helmet'

export const SCALAR_CDN_ORIGIN = 'https://cdn.jsdelivr.net'

export function createCorsOptions(rawOrigins: string): CorsOptions {
  const allowedOrigins = rawOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0)

  if (allowedOrigins.some((origin) => origin.includes('*'))) {
    throw new Error('Wildcard CORS origins are forbidden when credentials are enabled.')
  }

  return {
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'X-CSRF-Token',
      'X-Idempotency-Key',
      'X-Request-Id',
      'X-Step-Up-Token',
      'If-Match',
      'If-None-Match',
    ],
    exposedHeaders: [
      'ETag',
      'Idempotent-Replayed',
      'Retry-After',
      'X-Content-SHA256',
      'X-RateLimit-Limit',
      'X-RateLimit-Remaining',
      'X-RateLimit-Reset',
      'X-Request-Id',
    ],
  }
}

export function createHelmetOptions(nodeEnv: string): HelmetOptions {
  const isProd = nodeEnv === 'production'

  return {
    contentSecurityPolicy: isProd
      ? {
          directives: {
            defaultSrc: ["'self'"],
            objectSrc: ["'none'"],
            frameAncestors: ["'none'"],
          },
        }
      : {
          directives: {
            defaultSrc: ["'self'"],
            objectSrc: ["'none'"],
            frameAncestors: ["'none'"],
            scriptSrc: ["'self'", "'unsafe-inline'", SCALAR_CDN_ORIGIN],
            styleSrc: ["'self'", "'unsafe-inline'", SCALAR_CDN_ORIGIN],
            fontSrc: ["'self'", 'data:', SCALAR_CDN_ORIGIN],
            imgSrc: ["'self'", 'data:'],
            connectSrc: ["'self'", SCALAR_CDN_ORIGIN],
          },
        },
    crossOriginEmbedderPolicy: false,
  }
}
