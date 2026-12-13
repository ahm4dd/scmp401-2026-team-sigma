import { describe, expect, it } from 'vitest'

import { createCorsOptions, createHelmetOptions } from './security.config.js'

describe('security config CORS and Helmet CSP hardening (M8)', () => {
  it('includes frameAncestors none and objectSrc none in both production and non-production CSP', () => {
    for (const nodeEnv of ['production', 'development', 'test']) {
      const helmet = createHelmetOptions(nodeEnv)

      expect(helmet.contentSecurityPolicy).toEqual({
        directives: expect.objectContaining({
          defaultSrc: ["'self'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        }),
      })
    }
  })

  it('parses trimmed CORS origins with credentials enabled and rejects wildcard origins', () => {
    const options = createCorsOptions(' https://bank.sigma.local , https://admin.bank.sigma.local ')

    expect(options.origin).toEqual(['https://bank.sigma.local', 'https://admin.bank.sigma.local'])
    expect(options.credentials).toBe(true)
    expect(options.exposedHeaders).toEqual(
      expect.arrayContaining([
        'ETag',
        'Idempotent-Replayed',
        'Retry-After',
        'X-RateLimit-Limit',
        'X-RateLimit-Remaining',
        'X-RateLimit-Reset',
        'X-Request-Id',
      ]),
    )
    expect(() => createCorsOptions('*')).toThrowError(/Wildcard CORS origins/u)
  })
})
