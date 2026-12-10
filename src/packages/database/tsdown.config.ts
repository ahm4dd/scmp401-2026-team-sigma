import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: {
    'index': './src/index.ts',
    'schemas/auth/index': './src/schemas/auth/index.ts',
    'schemas/accounts/index': './src/schemas/accounts/index.ts',
    'schemas/ledger/index': './src/schemas/ledger/index.ts',
    'schemas/risk/index': './src/schemas/risk/index.ts',
    'schemas/audit/index': './src/schemas/audit/index.ts',
  },
  format: ['esm'],
  platform: 'node',
  dts: true,
  clean: true,
  deps: {
    neverBundle: ['drizzle-orm', 'drizzle-orm/node-postgres', 'drizzle-orm/pg-core', 'pg'],
  },
})
