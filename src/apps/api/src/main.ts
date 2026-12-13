import 'reflect-metadata'
import { ConfigService } from '@nestjs/config'
import { Logger } from 'nestjs-pino'

import { createApp } from './create-app.js'

import type { Env } from '@/app/config/env.schema.js'

async function bootstrap(): Promise<void> {
  const app = await createApp()
  const configService = app.get<ConfigService<Env, true>>(ConfigService)
  const port = configService.get('API_PORT', { infer: true })
  const logger = app.get(Logger)

  app.enableShutdownHooks()
  await app.listen(port)
  logger.log(`Team SIGMA API listening on port ${port}`)
}

await bootstrap()
