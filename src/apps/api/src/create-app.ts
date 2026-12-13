import { RequestMethod } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { NestFactory } from '@nestjs/core'
import cookieParser from 'cookie-parser'
import helmet from 'helmet'
import { Logger } from 'nestjs-pino'

import { AppModule } from '@/app/app.module.js'
import { mountApiDocs } from '@/app/config/openapi.config.js'
import { createCorsOptions, createHelmetOptions } from '@/app/config/security.config.js'
import { createStandardSchemaValidationPipe } from '@/app/config/validation.config.js'
import { createRequestContextMiddleware } from '@/app/request-context/request-context.middleware.js'

import type { Env } from '@/app/config/env.schema.js'
import type { NestExpressApplication } from '@nestjs/platform-express'

function resolveTrustProxyHops(configService: ConfigService<Env, true>, nodeEnv: string): number {
  if (nodeEnv === 'test') {
    const rawOverride = process.env['TRUST_PROXY_HOPS']?.trim()
    if (rawOverride) {
      const parsed = Number(rawOverride)
      if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 10) {
        return parsed
      }
    }
  }
  return configService.get('TRUST_PROXY_HOPS', { infer: true })
}

export function configureApp(app: NestExpressApplication): void {
  const configService = app.get<ConfigService<Env, true>>(ConfigService)
  const nodeEnv = configService.get('NODE_ENV', { infer: true })
  const corsOrigins = configService.get('CORS_ORIGINS', { infer: true })
  const cookieSecret = configService.get('COOKIE_SECRET', { infer: true })
  const trustProxyHops = resolveTrustProxyHops(configService, nodeEnv)

  if (trustProxyHops > 0) {
    app.set('trust proxy', trustProxyHops)
  }

  // First middleware on every path: resolves the one request id into CLS before
  // body-parser, helmet, CORS, docs and nestjs-pino run (Rule 02, issue #75).
  app.use(createRequestContextMiddleware())
  app.useLogger(app.get(Logger))
  app.use(cookieParser(cookieSecret))
  app.use(helmet(createHelmetOptions(nodeEnv)))
  app.enableCors(createCorsOptions(corsOrigins))

  app.setGlobalPrefix('api/v1', {
    exclude: [
      { path: 'health', method: RequestMethod.GET },
      { path: 'health/ready', method: RequestMethod.GET },
      { path: '.well-known/{*path}', method: RequestMethod.ALL },
    ],
  })

  app.useGlobalPipes(createStandardSchemaValidationPipe())
  mountApiDocs(app, nodeEnv)
}

export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  })
  configureApp(app)
  return app
}
