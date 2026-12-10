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
        'Application services must inject repository ports instead of runtime-importing @workspace/database (Rule 01).',
      from: { path: '^src/modules/[^/]+/application/services/' },
      to: {
        path: '^@workspace/database',
        dependencyTypesNot: ['type-only'],
      },
    },
    {
      name: 'presentation-no-database',
      severity: 'error',
      comment: 'Presentation layer must never import database packages or drivers (Rule 01).',
      from: { path: '^src/modules/[^/]+/presentation/' },
      to: { path: '^(@workspace/database|drizzle-orm|pg)($|/)' },
    },
    {
      name: 'domain-no-external-libs',
      severity: 'error',
      comment:
        'Domain layers must stay pure TypeScript: only decimal.js is permitted as an external dependency (Rule 01, ADR 0006).',
      from: {
        path: '^(src/modules/[^/]+/domain/|src/shared-kernel/domain/)',
        pathNot: '\\.spec\\.ts$',
      },
      to: {
        dependencyTypes: ['core', 'npm', 'npm-dev', 'npm-optional', 'npm-peer', 'npm-no-pkg'],
        pathNot: '^decimal\\.js($|/)',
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
      to: { path: '^(@workspace/contracts|zod)($|/)' },
    },
    {
      name: 'schema-ownership-auth',
      severity: 'error',
      comment: 'Only modules/auth/infrastructure/ may import @workspace/database/auth (ADR 0003).',
      from: {
        path: '^src/modules/',
        pathNot: '^src/modules/auth/infrastructure/',
      },
      to: { path: '^@workspace/database/auth$' },
    },
    {
      name: 'schema-ownership-accounts-and-ledger',
      severity: 'error',
      comment:
        'Only modules/accounts/infrastructure/ may import @workspace/database/accounts or /ledger (ADR 0003).',
      from: {
        path: '^src/modules/',
        pathNot: '^src/modules/accounts/infrastructure/',
      },
      to: { path: '^@workspace/database/(accounts|ledger)$' },
    },
    {
      name: 'schema-ownership-risk',
      severity: 'error',
      comment: 'Only modules/risk/infrastructure/ may import @workspace/database/risk (ADR 0003).',
      from: {
        path: '^src/modules/',
        pathNot: '^src/modules/risk/infrastructure/',
      },
      to: { path: '^@workspace/database/risk$' },
    },
    {
      name: 'schema-ownership-audit',
      severity: 'error',
      comment:
        'Only modules/outbox/infrastructure/ may import @workspace/database/audit (ADR 0003).',
      from: {
        path: '^src/modules/',
        pathNot: '^src/modules/outbox/infrastructure/',
      },
      to: { path: '^@workspace/database/audit$' },
    },
    {
      name: 'schema-ownership-orchestrators',
      severity: 'error',
      comment:
        'transfers and payments must never import @workspace/database directly; call accounts ports (ADR 0003).',
      from: { path: '^src/modules/(transfers|payments)/' },
      to: { path: '^(@workspace/database|drizzle-orm|pg)($|/)' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    includeOnly: '^src/',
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
