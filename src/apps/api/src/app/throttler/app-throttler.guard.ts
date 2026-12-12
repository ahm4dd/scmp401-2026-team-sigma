import { createHash } from 'node:crypto'

import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Reflector } from '@nestjs/core'
import { InjectThrottlerOptions, InjectThrottlerStorage, ThrottlerGuard } from '@nestjs/throttler'

import { ProblemException } from '@/app/errors/problem-exception.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { THROTTLE_PROFILE_KEY } from '@/shared-kernel/infrastructure/decorators/throttle-profile.decorator.js'

import type { Env } from '@/app/config/env.schema.js'
import type { ThrottleProfileKind } from '@/shared-kernel/infrastructure/decorators/throttle-profile.decorator.js'
import type { ExecutionContext } from '@nestjs/common'
import type {
  ThrottlerLimitDetail,
  ThrottlerModuleOptions,
  ThrottlerStorage,
} from '@nestjs/throttler'

function resolveKeyPrefix(configService: ConfigService<Env, true>): string {
  const nodeEnv = configService.get('NODE_ENV', { infer: true })
  if (nodeEnv === 'test') {
    const rawOverride = process.env['RATE_LIMIT_KEY_PREFIX']?.trim()
    if (rawOverride) {
      return rawOverride
    }
  }
  const configured = configService.get('RATE_LIMIT_KEY_PREFIX', { infer: true })
  if (configured !== undefined) {
    return configured
  }
  const e2ePrefix = (globalThis as { e2ePrefix?: unknown }).e2ePrefix
  if (nodeEnv === 'test' && typeof e2ePrefix === 'string' && e2ePrefix.length > 0) {
    return `sigma:throttle:${e2ePrefix}`
  }
  return 'sigma:throttle'
}

/**
 * Global rate-limiting guard enforcing 5 req/min on auth/recovery routes and
 * 100 req/min on all other API endpoints (SAS §4.3, Rule 02 Pipeline Step 3).
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  constructor(
    @InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storageService: ThrottlerStorage,
    reflector: Reflector,
    private readonly configService: ConfigService<Env, true>,
  ) {
    super(options, storageService, reflector)
  }

  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const expressReq = req as {
      readonly ip?: unknown
      readonly socket?: { readonly remoteAddress?: unknown }
    }
    // Always track Express `req.ip` (rightmost untrusted hop under `trust proxy` N hops)
    // and delegate to super.getTracker({ ip }) for IPv6 /64 normalization, ignoring req.ips[0].
    const rawIp =
      typeof expressReq.ip === 'string' && expressReq.ip.length > 0
        ? expressReq.ip
        : typeof expressReq.socket?.remoteAddress === 'string' &&
            expressReq.socket.remoteAddress.length > 0
          ? expressReq.socket.remoteAddress
          : 'unknown'
    return super.getTracker({ ip: rawIp })
  }

  protected override generateKey(context: ExecutionContext, suffix: string, name: string): string {
    const profile = this.reflector.getAllAndOverride<ThrottleProfileKind | undefined>(
      THROTTLE_PROFILE_KEY,
      [context.getHandler(), context.getClass()],
    )
    const prefix = resolveKeyPrefix(this.configService)
    const hashedSuffix = createHash('sha256').update(suffix, 'utf8').digest('hex').slice(0, 32)

    // Per-handler auth buckets match api_contract.md §7.2 so multi-step login -> mfa/verify ->
    // mfa/step-up flows do not self-throttle while capping brute force per endpoint at 5 req/min.
    if (profile === 'auth') {
      return `${prefix}:auth:${context.getClass().name}:${context.getHandler().name}:${name}:${hashedSuffix}`
    }

    return `${prefix}:api:${name}:${hashedSuffix}`
  }

  protected override async throwThrottlingException(
    _context: ExecutionContext,
    throttlerLimitDetail: ThrottlerLimitDetail,
  ): Promise<void> {
    const retryAfterSeconds = Math.max(
      1,
      throttlerLimitDetail.timeToBlockExpire > 0
        ? throttlerLimitDetail.timeToBlockExpire
        : throttlerLimitDetail.timeToExpire > 0
          ? throttlerLimitDetail.timeToExpire
          : 1,
    )
    throw new ProblemException(ErrorCode.ERR_RATE_LIMITED, undefined, undefined, {
      retryAfterSeconds,
    })
  }
}
