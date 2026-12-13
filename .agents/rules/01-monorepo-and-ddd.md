# Rule 01: Monorepo Boundaries & Opt-in DDD

> **Applies to:** `src/apps/api/**`, `src/packages/**`, `tests/**`

## Workspace Packages

| Package                  | Name                   | Responsibility                                                                  |
| :----------------------- | :--------------------- | :------------------------------------------------------------------------------ |
| `src/apps/api`           | `api`                  | The only deployable backend; the only package that connects to PostgreSQL/Redis |
| `src/apps/web`           | `web`                  | Customer/staff SPA                                                              |
| `src/packages/database`  | `@workspace/database`  | Drizzle schemas, relations, migrations, seeds, role/grant migrations            |
| `src/packages/contracts` | `@workspace/contracts` | Zod request/response schemas shared by API presentation and web (ADR 0009)      |
| `src/packages/api-types` | `@workspace/api-types` | Types generated from `docs/ui-ux/openapi.yaml`; never hand-edited               |
| `src/packages/ui`        | `@workspace/ui`        | shadcn/Base UI primitives; no business logic, no API calls                      |
| `tests`                  | `@workspace/rtm-tests` | SRS RTM and concurrency suites; no runtime code; run by `api` `test:e2e`        |

- Internal dependencies use `workspace:*`. Cross-package imports use the package name, never `../../../packages/...`.
- External dependencies use `catalog:`; versions live only in the `pnpm-workspace.yaml` catalog (ADR 0008).
- A dependency is declared in the package that imports it. The root `package.json` holds orchestration tooling only.

Dependency direction (enforced by dependency-cruiser):

```text
apps/web ──► @workspace/api-types ◄── generated from docs/ui-ux/openapi.yaml
    ├─────► @workspace/ui
    └─────► @workspace/contracts ◄── apps/api (presentation/ only)
apps/api ──► @workspace/database
```

`@workspace/contracts` depends only on `zod`. Inside `apps/api`, only `presentation/` may import it.

`apps/web` MUST NOT import `@workspace/database`, `@nestjs/*`, `drizzle-orm`, or anything under `apps/api`.

## Backend Directory Layout

```text
src/apps/api/src/
├── app/              # framework wiring: config, database, errors, filters, interceptors, guards, logger
├── modules/{ctx}/    # bounded contexts
└── shared-kernel/    # cross-context contracts only
    ├── domain/       # base aggregate, DomainEvent, DomainError, ErrorCode, Money, Role
    ├── application/  # cross-context port interfaces + Symbol tokens
    └── infrastructure/ # generic DTOs and decorators used by app/ (problem details, pagination, @Public, @Roles)
```

- `app/` MUST NOT import `modules/`.
- `modules/` MAY import `shared-kernel/` and `app/` decorators/validators only; never other `app/` wiring (config, database module internals, events wiring).
- `shared-kernel/` MUST NOT import `modules/` or `app/`.

## Opt-in DDD per Context

| Context     | Style              | Why                                                                                           |
| :---------- | :----------------- | :-------------------------------------------------------------------------------------------- |
| `accounts`  | Full DDD           | Current overdraft, Savings `$100` floor, versioned state, monthly interest; owns `UnitOfWork` |
| `risk`      | Full DDD           | Trust Score `T`, tiered `L_max`, `EL = PD × EAD × LGD`, `NRP = GP − EL`                       |
| `transfers` | Full DDD           | Ordered row locks via port, double-entry conservation, step-up MFA                            |
| `payments`  | Full DDD           | Gateway timeout, circuit breaker, compensating hold release                                   |
| `auth`      | Lean service       | Passport JWT, BCrypt-12, TOTP, Redis lockout, SHA-256 recovery tokens                         |
| `admin`     | Lean query/command | Read-only reporting views + ETag-guarded freeze/unfreeze                                      |
| `outbox`    | Dispatcher         | Polls committed events, writes hash-chained audit, sends notifications                        |

The seven contexts implement the five SRS bounded contexts: Auth & Recovery → `auth`; Accounts & Ledger → `accounts`; Risk & Trust → `risk`; Transfers & Payments → `transfers` + `payments`; Admin & Reporting → `admin` + `outbox`. Adding an eighth context requires an ADR.

## Progressive Layering

A context grows one stage at a time, and only when a signal appears:

| Stage | Structure                                           | Signal to advance                                           |
| :---- | :-------------------------------------------------- | :---------------------------------------------------------- |
| 1     | `presentation/` + `infrastructure/`                 | Needs persistent state                                      |
| 2     | + `application/ports/` + repositories               | A non-trivial read → judge → write flow appears             |
| 3     | + `application/services/`                           | State transitions, multi-field invariants, or domain events |
| 4     | + `domain/aggregates/`, `value-objects/`, `events/` | —                                                           |

- The Full DDD contexts above are pre-approved for stage 4. Lean contexts start at stage 1 or 2.
- Skipping one stage is allowed; skipping two (1→3, 2→4) requires asking first.
- Upgrades are one-way. Never downgrade a context to "simplify" — ask why first.
- Do not pre-create empty layers or `.gitkeep` folders.

## Layers Inside a Context

```text
modules/{ctx}/
├── domain/           # aggregates, value objects, entities, events — pure TypeScript
├── application/      # ports/, services/, listeners/
├── infrastructure/   # repositories/, adapters/ — Drizzle and external clients
├── presentation/     # controllers/, dtos/ — thin HTTP adapter
└── {ctx}.module.ts
```

