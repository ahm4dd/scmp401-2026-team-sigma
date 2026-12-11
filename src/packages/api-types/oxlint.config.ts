import { defineConfig } from 'oxlint'

import rootConfig from '../../../oxlint.config.ts'

export default defineConfig({
  extends: [rootConfig],
  overrides: [
    {
      files: ['src/schema.d.ts'],
      rules: {
        // openapi-typescript generates `{ [name: string]: unknown }` on headerless OpenAPI responses.
        'typescript/consistent-indexed-object-style': 'off',
      },
    },
  ],
})
