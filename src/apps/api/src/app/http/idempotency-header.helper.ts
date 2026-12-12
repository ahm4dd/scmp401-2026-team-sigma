import { createHash } from 'node:crypto'

import canonicalizeModule from 'canonicalize'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type { Request } from 'express'
import type { ClsService } from 'nestjs-cls'

export const IDEMPOTENCY_CLS_KEY = 'sigma.idempotency.context'

export interface HttpIdempotencyContext {
  readonly userId: string
  readonly idempotencyKey: string
  readonly method: string
  readonly path: string
  readonly requestHash: string
}

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const IDEMPOTENCY_HEADER = 'x-idempotency-key'

const canonicalize = canonicalizeModule as unknown as (input: unknown) => string | undefined

export function extractIdempotencyContext(
  request: Request,
  userId: string,
  body: unknown,
  cls?: Pick<ClsService, 'get'>,
): HttpIdempotencyContext {
  if (cls !== undefined && typeof cls.get === 'function') {
    const cached = cls.get<HttpIdempotencyContext | undefined>(IDEMPOTENCY_CLS_KEY)
    if (cached !== undefined && cached.userId === userId) {
      return cached
    }
  }

  const rawKey = request.headers[IDEMPOTENCY_HEADER]
  if (typeof rawKey !== 'string' || !UUID_V4_PATTERN.test(rawKey)) {
    throw new ProblemException(ErrorCode.ERR_IDEMPOTENCY_KEY_INVALID)
  }

  const canonicalBody = canonicalize(body ?? {}) ?? '{}'
  const routePath = request.path || '/'
  const hashInput = `${request.method.toUpperCase()}\n${routePath}\n${canonicalBody}`
  const requestHash = createHash('sha256').update(hashInput, 'utf8').digest('hex')

  return {
    userId,
    idempotencyKey: rawKey,
    method: request.method.toUpperCase(),
    path: routePath,
    requestHash,
  }
}
