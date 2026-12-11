// Rules match RESOLVED paths, not import specifiers (#66). `preserveSymlinks`
// keeps pnpm's symlinked packages, workspace packages included, at
// `node_modules/<name>/...`. An import that cannot be resolved (for example a
// workspace package whose dist/ is not built yet) keeps its bare specifier, so
// every package matcher accepts both forms. Do not add `includeOnly`: it drops
// every module outside src/ and silently disables the package rules.
// src/dependency-rules.spec.ts proves each rule still fires against the
// deliberate violations in dependency-fixtures/.

/** Matches the listed npm or workspace packages (regex fragments), resolved or not. */
const pkg = (...names) => {
  const alternatives = names.join('|')
  return `(^|/)node_modules/(${alternatives})(/|$)|^(${alternatives})(/|$)`
}

const DATABASE_RUNTIME = [
  pkg('@workspace/database', 'drizzle-orm', 'pg'),
  '(^|/)packages/database(/|$)',
]

/** Matches `@workspace/database/<schema>` subpath imports (or relative paths) for the listed schemas. */
const databaseSchema = (schemas) => {
  const alternatives = schemas.join('|')
  return `(^|/)(node_modules/@workspace|packages)/database/(dist|src)/schemas/(${alternatives})/|^@workspace/database/(${alternatives})$`
}

/** The root barrel re-exports every schema, so importing it bypasses schema ownership. */
const DATABASE_BARREL =
  '(^|/)(node_modules/@workspace|packages)/database/(dist|src)/index\\.|^@workspace/database$'

/** ADR 0003 schema ownership: owning module → the schemas its infrastructure/ may import. */
const SCHEMA_OWNERS = {
  auth: ['auth'],
  accounts: ['accounts', 'ledger'],
  risk: ['risk'],
  outbox: ['audit'],
}

const schemaOwnershipRules = Object.entries(SCHEMA_OWNERS).map(([owner, schemas]) => ({
  name: `schema-ownership-${schemas.join('-and-')}`,
  severity: 'error',
  comment: `Only modules/${owner}/infrastructure/ may import ${schemas
    .map((schema) => `@workspace/database/${schema}`)
    .join(' or ')} (ADR 0003).`,
  from: {
    path: '^src/modules/',
    pathNot: `^src/modules/${owner}/infrastructure/`,
  },
  to: { path: databaseSchema(schemas) },
}))

/** @type {import('dependency-cruiser').IConfiguration} */
export default {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies break DI and signal layering violations.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-cross-module',
      severity: 'error',
      comment:
        'Cross-context imports are forbidden except via exported application/ports/* and domain/events/* (Rule 01).',
      from: { path: '^src/modules/([^/]+)/' },
      to: {
        path: '^src/modules/([^/]+)/',
        pathNot: [
          '^src/modules/$1/',
          '^src/modules/[^/]+/domain/events/',
          '^src/modules/[^/]+/application/ports/',
        ],
      },
    },
    {
      name: 'app-no-modules',
      severity: 'error',
      comment: 'Framework wiring under src/app/ must never import business modules (Rule 01).',
      from: { path: '^src/app/', pathNot: '^src/app/app\\.module\\.ts$' },
      to: { path: '^src/modules/' },
    },
    {
      name: 'shared-kernel-no-modules',
      severity: 'error',
      comment: 'shared-kernel must never import business modules (Rule 01).',
      from: { path: '^src/shared-kernel/' },
      to: { path: '^src/modules/' },
    },
    {
      name: 'shared-kernel-no-app',
      severity: 'error',
      comment: 'shared-kernel must never import src/app/ framework wiring (Rule 01).',
      from: { path: '^src/shared-kernel/' },
      to: { path: '^src/app/' },
    },
    {
      name: 'service-no-database-runtime',
      severity: 'error',
      comment:
        'Application services must inject repository ports instead of runtime-importing @workspace/database, drizzle-orm, or pg; `import type` is allowed (Rule 01).',
      from: { path: '^src/modules/[^/]+/application/services/' },
      to: {
        path: DATABASE_RUNTIME,
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'presentation-no-database',
      severity: 'error',
      comment: 'Presentation layer must never import database packages or drivers (Rule 01).',
      from: { path: '^src/modules/[^/]+/presentation/' },
      to: { path: DATABASE_RUNTIME },
    },
    {
      name: 'domain-no-external-libs',
      severity: 'error',
      comment:
        'Domain layers must stay pure TypeScript: decimal.js is the only permitted package; no node:* or other built-ins (Rule 01, ADR 0006).',
      from: {
        path: '^(src/modules/[^/]+/domain/|src/shared-kernel/domain/)',
        pathNot: '\\.spec\\.ts$',
      },
      to: {
        dependencyTypes: [
          'core',
          'npm',
          'npm-bundled',
          'npm-dev',
          'npm-no-pkg',
          'npm-optional',
          'npm-peer',
          'npm-unknown',
          'unknown',
        ],
        pathNot: pkg('decimal\\.js'),
      },
    },
    {
      name: 'contracts-presentation-only',
      severity: 'error',
      comment:
        'Only presentation/ and app/ wiring may import @workspace/contracts or zod; domain/ and application/ must not (ADR 0009).',
      from: {
        path: '^(src/modules/[^/]+/(domain|application)/|src/shared-kernel/)',
        pathNot: '\\.spec\\.ts$',
      },
      to: { path: [pkg('@workspace/contracts', 'zod'), '(^|/)packages/contracts(/|$)'] },
    },
    ...schemaOwnershipRules,
    {
      name: 'schema-ownership-barrel',
      severity: 'error',
      comment:
        'Modules must import their own @workspace/database/<schema> subpath, never the root barrel that re-exports every schema (ADR 0003).',
      from: { path: '^src/modules/' },
      to: { path: DATABASE_BARREL },
    },
    {
      name: 'schema-ownership-orchestrators',
      severity: 'error',
      comment:
        'transfers and payments must never import @workspace/database, drizzle-orm, or pg; call accounts ports (ADR 0003).',
      from: { path: '^src/modules/(transfers|payments)/' },
      to: { path: DATABASE_RUNTIME },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    preserveSymlinks: true,
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['main', 'types'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
}
