import { base, depend, node, promise, unicorn, vitest } from '@infra-x/code-quality/lint'
import { defineConfig } from 'oxlint'

export default defineConfig({
  extends: [base(), unicorn(), depend(), node(), promise(), vitest({ files: ['**/*.spec.ts'] })],
  overrides: [
    {
      files: ['**/*.ts'],
      rules: {
        // NestJS constructor DI requires runtime class references for emitDecoratorMetadata
        'typescript/consistent-type-imports': 'off',
      },
    },
    {
      // Declared after the vitest preset so these options win over the preset's own override.
      files: ['**/*.spec.ts'],
      rules: {
        // Assertions live in the shared helpers (support/assertions.ts), all named `expect*`.
        'vitest/expect-expect': ['error', { assertFunctionNames: ['expect', 'expect*'] }],
        // Test titles open with their scenario ID (personas.md S1..S17) so a report reads as an RTM.
        'vitest/prefer-lowercase-title': [
          'error',
          { allowedPrefixes: Array.from({ length: 17 }, (_, index) => `S${index + 1} `) },
        ],
      },
    },
    {
      // Rule 01: the ten SRS RTM suites keep their PascalCase names (Rule 05).
      files: ['*.spec.ts'],
      rules: {
        'unicorn/filename-case': ['error', { cases: { kebabCase: true, pascalCase: true } }],
      },
    },
  ],
})
