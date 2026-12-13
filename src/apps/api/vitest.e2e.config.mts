import { fileURLToPath } from 'node:url'

import swc from 'unplugin-swc'
import { configDefaults, defineConfig } from 'vitest/config'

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
    include: ['src/__tests__/**/*.e2e-spec.ts', '../../../tests/**/*.spec.ts'],
    // The `../` include glob is not covered by the default `**/node_modules/**` exclude, so a
    // dependency of the tests/ package (e.g. a workspace package with its own specs) would be collected.
    exclude: [...configDefaults.exclude, '../../../tests/node_modules/**'],
    setupFiles: ['./src/__tests__/setup.ts'],
    testTimeout: 30_000,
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
