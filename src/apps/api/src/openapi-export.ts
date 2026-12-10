import 'reflect-metadata'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { buildOpenApiDocument, serializeOpenApiYaml } from '@/app/config/openapi.config.js'

import { createApp } from './create-app.js'

function resolveOutputPath(argv: readonly string[]): string {
  const outFlagIndex = argv.indexOf('--out')
  if (outFlagIndex !== -1 && argv[outFlagIndex + 1]) {
    return resolve(argv[outFlagIndex + 1] as string)
  }
  return resolve(import.meta.dirname, '../../../../docs/ui-ux/openapi.yaml')
}

async function exportOpenApi(): Promise<void> {
  process.env['SKIP_INFRA'] = 'true'
  process.env['NODE_ENV'] ??= 'development'

  const outputPath = resolveOutputPath(process.argv.slice(2))
  const app = await createApp()

  try {
    const document = buildOpenApiDocument(app)
    const yaml = serializeOpenApiYaml(document)
    await mkdir(dirname(outputPath), { recursive: true })
    await writeFile(outputPath, yaml, 'utf8')
    console.log(`[openapi:export] Wrote OpenAPI document to ${outputPath}`)
  } finally {
    await app.close()
  }
}

await exportOpenApi()
