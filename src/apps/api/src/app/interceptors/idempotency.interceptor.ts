import { Inject, Injectable } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { ClsService } from 'nestjs-cls'
import { catchError, from, mergeMap, of, throwError } from 'rxjs'

import { ProblemException } from '@/app/errors/problem-exception.js'
import {
  extractIdempotencyContext,
  IDEMPOTENCY_CLS_KEY,
} from '@/app/http/idempotency-header.helper.js'
import { extractAuthenticatedActor } from '@/app/http/request-actor.helper.js'
import { RedisIdempotencyCacheAdapter } from '@/app/idempotency/redis-idempotency-cache.adapter.js'
import { CLOCK_PORT_TOKEN } from '@/shared-kernel/application/ports/clock.port.js'
import { IDEMPOTENCY_LOOKUP_PORT_TOKEN } from '@/shared-kernel/application/ports/idempotency-lookup.port.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { IDEMPOTENT_KEY } from '@/shared-kernel/infrastructure/decorators/idempotent.decorator.js'

import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type {
  IdempotencyLookupPort,
  IdempotencyScope,
  IdempotencyStoredResponse,
} from '@/shared-kernel/application/ports/idempotency-lookup.port.js'
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common'
import type { Request, Response } from 'express'
import type { Observable } from 'rxjs'

const HTTP_CODE_METADATA = '__httpCode__'
const IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60 * 1000

interface LookupHit {
  readonly record: IdempotencyStoredResponse
  readonly fromCache: boolean
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Global HTTP-layer `@Idempotent()` interceptor implementing ADR 0004 & Rule 02 Pipeline Step 6:
 * - Validates `X-Idempotency-Key` (UUID v4) and hashes via RFC 8785 (`canonicalize`)
 * - Checks Redis 24h committed-response cache first, falling back to PostgreSQL `IdempotencyLookupPort`
 * - Enforces `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` and `Idempotent-Replayed: true`
 * - Passes pre-computed CLS context to controllers so Zod transforms cannot alter the hash
 * - Caches committed responses post-handler and recovers concurrent `ERR_TX_ROLLBACK` (`23505`) races
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly cls: ClsService,
    @Inject(IDEMPOTENCY_LOOKUP_PORT_TOKEN)
    private readonly idempotencyLookup: IdempotencyLookupPort,
    private readonly redisCache: RedisIdempotencyCacheAdapter,
    @Inject(CLOCK_PORT_TOKEN)
    private readonly clock: ClockPort,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const isIdempotent = this.reflector.getAllAndOverride<boolean>(IDEMPOTENT_KEY, [
      context.getHandler(),
      context.getClass(),
    ])
    if (!isIdempotent) {
      return next.handle()
    }

    const http = context.switchToHttp()
    const req = http.getRequest<Request>()
    const res = http.getResponse<Response>()
    const actor = extractAuthenticatedActor(req)
    const idempotency = extractIdempotencyContext(req, actor.userId, req.body)

    const scope: IdempotencyScope = {
      userId: idempotency.userId,
      method: idempotency.method,
      path: idempotency.path,
      idempotencyKey: idempotency.idempotencyKey,
    }

    const lookupNow = this.clock.now()
    const hit = await this.#findCommittedRecord(scope, lookupNow)
    if (hit !== null) {
      if (hit.record.requestHash !== idempotency.requestHash) {
        throw new ProblemException(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
      }
      if (!hit.fromCache) {
        await this.redisCache.set(scope, hit.record, lookupNow)
      }
      this.#applyReplayResponseHeaders(res, hit.record.responseStatus)
      return of(hit.record.responseBody)
    }

    this.cls.set(IDEMPOTENCY_CLS_KEY, idempotency)

    const routeHttpCode = this.reflector.getAllAndOverride<number | undefined>(HTTP_CODE_METADATA, [
      context.getHandler(),
      context.getClass(),
    ])

    return next.handle().pipe(
      mergeMap(async (body: unknown) => {
        const alreadyReplayed =
          typeof res.getHeader === 'function' && res.getHeader('Idempotent-Replayed') === 'true'
        const effectiveStatus =
          res.statusCode !== 200
            ? res.statusCode
            : (routeHttpCode ?? (idempotency.method === 'POST' ? 201 : 200))

        if (
          !alreadyReplayed &&
          effectiveStatus >= 200 &&
          effectiveStatus < 300 &&
          isPlainRecord(body)
        ) {
          const commitTime = this.clock.now()
          await this.redisCache.set(
            scope,
            {
              requestHash: idempotency.requestHash,
              responseStatus: effectiveStatus,
              responseBody: body,
              expiresAt: new Date(commitTime.getTime() + IDEMPOTENCY_WINDOW_MS),
            },
            commitTime,
          )
        }
        return body
      }),
      catchError((error: unknown) => {
        if (error instanceof DomainError && error.code === ErrorCode.ERR_TX_ROLLBACK) {
          return from(this.#recoverConcurrentDuplicate(scope, idempotency.requestHash, res, error))
        }
        return throwError(() => error)
      }),
    )
  }

  async #findCommittedRecord(scope: IdempotencyScope, now: Date): Promise<LookupHit | null> {
    const cached = await this.redisCache.get(scope, now)
    if (cached.found) {
      return { record: cached, fromCache: true }
    }
    const dbRecord = await this.idempotencyLookup.findActiveRecordOutsideTx(scope, now)
    if (dbRecord.found) {
      return { record: dbRecord, fromCache: false }
    }
    return null
  }

  async #recoverConcurrentDuplicate(
    scope: IdempotencyScope,
    requestHash: string,
    res: Response,
    originalError: DomainError,
  ): Promise<Record<string, unknown>> {
    const now = this.clock.now()
    const existing = await this.idempotencyLookup.findActiveRecordOutsideTx(scope, now)
    if (!existing.found) {
      throw originalError
    }
    if (existing.requestHash !== requestHash) {
      throw new ProblemException(ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
    }
    await this.redisCache.set(scope, existing, now)
    this.#applyReplayResponseHeaders(res, existing.responseStatus)
    return existing.responseBody
  }

  #applyReplayResponseHeaders(res: Response, status: number): void {
    res.setHeader('Idempotent-Replayed', 'true')
    res.setHeader('Cache-Control', 'no-store')
    res.status(status)
  }
}
