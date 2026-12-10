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
        'The web SPA must never import @workspace/database, drizzle-orm, pg, @nestjs/*, or apps/api (Rule 01, Rule 04).',
      from: { path: '^src/' },
      to: {
        path: '^(@workspace/database|drizzle-orm|pg|@nestjs/|.*apps/api)($|/)',
      },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    includeOnly: '^src/',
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
