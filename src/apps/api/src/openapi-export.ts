import 'reflect-metadata'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

import { parse as parseYaml } from 'yaml'

import { buildOpenApiDocument, serializeOpenApiYaml } from '@/app/config/openapi.config.js'

import { createApp } from './create-app.js'
import { BUSINESS_API_PREFIX, hasBusinessRoutes, mergeOpenApiDocuments } from './openapi-merge.js'

import type { OpenAPIObject } from '@nestjs/swagger'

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
    const generatedDocument = buildOpenApiDocument(app)
    const baselineExists = existsSync(options.outputPath)
    const hasBusiness = hasBusinessRoutes(generatedDocument, BUSINESS_API_PREFIX)

    // ADR 0009 / F15: preserve the committed baseline contract with zero diff while no
    // /api/v1 business controllers exist yet (unless --force or --out is explicitly passed).
    if (!options.force && !options.isCustomOutput && !hasBusiness && baselineExists) {
      console.log(
        `[openapi:export] Verified zero-infra Swagger export (${Object.keys(generatedDocument.paths ?? {}).length} operational route(s)); preserving baseline ${options.outputPath} until /api/v1 controllers exist.`,
      )
      return
    }

    let documentToWrite: OpenAPIObject = generatedDocument
    if (!options.force && !options.isCustomOutput && baselineExists) {
      const baselineRaw = await readFile(options.outputPath, 'utf8')
      const baselineDocument = parseYaml(baselineRaw) as OpenAPIObject
      documentToWrite = mergeOpenApiDocuments(baselineDocument, generatedDocument, {
        pathPrefix: BUSINESS_API_PREFIX,
      })
    }

    const yaml = serializeOpenApiYaml(documentToWrite)
    await mkdir(dirname(options.outputPath), { recursive: true })
    await writeFile(options.outputPath, yaml, 'utf8')
    console.log(`[openapi:export] Wrote OpenAPI document to ${options.outputPath}`)
  } finally {
    await app.close()
  }
}

await exportOpenApi()
