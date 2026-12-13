import { base, depend, react, unicorn, vitest } from '@infra-x/code-quality/lint'
import { defineConfig } from 'oxlint'

export default defineConfig({
  extends: [base(), unicorn(), depend(), react(), vitest({ files: ['**/*.test.{ts,tsx}'] })],
})
