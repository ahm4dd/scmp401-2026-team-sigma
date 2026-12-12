import { Module, StandardSchemaSerializerInterceptor } from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core'
import { ScheduleModule } from '@nestjs/schedule'
import { ThrottlerModule } from '@nestjs/throttler'
import { ClsModule } from 'nestjs-cls'
import { LoggerModule } from 'nestjs-pino'

import { envSchema } from '@/app/config/env.schema.js'
import { CryptoModule } from '@/app/crypto/crypto.module.js'
import { DatabaseModule } from '@/app/database/database.module.js'
import { ProblemDetailsFilter } from '@/app/filters/problem-details.filter.js'
import { HealthModule } from '@/app/health/health.module.js'
import { RedisIdempotencyCacheAdapter } from '@/app/idempotency/redis-idempotency-cache.adapter.js'
import { IdempotencyInterceptor } from '@/app/interceptors/idempotency.interceptor.js'
import { createLoggerParams } from '@/app/logger/logger.config.js'
import { RedisModule } from '@/app/redis/redis.module.js'
import { AppThrottlerGuard } from '@/app/throttler/app-throttler.guard.js'
import { RedisThrottlerStorage } from '@/app/throttler/redis-throttler.storage.js'
import { ThrottlerStorageModule } from '@/app/throttler/throttler-storage.module.js'
import { AccountsModule } from '@/modules/accounts/accounts.module.js'
import { AdminModule } from '@/modules/admin/admin.module.js'
import { AuthModule } from '@/modules/auth/auth.module.js'
import { OutboxModule } from '@/modules/outbox/outbox.module.js'
import { PaymentsModule } from '@/modules/payments/payments.module.js'
import { RiskModule } from '@/modules/risk/risk.module.js'
import { TransfersModule } from '@/modules/transfers/transfers.module.js'
import { CLOCK_PORT_TOKEN, systemClock } from '@/shared-kernel/application/ports/clock.port.js'
import { THROTTLE_PROFILE_KEY } from '@/shared-kernel/infrastructure/decorators/throttle-profile.decorator.js'

import type { Env } from '@/app/config/env.schema.js'
import type { ThrottleProfileKind } from '@/shared-kernel/infrastructure/decorators/throttle-profile.decorator.js'
import type { ExecutionContext } from '@nestjs/common'

const scheduleImports =
  process.env['OPENAPI_EXPORT'] !== 'true' && process.env['NODE_ENV'] !== 'test'
    ? [ScheduleModule.forRoot()]
    : []

function resolveRateLimitSetting(
  config: ConfigService<Env, true>,
  key: 'RATE_LIMIT_TTL_MS' | 'RATE_LIMIT_AUTH_MAX' | 'RATE_LIMIT_DEFAULT_MAX',
): number {
  if (config.get('NODE_ENV', { infer: true }) === 'test') {
    const raw = process.env[key]
    if (raw !== undefined && raw.trim().length > 0) {
      const parsed = Number(raw)
      if (Number.isInteger(parsed) && parsed > 0) {
        return parsed
      }
    }
  }
  return config.get(key, { infer: true })
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envSchema,
    }),
    // The CLS context and request id come from RequestContextMiddleware, which
    // configureApp() mounts ahead of every other middleware (issue #75).
    ClsModule.forRoot({ global: true }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        createLoggerParams(
          config.get('LOG_LEVEL', { infer: true }),
          config.get('NODE_ENV', { infer: true }),
        ),
    }),
    CryptoModule,
    DatabaseModule,
    RedisModule,
    ThrottlerStorageModule,
    ThrottlerModule.forRootAsync({
      imports: [ThrottlerStorageModule],
      inject: [ConfigService, Reflector, RedisThrottlerStorage],
      useFactory: (
        config: ConfigService<Env, true>,
        reflector: Reflector,
        storage: RedisThrottlerStorage,
      ) => ({
        storage,
        throttlers: [
          {
            name: 'default',
            ttl: resolveRateLimitSetting(config, 'RATE_LIMIT_TTL_MS'),
            blockDuration: 0,
            limit: (context: ExecutionContext) => {
              const profile = reflector.getAllAndOverride<ThrottleProfileKind | undefined>(
                THROTTLE_PROFILE_KEY,
                [context.getHandler(), context.getClass()],
              )
              return profile === 'auth'
                ? resolveRateLimitSetting(config, 'RATE_LIMIT_AUTH_MAX')
                : resolveRateLimitSetting(config, 'RATE_LIMIT_DEFAULT_MAX')
            },
          },
        ],
      }),
    }),
    ...scheduleImports,
    HealthModule,
    OutboxModule,
    AuthModule,
    RiskModule,
    AccountsModule,
    TransfersModule,
    PaymentsModule,
    AdminModule,
  ],
  providers: [
    {
      provide: CLOCK_PORT_TOKEN,
      useValue: systemClock,
    },
    RedisIdempotencyCacheAdapter,
    {
      provide: APP_FILTER,
      useClass: ProblemDetailsFilter,
    },
    {
      provide: APP_GUARD,
      useClass: AppThrottlerGuard,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: IdempotencyInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: StandardSchemaSerializerInterceptor,
    },
  ],
})
export class AppModule {}
