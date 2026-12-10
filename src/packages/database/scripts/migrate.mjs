import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = resolve(fileURLToPath(new URL('..', import.meta.url)))
const journalPath = resolve(packageDir, 'drizzle', 'meta', '_journal.json')

if (!existsSync(journalPath)) {
  console.log(
    '[database] No Drizzle migrations found in src/packages/database/drizzle yet (deferred to S3-11 / #29). Skipping migrate.',
  )
  process.exit(0)
}

execFileSync('pnpm', ['exec', 'drizzle-kit', 'migrate'], {
  cwd: packageDir,
  stdio: 'inherit',
})
