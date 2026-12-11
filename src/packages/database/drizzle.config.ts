import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  schema: './src/schemas',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['auth_schema', 'accounts_schema', 'ledger_schema', 'risk_schema', 'audit_schema'],
  // drizzle-kit (migrate, push, studio) always runs as the migrator login role,
  // never as the API's runtime role (ADR 0003).
  dbCredentials: {
    url: process.env['MIGRATOR_DATABASE_URL'] ?? '',
  },
})
