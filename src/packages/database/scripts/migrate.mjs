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

// Migrations run as sigma_migrator_login (ADR 0003); drizzle.config.ts reads this URL.
if (!process.env['MIGRATOR_DATABASE_URL']) {
  console.error(
    '[database] MIGRATOR_DATABASE_URL is required to run db:migrate (run db:bootstrap first on a new database).',
  )
  process.exit(1)
}

const drizzleKitBin = resolve(packageDir, 'node_modules', 'drizzle-kit', 'bin.cjs')

execFileSync(process.execPath, [drizzleKitBin, 'migrate'], {
  cwd: packageDir,
  stdio: 'inherit',
})
