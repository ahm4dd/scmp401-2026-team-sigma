import { Module, StandardSchemaSerializerInterceptor } from '@nestjs/common'
import { ConfigModule, ConfigService } from '@nestjs/config'
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core'
import { ClsModule } from 'nestjs-cls'
import { LoggerModule } from 'nestjs-pino'

import { envSchema } from '@/app/config/env.schema.js'
import { DatabaseModule } from '@/app/database/database.module.js'
import { ProblemDetailsFilter } from '@/app/filters/problem-details.filter.js'
import { HealthModule } from '@/app/health/health.module.js'
import { createLoggerParams } from '@/app/logger/logger.config.js'
import { RedisModule } from '@/app/redis/redis.module.js'
import { AccountsModule } from '@/modules/accounts/accounts.module.js'
import { AuthModule } from '@/modules/auth/auth.module.js'
import { OutboxModule } from '@/modules/outbox/outbox.module.js'
import { RiskModule } from '@/modules/risk/risk.module.js'
import { TransfersModule } from '@/modules/transfers/transfers.module.js'

import type { Env } from '@/app/config/env.schema.js'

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
    DatabaseModule,
    RedisModule,
    HealthModule,
    OutboxModule,
    AuthModule,
    RiskModule,
    AccountsModule,
    TransfersModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: ProblemDetailsFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: StandardSchemaSerializerInterceptor,
    },
  ],
})
export class AppModule {}
