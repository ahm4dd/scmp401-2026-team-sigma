import { format } from '@infra-x/code-quality/format'
import { defineConfig } from 'oxfmt'

export default defineConfig({
  ...format(),
  // Graded deliverables are edited by hand so their diffs stay reviewable (Rule 07).
  ignorePatterns: [
    'docs/software_requirements_specification.md',
    'docs/architecture/software_architecture_specification.md',
  ],
})
