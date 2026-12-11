import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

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

const require = createRequire(import.meta.url)
const openApiTsBin = resolve(
  dirname(require.resolve('openapi-typescript/package.json')),
  'bin/cli.js',
)
const oxfmtBin = resolve(dirname(require.resolve('oxfmt/package.json')), 'bin/oxfmt')

execFileSync(process.execPath, [openApiTsBin, openApiPath, '-o', outputPath], {
  cwd: packageDir,
  stdio: 'inherit',
})

execFileSync(process.execPath, [oxfmtBin, '--write', outputPath], {
  cwd: packageDir,
  stdio: 'inherit',
})
