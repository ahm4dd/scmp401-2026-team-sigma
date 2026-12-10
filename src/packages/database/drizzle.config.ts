import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  schema: './src/schemas',
  out: './drizzle',
  dialect: 'postgresql',
  schemaFilter: ['auth_schema', 'accounts_schema', 'ledger_schema', 'risk_schema', 'audit_schema'],
  dbCredentials: {
    url: process.env['DATABASE_URL'] ?? '',
  },
})
