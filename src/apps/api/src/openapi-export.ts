import 'reflect-metadata'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

import { parse as parseYaml } from 'yaml'

import { BUSINESS_API_PREFIX, hasBusinessRoutes, mergeOpenApiDocuments } from './openapi-merge.js'

import type { OpenAPIObject } from '@nestjs/swagger'

interface ExportOptions {
  readonly outputPath: string
  readonly isCustomOutput: boolean
  readonly force: boolean
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

async function readBaselineDocument(outputPath: string): Promise<OpenAPIObject | undefined> {
  try {
    const raw = await readFile(outputPath, 'utf8')
    return parseYaml(raw) as OpenAPIObject
  } catch (error) {
    if (isEnoent(error)) {
      return undefined
    }
    throw error
  }
}

async function resolvePackageBin(
  requireFn: NodeJS.Require,
  packageName: string,
  binName = packageName,
): Promise<string> {
  const packageJsonPath = requireFn.resolve(`${packageName}/package.json`)
  const raw = await readFile(packageJsonPath, 'utf8')
  const manifest = JSON.parse(raw) as {
    readonly bin?: string | Readonly<Record<string, string>>
  }
  const relativeBin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[binName]
  if (typeof relativeBin !== 'string' || relativeBin.length === 0) {
    throw new Error(`Missing bin entry "${binName}" in ${packageJsonPath}`)
  }
  return resolve(dirname(packageJsonPath), relativeBin)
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
  // Set before importing AppModule so ConfigModule.forRoot() validates with export mode enabled.
  process.env['OPENAPI_EXPORT'] = 'true'
  process.env['SKIP_INFRA'] = 'true'
  process.env['NODE_ENV'] ??= 'development'

  const [{ buildOpenApiDocument, serializeOpenApiYaml }, { createApp }] = await Promise.all([
    import('@/app/config/openapi.config.js'),
    import('./create-app.js'),
  ])

  const options = parseOptions(process.argv.slice(2))
  const app = await createApp()

  try {
    const generatedDocument = buildOpenApiDocument(app)
    const hasBusiness = hasBusinessRoutes(generatedDocument, BUSINESS_API_PREFIX)
    const shouldPreserveBaseline = !options.force && !options.isCustomOutput
    const baselineDocument = shouldPreserveBaseline
      ? await readBaselineDocument(options.outputPath)
      : undefined

    // ADR 0009 / F15: preserve the committed baseline contract with zero diff while no
    // /api/v1 business controllers exist yet (unless --force or --out is explicitly passed).
    if (shouldPreserveBaseline && !hasBusiness && baselineDocument !== undefined) {
      console.log(
        `[openapi:export] Verified zero-infra Swagger export (${Object.keys(generatedDocument.paths ?? {}).length} operational route(s)); preserving baseline ${options.outputPath} until /api/v1 controllers exist.`,
      )
      return
    }

    const documentToWrite =
      baselineDocument === undefined
        ? generatedDocument
        : mergeOpenApiDocuments(baselineDocument, generatedDocument, {
            pathPrefix: BUSINESS_API_PREFIX,
          })

    const yaml = serializeOpenApiYaml(documentToWrite)
    await mkdir(dirname(options.outputPath), { recursive: true })
    await writeFile(options.outputPath, yaml, 'utf8')

    // Align exported YAML with root oxfmt formatting so CI Standards and contract drift checks agree.
    const requireFn = createRequire(import.meta.url)
    const oxfmtBin = await resolvePackageBin(requireFn, 'oxfmt')
    execFileSync(process.execPath, [oxfmtBin, '--write', options.outputPath], {
      stdio: 'inherit',
    })

    console.log(`[openapi:export] Wrote OpenAPI document to ${options.outputPath}`)
  } finally {
    await app.close()
  }
}

await exportOpenApi()
