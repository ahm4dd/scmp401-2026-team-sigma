import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

function resolvePackageBin(requireFn, packageName, binName = packageName) {
  const packageJsonPath = requireFn.resolve(`${packageName}/package.json`)
  const manifest = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
  const relativeBin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[binName]
  if (typeof relativeBin !== 'string' || relativeBin.length === 0) {
    throw new Error(`Missing bin entry "${binName}" in ${packageJsonPath}`)
  }
  return resolve(dirname(packageJsonPath), relativeBin)
}

const packageDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const openApiPath = resolve(packageDir, '../../../docs/ui-ux/openapi.yaml')
const outputPath = resolve(packageDir, 'src/schema.d.ts')

if (!existsSync(openApiPath)) {
  console.error(
    `[api-types] Missing OpenAPI specification at ${openApiPath}.\n` +
      'Author docs/ui-ux/openapi.yaml in S3-13 (#31) or run `pnpm openapi:export` before running `pnpm api:types`.',
  )
  process.exit(1)
}

const requireFn = createRequire(import.meta.url)
const openApiTsBin = resolvePackageBin(requireFn, 'openapi-typescript')
const oxfmtBin = resolvePackageBin(requireFn, 'oxfmt')

execFileSync(process.execPath, [openApiTsBin, openApiPath, '-o', outputPath], {
  cwd: packageDir,
  stdio: 'inherit',
})

execFileSync(process.execPath, [oxfmtBin, '--write', outputPath], {
  cwd: packageDir,
  stdio: 'inherit',
})
