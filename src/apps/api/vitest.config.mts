import { fileURLToPath } from 'node:url'

import swc from 'unplugin-swc'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    globals: false,
    environment: 'node',
    root: './',
    include: ['src/**/*.spec.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      reportsDirectory: './coverage',
      include: ['src/**/*.ts'],
      exclude: [
        '**/*.spec.ts',
        '**/*.e2e-spec.ts',
        '**/index.ts',
        '**/*.module.ts',
        'src/main.ts',
        'src/openapi-export.ts',
        'src/__tests__/**',
      ],
      thresholds: {
        'src/shared-kernel/**': {
          lines: 85,
          branches: 85,
        },
        'src/shared-kernel/domain/**': {
          lines: 85,
          branches: 85,
        },
        'src/modules/**': {
          lines: 85,
          branches: 85,
        },
        'src/modules/**/domain/**': {
          lines: 85,
          branches: 85,
        },
        'src/modules/**/application/**': {
          lines: 85,
          branches: 85,
        },
        'src/modules/outbox/**': {
          lines: 85,
          branches: 85,
        },
      },
    },
  },
  plugins: [
    swc.vite({
      jsc: {
        parser: {
          syntax: 'typescript',
          decorators: true,
          dynamicImport: true,
        },
        transform: {
          legacyDecorator: true,
          decoratorMetadata: true,
        },
        target: 'esnext',
        keepClassNames: true,
      },
      module: {
        type: 'es6',
      },
    }),
  ],
})
