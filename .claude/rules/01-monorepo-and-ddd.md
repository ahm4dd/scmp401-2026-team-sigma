---
paths:
  - src/apps/api/**
  - src/packages/**
  - tests/**
---

# Rule 01: Monorepo Boundaries & Opt-in DDD

## Workspace Boundaries

- `src/apps/api` is the only deployable backend and the only package allowed to connect to PostgreSQL or Redis.
- `src/apps/web` is the customer/staff SPA. It imports types from `@workspace/api-types` and components from `@workspace/ui`; it must never import `@workspace/database` or NestJS code.
- `src/packages/database` owns Drizzle schemas, relations, migrations, and seeds.
- `src/packages/api-types` is generated from the committed OpenAPI contract. Never hand-edit it.
- `src/packages/ui` owns accessible shadcn/Base UI primitives and shared presentational components.
- Cross-package imports MUST use workspace aliases (`@workspace/database`, `@workspace/api-types`, `@workspace/ui`). Never use `../../../packages/...`.

Dependency direction:

```text
apps/web ──► api-types
    └─────► ui
apps/api ──► database
api-types ◄── generated from docs/ui-ux/openapi.yaml
```

## Opt-in DDD

Use strict DDD only where financial invariants live:

| Context     | Style              | Why                                                                        |
| :---------- | :----------------- | :------------------------------------------------------------------------- |
| `accounts`  | Full DDD           | Current overdraft, Savings `$100` floor, versioned state, monthly interest |
| `risk`      | Full DDD           | Trust Score `T`, tiered `L_max`, `EL = PD × EAD × LGD`, `NRP = GP − EL`    |
| `transfers` | Full DDD           | Ordered row locks, double-entry conservation, pending-settlement holds     |
| `payments`  | Full DDD           | Gateway timeout, circuit breaker, compensating hold release                |
| `auth`      | Lean service       | Passport JWT, BCrypt-12, TOTP, Redis lockout, SHA-256 recovery tokens      |
| `admin`     | Lean query/command | Read-only reporting views + ETag-guarded freeze/unfreeze                   |
| `outbox`    | Dispatcher         | Polls committed events, writes hash-chained audit, sends notifications     |

Start a new context at the thinnest useful stage. Promote to a domain layer only when state transitions or multi-field invariants appear. Do not pre-create empty `domain/` folders.

## DDD Layers

```text
modules/{context}/
├── domain/           # aggregates, value objects, events — pure TypeScript
├── application/      # ports, use-case services, event listeners
├── infrastructure/   # Drizzle repositories, external adapters
├── presentation/     # thin controllers, DTOs, Swagger decorators
└── {context}.module.ts
```

- `presentation` → `application/services` → `application/ports` ← `infrastructure`.
- `application/services` MUST NOT inject the Drizzle client directly; inject a repository port.
- `domain/` MUST NOT import any runtime library.
- Aggregates expose business methods (`debit`, `credit`, `freeze`, `settle`), never public setters.
- Controllers contain no business rules and never touch the database.

## Cross-Context Communication

Only two legal channels:

1. **Port contract (sync, return value):** interface in `application/ports/` or `shared-kernel/application/ports/`, implemented by the owning context and injected through a Symbol token.
2. **Domain/integration event (async side effect):** emitted by the publisher, consumed with `@OnEvent()` by the subscriber.

Forbidden: cross-context imports of services, repositories, modules; `forwardRef()` to hide circular dependencies; bidirectional event subscriptions.

## Naming

- Files and directories: `kebab-case` with architectural suffixes (`create-transfer.dto.ts`, `account.aggregate.ts`, `transfer.repository.port.ts`).
- Classes/interfaces/enums: `PascalCase`.
- Variables/methods: `camelCase`.
- Constants and error codes: `UPPER_SNAKE_CASE`.
- Private class fields: `#`.
