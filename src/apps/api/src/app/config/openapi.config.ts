import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger'
import { apiReference } from '@scalar/nestjs-api-reference'
import { stringify as stringifyYaml } from 'yaml'

import type { INestApplication } from '@nestjs/common'
import type { OpenAPIObject } from '@nestjs/swagger'
import type { Request, Response } from 'express'

export const SCALAR_PINNED_CDN = 'https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.49.1'

export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Team SIGMA Secure Banking API')
    .setDescription(
      'REST API contract for the Team SIGMA Secure Web-Based Banking System (SCMP 401).',
    )
    .setVersion('1.0.0')
    .addCookieAuth('sigma_session', {
      type: 'apiKey',
      in: 'cookie',
      name: 'sigma_session',
      description: 'HttpOnly; Secure; SameSite=Strict session JWT cookie (SR-1.1).',
    })
    .build()

  return SwaggerModule.createDocument(app, config)
}

export function serializeOpenApiYaml(document: OpenAPIObject): string {
  return stringifyYaml(document, { lineWidth: 100 })
}

/**
 * Serves /openapi.json, /openapi.yaml, and Scalar /docs ONLY when NODE_ENV !== 'production' (ADR 0009).
 */
export function mountApiDocs(app: INestApplication, nodeEnv: string): void {
  if (nodeEnv === 'production') {
    return
  }

  const document = buildOpenApiDocument(app)
  const yamlContent = serializeOpenApiYaml(document)
  const httpAdapter = app.getHttpAdapter()

  httpAdapter.get('/openapi.json', (_req: Request, res: Response) => {
    res.type('application/json; charset=utf-8').send(document)
  })

  httpAdapter.get('/openapi.yaml', (_req: Request, res: Response) => {
    res.type('application/yaml; charset=utf-8').send(yamlContent)
  })

  app.use(
    '/docs',
    apiReference({
      url: '/openapi.json',
      cdn: SCALAR_PINNED_CDN,
    }),
  )
}
