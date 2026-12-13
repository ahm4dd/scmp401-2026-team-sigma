import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: {
    'index': './src/index.ts',
    'common/index': './src/common/index.ts',
    'auth/index': './src/auth/index.ts',
    'accounts/index': './src/accounts/index.ts',
    'transfers/index': './src/transfers/index.ts',
    'payments/index': './src/payments/index.ts',
    'admin/index': './src/admin/index.ts',
  },
  format: ['esm'],
  platform: 'neutral',
  dts: true,
  clean: true,
  deps: {
    neverBundle: ['zod'],
  },
})
