import { Global, Inject, Module } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Redis } from 'ioredis'

import { REDIS_TOKEN } from './redis.tokens.js'

import type { Env } from '@/app/config/env.schema.js'
import type { OnModuleDestroy } from '@nestjs/common'

@Global()
@Module({
  providers: [
    {
      provide: REDIS_TOKEN,
      inject: [ConfigService],
      useFactory: (configService: ConfigService<Env, true>): Redis | null => {
        if (configService.get('SKIP_INFRA', { infer: true })) {
          return null
        }
        const redisUrl = configService.get('REDIS_URL', { infer: true })
        if (!redisUrl) {
          return null
        }
        return new Redis(redisUrl, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
        })
      },
    },
  ],
  exports: [REDIS_TOKEN],
})
export class RedisModule implements OnModuleDestroy {
  constructor(
    @Inject(REDIS_TOKEN)
    private readonly redis: Redis | null,
  ) {}

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      this.redis.disconnect()
    }
  }
}
