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
import { RequestIdMiddleware } from '@/app/middleware/request-id.middleware.js'
import { RedisModule } from '@/app/redis/redis.module.js'
import { RiskModule } from '@/modules/risk/risk.module.js'

import type { Env } from '@/app/config/env.schema.js'
import type { MiddlewareConsumer, NestModule } from '@nestjs/common'
import type { Request } from 'express'

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envSchema,
    }),
    ClsModule.forRoot({
      global: true,
      middleware: {
        mount: true,
        generateId: true,
        idGenerator: (req: Request) => {
          const incoming = req.headers['x-request-id']
          return typeof incoming === 'string' && incoming.trim().length > 0
            ? incoming.trim()
            : `req_${globalThis.crypto.randomUUID()}`
        },
      },
    }),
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
    RiskModule,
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
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('{*path}')
  }
}
