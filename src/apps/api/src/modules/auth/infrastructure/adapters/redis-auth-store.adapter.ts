import { Inject, Injectable } from '@nestjs/common'

import { REDIS_TOKEN } from '@/app/redis/redis.tokens.js'
import { SESSION_ABSOLUTE_TTL_SECONDS } from '@/modules/auth/domain/auth.constants.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import type {
  ActiveSessionCacheRecord,
  AuthEphemeralStorePort,
  MfaChallengeRecord,
  StepUpProofRecord,
} from '@/modules/auth/application/ports/auth-ephemeral-store.port.js'
import type { StepUpActionValue } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import type { Redis } from 'ioredis'

const SESSION_KEY_PREFIX = 'auth:session:'
const USER_SESSIONS_KEY_PREFIX = 'auth:user_sessions:'
const MFA_CHALLENGE_KEY_PREFIX = 'auth:mfa_challenge:'
const STEP_UP_KEY_PREFIX = 'auth:step_up:'
const TOTP_STEP_KEY_PREFIX = 'auth:totp:used:'

const VERIFY_AND_CONSUME_STEP_UP_LUA = `
local val = redis.call('GET', KEYS[1])
if val == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return 1
end
return 0
`

function formatStepUpValue(userId: string, action: StepUpActionValue, payloadHash: string): string {
  return `${userId}|${action}|${payloadHash}`
}

@Injectable()
export class RedisAuthStoreAdapter implements AuthEphemeralStorePort {
  constructor(
    @Inject(REDIS_TOKEN)
    private readonly redis: Redis | null,
  ) {}

  async #getClient(): Promise<Redis> {
    if (!this.redis) {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    try {
      if (this.redis.status === 'wait') {
        await this.redis.connect()
      }
      return this.redis
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
  }

  async setSession(record: ActiveSessionCacheRecord, ttlSeconds: number): Promise<void> {
    const client = await this.#getClient()
    const sessionKey = `${SESSION_KEY_PREFIX}${record.jti}`
    const userSetKey = `${USER_SESSIONS_KEY_PREFIX}${record.userId}`
    try {
      await client
        .multi()
        .set(sessionKey, JSON.stringify(record), 'EX', ttlSeconds)
        .sadd(userSetKey, record.jti)
        .expire(userSetKey, SESSION_ABSOLUTE_TTL_SECONDS)
        .exec()
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
  }

  async getSession(jti: string): Promise<ActiveSessionCacheRecord | null> {
    const client = await this.#getClient()
    let raw: string | null
    try {
      raw = await client.get(`${SESSION_KEY_PREFIX}${jti}`)
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    if (raw === null) {
      return null
    }
    try {
      return JSON.parse(raw) as ActiveSessionCacheRecord
    } catch {
      return null
    }
  }

  async refreshSessionTtl(jti: string, ttlSeconds: number): Promise<boolean> {
    const client = await this.#getClient()
    try {
      const updated = await client.expire(`${SESSION_KEY_PREFIX}${jti}`, ttlSeconds)
      return updated === 1
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
  }

  async revokeSession(userId: string, jti: string): Promise<void> {
    const client = await this.#getClient()
    try {
      await client
        .multi()
        .del(`${SESSION_KEY_PREFIX}${jti}`)
        .srem(`${USER_SESSIONS_KEY_PREFIX}${userId}`, jti)
        .exec()
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
  }

  async revokeAllUserSessions(userId: string, extraJtis: readonly string[] = []): Promise<number> {
    const client = await this.#getClient()
    const userSetKey = `${USER_SESSIONS_KEY_PREFIX}${userId}`
    try {
      const cachedJtis = await client.smembers(userSetKey)
      const uniqueJtis = [...new Set([...cachedJtis, ...extraJtis])]
      const keysToDelete = uniqueJtis.map((jti) => `${SESSION_KEY_PREFIX}${jti}`)
      await client.del(...keysToDelete, userSetKey)
      return uniqueJtis.length
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
  }

  async setMfaChallenge(
    challengeHash: string,
    record: MfaChallengeRecord,
    ttlSeconds: number,
  ): Promise<void> {
    const client = await this.#getClient()
    try {
      await client.set(
        `${MFA_CHALLENGE_KEY_PREFIX}${challengeHash}`,
        JSON.stringify(record),
        'EX',
        ttlSeconds,
      )
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
  }

  async getMfaChallenge(challengeHash: string): Promise<MfaChallengeRecord | null> {
    const client = await this.#getClient()
    let raw: string | null
    try {
      raw = await client.get(`${MFA_CHALLENGE_KEY_PREFIX}${challengeHash}`)
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
    if (raw === null) {
      return null
    }
    try {
      return JSON.parse(raw) as MfaChallengeRecord
    } catch {
      return null
    }
  }

  async consumeMfaChallenge(challengeHash: string): Promise<MfaChallengeRecord | null> {
    const client = await this.#getClient()
    try {
      const raw = await client.getdel(`${MFA_CHALLENGE_KEY_PREFIX}${challengeHash}`)
      if (raw === null) {
        return null
      }
      return JSON.parse(raw) as MfaChallengeRecord
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
  }

  async deleteMfaChallenge(challengeHash: string): Promise<void> {
    const client = await this.#getClient()
    try {
      await client.del(`${MFA_CHALLENGE_KEY_PREFIX}${challengeHash}`)
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
  }

  async setStepUpProof(
    tokenHash: string,
    record: StepUpProofRecord,
    ttlSeconds: number,
  ): Promise<void> {
    const client = await this.#getClient()
    try {
      await client.set(
        `${STEP_UP_KEY_PREFIX}${tokenHash}`,
        formatStepUpValue(record.userId, record.action, record.payloadHash),
        'EX',
        ttlSeconds,
      )
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
  }

  async verifyAndConsumeStepUpProof(
    tokenHash: string,
    expected: {
      readonly userId: string
      readonly action: StepUpActionValue
      readonly payloadHash: string
    },
  ): Promise<boolean> {
    const client = await this.#getClient()
    try {
      const expectedValue = formatStepUpValue(
        expected.userId,
        expected.action,
        expected.payloadHash,
      )
      const result = await client.eval(
        VERIFY_AND_CONSUME_STEP_UP_LUA,
        1,
        `${STEP_UP_KEY_PREFIX}${tokenHash}`,
        expectedValue,
      )
      return result === 1
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
  }

  async claimTotpStep(userId: string, step: number, ttlSeconds: number): Promise<boolean> {
    const client = await this.#getClient()
    try {
      const ok = await client.set(
        `${TOTP_STEP_KEY_PREFIX}${userId}:${step}`,
        '1',
        'EX',
        ttlSeconds,
        'NX',
      )
      return ok === 'OK'
    } catch {
      throw new DomainError(ErrorCode.ERR_INTERNAL)
    }
  }
}
