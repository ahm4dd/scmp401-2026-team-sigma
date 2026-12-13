// Rules match RESOLVED paths, not import specifiers (#66). `preserveSymlinks`
// keeps pnpm's symlinked packages, workspace packages included, at
// `node_modules/<name>/...`. Backend packages are not web dependencies, so
// importing one is usually unresolvable and keeps its bare specifier; every
// package matcher therefore accepts both forms. Do not add `includeOnly`: it
// drops every module outside src/ and silently disables the package rules.
// src/dependency-rules.test.ts proves each rule still fires against the
// deliberate violations in dependency-fixtures/.

/** Matches the listed npm or workspace packages (regex fragments), resolved or not. */
const pkg = (...names) => {
  const alternatives = names.join('|')
  return `(^|/)node_modules/(${alternatives})(/|$)|^(${alternatives})(/|$)`
}

/** Any file of the API app or database package, reached by a relative or workspace path. */
const BACKEND_WORKSPACE = '(^|/)apps/api/|^(\\.\\./)+api/|(^|/)packages/database(/|$)'

/** @type {import('dependency-cruiser').IConfiguration} */
export default {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies break module layering in the web SPA.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-cross-feature',
      severity: 'error',
      comment:
        'Features must never import each other; promote shared code to components/, hooks/, or lib/ (Rule 04).',
      from: { path: '^src/features/([^/]+)/' },
      to: {
        path: '^src/features/([^/]+)/',
        pathNot: '^src/features/$1/',
      },
    },
    {
      name: 'web-no-backend',
      severity: 'error',
      comment:
        'The web SPA and its browser journeys must never import @workspace/database, drizzle-orm, pg, @nestjs/*, or apps/api (Rule 01, Rule 04).',
      from: { path: '^(src|e2e)/' },
      to: {
        path: [pkg('@workspace/database', 'drizzle-orm', 'pg', '@nestjs/[^/]+'), BACKEND_WORKSPACE],
      },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    preserveSymlinks: true,
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['browser', 'import', 'module', 'default', 'types'],
      mainFields: ['browser', 'module', 'main', 'types'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
}
