import { defineConfig, devices } from '@playwright/test'

import { API_ORIGIN, SPA_API_URL, WEB_BASE_URL } from './e2e/support/stack.js'

/**
 * Browser critical journeys (Rule 08, S3-26) against the real API, PostgreSQL and Redis.
 *
 * Needs a migrated database freshly seeded from `docs/database/seed.sql` and the API env with
 * the `.env.example` `MFA_ENCRYPTION_KEY` / `BACKUP_CODE_PEPPER` (the seed's MFA ciphertexts and
 * backup-code HMACs are bound to them). See docs/standards/contributing.md §7.4.
 */
const isCi = Boolean(process.env['CI'])

function inheritedEnv(overrides: Readonly<Record<string, string>>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value
    }
  }
  return { ...env, ...overrides }
}

export default defineConfig({
  testDir: './e2e',
  // One shared seeded database and ordered journeys: never run two tests at once.
  fullyParallel: false,
  workers: 1,
  forbidOnly: isCi,
  retries: isCi ? 1 : 0,
  // A TOTP code is single-use per 30 s step, so a sign-in may wait up to one step.
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: isCi ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: WEB_BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // Locally: build the API and every workspace package both apps import, then run it. CI
      // builds them in an earlier step, so the server only starts.
      command: isCi
        ? 'node dist/main.js'
        : 'pnpm --filter "api..." --filter "web^..." build && node dist/main.js',
      cwd: '../api',
      url: `${API_ORIGIN}/health/ready`,
      reuseExistingServer: !isCi,
      timeout: 300_000,
      // Auth routes allow 5 requests/min and other routes 100/min by default; one client IP runs
      // every persona's journeys. Raising them is rejected only in production (env.schema.ts).
      env: inheritedEnv({
        RATE_LIMIT_AUTH_MAX: process.env['RATE_LIMIT_AUTH_MAX'] ?? '50',
        RATE_LIMIT_DEFAULT_MAX: process.env['RATE_LIMIT_DEFAULT_MAX'] ?? '1000',
      }),
    },
    {
      command: `pnpm exec vite --port ${new URL(WEB_BASE_URL).port || '8080'} --strictPort`,
      url: WEB_BASE_URL,
      reuseExistingServer: !isCi,
      timeout: 120_000,
      env: inheritedEnv({ VITE_API_URL: SPA_API_URL }),
    },
  ],
})
