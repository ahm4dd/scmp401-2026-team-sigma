import 'reflect-metadata'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { buildOpenApiDocument, serializeOpenApiYaml } from '@/app/config/openapi.config.js'

import { createApp } from './create-app.js'

interface ExportOptions {
  readonly outputPath: string
  readonly isCustomOutput: boolean
  readonly force: boolean
}

function parseOptions(argv: readonly string[]): ExportOptions {
  const outFlagIndex = argv.indexOf('--out')
  const isCustomOutput = outFlagIndex !== -1 && Boolean(argv[outFlagIndex + 1])
  const outputPath = isCustomOutput
    ? resolve(argv[outFlagIndex + 1] as string)
    : resolve(import.meta.dirname, '../../../../docs/ui-ux/openapi.yaml')

  return {
    outputPath,
    isCustomOutput,
    force: argv.includes('--force'),
  }
}

async function exportOpenApi(): Promise<void> {
  process.env['SKIP_INFRA'] = 'true'
  process.env['NODE_ENV'] ??= 'development'

  const options = parseOptions(process.argv.slice(2))
  const app = await createApp()

  try {
    const document = buildOpenApiDocument(app)
    const yaml = serializeOpenApiYaml(document)
    const hasBusinessRoutes = Object.keys(document.paths ?? {}).some((path) =>
      path.startsWith('/api/v1/'),
    )

    // ADR 0009 hand-off: preserve the hand-authored S3-13 contract until /api/v1
    // business controllers are registered in NestJS (unless --force or --out is passed).
    if (
      !options.force &&
      !options.isCustomOutput &&
      !hasBusinessRoutes &&
      existsSync(options.outputPath)
    ) {
      console.log(
        `[openapi:export] Verified zero-infra Swagger export (${Object.keys(document.paths ?? {}).length} operational route(s)); preserving hand-authored ${options.outputPath} until /api/v1 controllers exist.`,
      )
      return
    }

    await mkdir(dirname(options.outputPath), { recursive: true })
    await writeFile(options.outputPath, yaml, 'utf8')
    console.log(`[openapi:export] Wrote OpenAPI document to ${options.outputPath}`)
  } finally {
    await app.close()
  }
}

await exportOpenApi()