- Direction: `presentation → application/services → application/ports ← infrastructure`; `application → domain`.
- `application/services/` MUST NOT inject a Drizzle client, Redis client, or HTTP client. Inject a port. It MAY `import type` row types from `@workspace/database`.
- Aggregates follow `load → aggregate.method() → repository.save()`. They expose business methods (`debit`, `credit`, `freeze`, `settle`), never public setters.
- Controllers contain no business rules, never touch the database, and return response DTOs (`XxxResponseDto.fromDomain()`), never aggregates or rows.

## Errors by Layer (ADR 0002)

| Layer                                             | Throws                                                                                                                                                           |
| :------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain/`, `application/`                         | `DomainError(ErrorCode.X, safeDetail)` for business-rule failures; `RangeError` / `TypeError` (sanitized, no raw value interpolation) for internal/DB invariants |
| `presentation/`, `app/` guards/pipes/interceptors | `ProblemException` for HTTP-protocol failures only                                                                                                               |
| `infrastructure/`                                 | Translates driver errors (SQLSTATE) into `DomainError`                                                                                                           |

Unreachable programmer assertions and database-corruption guards (for example `Money.fromDb`, `Money.dividedBy('0')`, `version < 1`, empty internal IDs/`requestId`, or negative stored `ead`) MUST stay `RangeError`/`TypeError` so `ProblemDetailsFilter` maps them to `500 ERR_INTERNAL` (and emits error-level alerts) instead of masking server bugs as `422` `DomainError`s. `ProblemDetailsFilter` formats everything. Never build error JSON by hand.

## Dependency Injection Contract

1. Injection keys MUST be `Symbol('NAME_TOKEN')` constants exported next to the port. Never use a class as a cross-context key.
2. Port interfaces MUST be imported with `import type`; tokens with a value `import`.
3. Use constructor injection only. No property injection, no `@Optional()`, no `forwardRef()`.
4. A module that exports a token consumed by another context MUST be `@Global()` and export the token.
5. Services MUST be constructible with `new Service(...mocks)` in a unit test.

## Cross-Context Communication

Only two legal channels:

1. **Port (sync, needs a return value):** interface + token in the owner's `application/ports/`, promoted to `shared-kernel/application/ports/` when a second consumer appears.
2. **Domain event (async side effect):** the subscriber imports the publisher's event class from `domain/events/` and handles it with `@OnEvent()`.

Allowed cross-context imports are therefore only `*/application/ports/*` and `*/domain/events/*`. Forbidden: another context's services, repositories, infrastructure, schemas, or module; `forwardRef()`; bidirectional event subscriptions.

## shared-kernel Admission

Admit only: port interfaces and tokens, domain event base classes, `DomainError`/`ErrorCode`, `Money`, global enums (`Role`), and generic DTO/decorator infrastructure used by `app/`.

Never admit: context-specific business rules, entities with business methods, mutable singletons, or utility grab-bags. Promote on the second consumer; evict when consumers drop back to one. Split a growing port by consumer (ISP) instead of adding methods.

## Mechanical Enforcement (dependency-cruiser, S3-19)

`src/apps/api/.dependency-cruiser.mjs` MUST include at least: `no-circular`; `no-cross-module` (except `application/ports/` and `domain/events/`); `app-no-modules`; `shared-kernel-no-modules`; `service-no-database-runtime` (type-only allowed); `presentation-no-database`; `domain-no-external-libs` with `decimal.js` as the **only** allowed npm package; `schema-ownership` per ADR 0003 (each module's `infrastructure/` may import only its own `@workspace/database/<schema>` subpaths); and `contracts-presentation-only` per ADR 0009 (`domain/` and `application/` MUST NOT import `@workspace/contracts` or `zod`). `src/apps/web/.dependency-cruiser.mjs` MUST include `no-circular`, `no-cross-feature`, and `web-no-backend`.

Rules match **resolved** paths, never import specifiers: keep `preserveSymlinks: true` and `tsPreCompilationDeps: true`, never set `includeOnly`, and match packages at both `node_modules/<name>/` and the bare specifier (unresolved). Every rule has a deliberate-violation fixture in `src/apps/<app>/dependency-fixtures/` (`<rule>[.<variant>].ts`; `allowed.*.ts` must stay clean), checked by `src/dependency-rules.spec.ts` (api) and `src/dependency-rules.test.ts` (web) in both `pnpm deps` and `pnpm test`. A new or changed rule MUST come with its fixture.

## Naming

- Files and directories: `kebab-case` with architectural suffixes (`create-transfer.dto.ts`, `account.aggregate.ts`, `transfer.repository.port.ts`, `money.vo.ts`, `transfer-completed.event.ts`).
- **Exception:** the ten RTM suites in `/tests` keep their SRS PascalCase names (Rule 05).
- Classes, interfaces, enums, types: `PascalCase`. Port interfaces end in `Port`; tokens end in `_TOKEN`.
- Variables and methods: `camelCase`. Constants and error codes: `UPPER_SNAKE_CASE`.
- Private fields use `#`. Constructor-injected dependencies use `private readonly` parameter properties.
- Use the `@/*` alias inside `apps/api`; use `import type` for type-only imports.

## When Stuck

- Want to import a file from another context? Is it a `.port.ts`, an `.event.ts`, or a token? If not, stop and ask.
- Want to use a library in `domain/`? The logic belongs in `application/` or `infrastructure/`.
- Need a new external side effect with no matching port? Stop and ask before creating the port.
- A lean context is accumulating money or state rules? Propose promoting it; do not hide rules in a controller.
