# System Architecture & Monorepo Engineering Guide

**Team SIGMA — SCMP 401**
_Adapted from `oNo500/nestjs-boilerplate` (Turborepo, Drizzle ORM, opt-in DDD) and the Milestone 2 architecture specification._

This guide is the implementation-level companion to
[`../architecture/software_architecture_specification.md`](../architecture/software_architecture_specification.md).
The Milestone 2 document explains **why** the hybrid architecture was selected; this document explains **how the repository is organized and how code must be written**.

---

## 1. Guiding Principles

Four ideas drive implementation decisions:

- **MVP-first** — a context gets a `domain/` layer only when it has real invariants. `auth` stays lean; `transfers` does not.
- **Library-first** — use mature libraries (Drizzle, NestJS, TanStack Query, Base UI, Zod) before writing custom infrastructure.
- **Test-first** — Vitest unit tests colocate with source; E2E tests use a real PostgreSQL.
- **Functional-first, isolated side effects** — the domain is pure; all I/O sits behind ports in `infrastructure/`.

These principles are codified in [`.agents/rules/00-constitution.md`](../../.agents/rules/00-constitution.md).

---

## 2. Workspace Dependency Graph

```text
src/apps/web (Vite + React 19, :8080)
     │ imports types         │ imports schemas          │ imports components
     ▼                       ▼                          ▼
@workspace/api-types    @workspace/contracts       @workspace/ui
(openapi-typescript)    (Zod 4, ADR 0009)          (shadcn / @base-ui/react)
     ▲                       ▲
     │ generated from        │ presentation/ only
     │ docs/ui-ux/openapi.yaml
     │                       │
src/apps/api (NestJS 12, :3000) ── openapi:export ──► docs/ui-ux/openapi.yaml
     │ imports schemas and DB client
     ▼
@workspace/database
(PostgreSQL 18 schemas + migrations + seeds)
```

**Physical boundary enforcement:**

- `apps/web` can never import `@workspace/database` or NestJS modules.
- Only `apps/api` connects to PostgreSQL and Redis.
- `packages/api-types` is generated, never hand-edited.
- `packages/ui` has no business logic and no API calls.
- `tests/` (`@workspace/rtm-tests`) holds the SRS RTM and concurrency suites only: no runtime code, and `apps/api`'s `test:e2e` runs it.

The Turborepo workspace lives under `src/` to satisfy Milestone 3's `/src` mandate:

```text
src/
├── apps/
│   ├── api/          # NestJS backend
│   └── web/          # Vite SPA
└── packages/
    ├── database/     # @workspace/database
    ├── api-types/    # @workspace/api-types
    └── ui/           # @workspace/ui
```

---

## 3. Backend: `src/apps/api`

### 3.1 Three-tier directory

```text
src/apps/api/src/
├── app/              # framework glue: config, database, errors (ProblemException), filters, interceptors, guards, logger
├── modules/          # bounded contexts, one per business capability
└── shared-kernel/    # cross-context contracts only
    ├── domain/         # BaseAggregateRoot, DomainEvent, DomainError, ErrorCode, Money, Role
    ├── application/    # cross-context port interfaces + Symbol tokens
    └── infrastructure/ # problem-details/pagination DTOs, @Public, @Roles, @Idempotent
```

- `app/` holds no business semantics and never imports `modules/`.
- `modules/` is the business surface. Contexts never import each other's implementations.
- `shared-kernel/` holds base classes, generic DTOs, port interfaces, `DomainError`/`ErrorCode`, and `Money`. It has no context-specific business rules. Admission and eviction rules are in Rule 01.
- Contexts grow through four progressive-layering stages (Rule 01); the Full DDD contexts below are pre-approved for stage 4.

### 3.2 Opt-in DDD

| Context     | Style              | Why                                                                     |
| :---------- | :----------------- | :---------------------------------------------------------------------- |
| `accounts`  | Full DDD           | Owns accounts + ledger; overdraft, Savings floor, versioning, interest  |
| `risk`      | Full DDD           | Trust Score `T`, tiered `L_max`, `EL = PD × EAD × LGD`, `NRP = GP − EL` |
| `transfers` | Full DDD           | Orchestrates ordered locks via port, double-entry conservation, holds   |
| `payments`  | Full DDD           | Gateway timeout, circuit breaker, compensating release via ledger port  |
| `auth`      | Lean service       | Passport JWT, BCrypt-12, TOTP, Redis lockout, recovery tokens           |
| `admin`     | Lean query/command | Read-only reporting views, ETag-guarded freeze/unfreeze                 |
| `outbox`    | Dispatcher         | Polls committed events, writes hash-chained audit, notifications        |

Promote a context to full DDD only when state transitions or multi-field invariants appear. Do not pre-create empty layers.

The seven implementation contexts map to the five SRS bounded contexts: **Auth & Recovery** → `auth`; **Accounts & Ledger** → `accounts`; **Risk & Trust Engine** → `risk`; **Transfers & Payments** → `transfers` + `payments`; **Admin & Reporting** → `admin` + `outbox` (audit/events).

### 3.3 Context structure

```text
modules/{context}/
├── domain/
│   ├── aggregates/
│   ├── value-objects/
│   ├── events/
│   └── entities/
├── application/
│   ├── ports/
│   ├── services/
│   └── listeners/
├── infrastructure/
│   ├── repositories/
│   └── adapters/
├── presentation/
│   ├── controllers/
│   └── dtos/
└── {context}.module.ts
```

Dependency direction is strict and acyclic:

```text
presentation → application/services → application/ports ← infrastructure
                       ↓
                    domain (optional)
```

- `domain/` imports only its own domain, `shared-kernel/domain/`, and `decimal.js`.
- `application/services/` injects ports, never Drizzle clients.
- `infrastructure/` implements ports and translates driver errors (SQLSTATE) into `DomainError`; it makes no business decisions.
- `presentation/` is a thin HTTP adapter: it binds Zod schemas from `@workspace/contracts` (`@Body({ schema })`, `@ApiResponse({ standardSchema })`) and maps them to commands and results. It is the only layer that imports `@workspace/contracts` ([ADR 0009](../adr/0009-zod-contracts-and-openapi.md)).
- Customer and business-rule failures in `domain/` and `application/` throw `DomainError`; unreachable programmer assertions and database-corruption guards throw `RangeError`/`TypeError` with sanitized messages (mapped to `500 ERR_INTERNAL` by `ProblemDetailsFilter`); only the HTTP layer throws `ProblemException` ([ADR 0002](../adr/0002-error-model-and-error-codes.md)).

### 3.4 Request lifecycle

```text
HTTP request
  ├── 1. RequestContextMiddleware   ──► X-Request-Id (AsyncLocalStorage)
  ├── 2. helmet + CORS allowlist    ──► security headers, credentials: true
  ├── 3. ThrottlerGuard (Redis)     ──► /auth/login, /auth/recover 5 req/min; API 100 req/min
  ├── 4. JwtAuthGuard & RolesGuard  ──► HttpOnly cookie, Redis session/JTI (15-min idle), RBAC
  ├── 5. CsrfGuard                  ──► double-submit token on unsafe methods
  ├── 6. IdempotencyInterceptor     ──► key format, RFC 8785 hash, replay of committed records
  ├── 7. StandardSchemaValidationPipe ──► Zod contract schemas; unknown keys rejected; 422 on failure
  ├── 8. Controller                 ──► extract headers/ETag, call one use case
  ├── 9. Use case + UnitOfWork      ──► one transaction: lock_timeout, ordered FOR UPDATE,
  │                                     balances, journal, idempotency row, outbox row
  ├── 10. ProblemDetailsFilter      ──► RFC 9457 problem+json + PII-safe logs
  └── async: Outbox worker          ──► SHA-256 chained audit + notifications
```

The idempotency record is written inside step 9's transaction; the interceptor only validates, hashes, and replays already-committed results ([ADR 0004](../adr/0004-idempotency-processing.md)). Locking follows [ADR 0007](../adr/0007-concurrency-control-for-ledger-writes.md).

### 3.5 Database schemas and roles

| Schema            | Owner      | Purpose                                                            |
| :---------------- | :--------- | :----------------------------------------------------------------- |
| `auth_schema`     | `auth`     | users, credentials, sessions, MFA factors, recovery tokens         |
| `accounts_schema` | `accounts` | accounts, balances, overdraft/floor configuration                  |
| `ledger_schema`   | `accounts` | ledger transactions, double-entry journal, idempotency keys, holds |
| `risk_schema`     | `risk`     | trust profiles, risk evaluations, EL/NRP snapshots                 |
| `audit_schema`    | `outbox`   | hash-chained audit entries, login logs, `outbox_events`            |

`accounts` is the **Accounts & Ledger** context and owns both `accounts_schema` and `ledger_schema`. `transfers` and `payments` orchestrate through exported `UnitOfWork`/`AccountLedgerPort` contracts; they do not query either schema directly. This preserves schema ownership while keeping the transfer in one ACID transaction.

Database roles ([ADR 0003](../adr/0003-database-roles-and-schema-isolation.md)):

- `sigma_migrator` → owns schemas; runs migrations and seeds only
- `sigma_app` → the API and outbox worker; `SELECT`/`INSERT` only on journal and audit tables (`UPDATE`, `DELETE`, `TRUNCATE` revoked); elsewhere `UPDATE` only as column-level grants on the columns a state transition changes (never amounts, owners, identifiers, or payloads), backed by immutable-column triggers on `accounts`, `ledger_transactions`, `payment_holds`, and `outbox_events`
- `sigma_reporting` → `SELECT` on reporting views through a separate read-only pool

These are `NOLOGIN` group roles. Each process connects as a login role that inherits exactly one of them:

| Login role              | Connection string        | Used by                                |
| :---------------------- | :----------------------- | :------------------------------------- |
| `sigma_app_login`       | `DATABASE_URL`           | the API and outbox worker, E2E suites  |
| `sigma_migrator_login`  | `MIGRATOR_DATABASE_URL`  | `db:migrate`, `db:seed`, `drizzle-kit` |
| `sigma_reporting_login` | `REPORTING_DATABASE_URL` | the `admin` reporting read-only pool   |

Login roles and their passwords never appear in migrations: `pnpm --filter @workspace/database db:bootstrap` provisions them from the connection strings, using a superuser `DATABASE_ADMIN_URL` that only that script receives. The API refuses to start on a superuser, elevated (`BYPASSRLS`, `CREATEROLE`, `CREATEDB`, `REPLICATION`), table-owner, or migrator session (`NODE_ENV=production` fails closed at startup even if the database is unreachable after bounded retries, and non-production gates `pool.query`/`pool.connect` until verified). Default privileges give tables created by later migrations `SELECT` only for `sigma_app`; the creating migration grants any write privileges explicitly. Tests run as the app role and never delete rows it cannot delete; they isolate data with random IDs and `globalThis.e2ePrefix`.

A single transaction cannot switch between per-module login roles, so module ownership is enforced in code: `@workspace/database` exposes one subpath per schema, and dependency-cruiser allows only the owning module's `infrastructure/` to import it. The architecture specification's `role_*` names describe this logical ownership.

No module may query another module's schema directly. Cross-context access goes through a port or an event.

Overdraft (`-L_max`) and Savings floor (`B_min`) limits gate debits only (SR-2.2, SR-3.1), so `balance` has no static `CHECK`: lowering `L_max` on an overdrawn account (SR-2.4) must succeed. The `Account` aggregate enforces the limit; the trigger `trg_accounts_debit_within_floor` rejects a balance decrease that ends below the floor as a backstop, while `trg_accounts_opening_floor` enforces opening floors at `COMMIT`. Every `COMPLETED`/`REVERSED` ledger transaction posts balanced `DEBIT`/`CREDIT` legs (`Σ debits = Σ credits = amount + fee_amount`, using `ledger_schema.gl_accounts` for non-customer legs), and customer balances reconcile with `Σ credits − Σ debits` at `COMMIT` via deferred constraint triggers (`trg_ledger_transactions_double_entry`, `trg_journal_entries_double_entry`, `trg_accounts_balance_matches_journal`). Infrastructure maps SQLSTATE `23514` with `trg_accounts_debit_within_floor` to `ERR_INSUFFICIENT_FUNDS`, `trg_accounts_opening_floor` to `ERR_MIN_BALANCE_FLOOR`, and every other unexpected database error to `ERR_TX_ROLLBACK` ([ADR 0007](../adr/0007-concurrency-control-for-ledger-writes.md), [ADR 0012](../adr/0012-double-entry-ledger-and-gl-accounts.md)).

### 3.6 Transactional outbox

The outbox replaces the boilerplate's purely post-commit audit listeners:

1. The financial transaction inserts an `outbox_events` row through the exported `OutboxWriter` port (implemented in `outbox/infrastructure`, bound to the same transaction client).
2. The worker (`@nestjs/schedule`, in the API process) polls with `FOR UPDATE SKIP LOCKED`.
3. It appends a SHA-256 hash-chained row to `audit_schema`, serialized with `pg_advisory_xact_lock`.
4. It dispatches notifications/AML alerts.
5. Failures are retried idempotently on `event_id`; the ledger transaction is never rolled back because a notification failed.

Financial contexts never query `audit_schema` directly; they only call the outbox port. The BullMQ worker mentioned in the Milestone 2 specification is superseded by [ADR 0005](../adr/0005-outbox-worker-and-audit-hash-chain.md).

---

## 4. Frontend: `src/apps/web`

Vite + React 19 SPA, organized by feature:

```text
src/apps/web/src/
├── app/              # router, providers, layouts
├── features/         # business modules, 1:1 with backend contexts
│   └── {feature}/
│       ├── components/
│       ├── hooks/
│       ├── schemas/
│       └── {entry}.tsx
├── components/       # cross-feature shared components
├── hooks/            # cross-feature shared hooks
├── lib/              # api client, query client, rbac, formatters
├── config/           # env schema, app paths
└── testing/          # renderWithProviders, MSW handlers
```

Constraints:

- Route files stay thin; push logic into `features/`.
- No barrel files under `features/`.
- Route paths come from `config/app-paths.ts`.
- API types come from `@workspace/api-types`.
- All server state uses TanStack Query.
- Table and view state (page, page size, sort, filters, search, active tab, date range) lives in URL search params, parsed with a Zod schema per view through the shared `useTableUrlState` hook, so back, refresh and shared links restore it. Never mirror it in a global store or browser storage ([ADR 0016](../adr/0016-read-model-and-reporting-contract-v1-1.md)).
- RBAC uses a shared `<RoleGate>` / route guard, never hand-written role strings.
- No tokens, fake balances, or auth state in `localStorage`.
- WCAG 2.1 AA is a requirement, not a nice-to-have.

---

## 5. End-to-End Data Flow

```text
Browser
  → TanStack Query hook
  → typed fetch/openapi-fetch with credentials: 'include'
  → API gateway / NestJS guards (JWT, JTI, RBAC, CSRF, throttling)
  → controller → use-case service → repository port
  → Drizzle repository → PostgreSQL (FOR UPDATE + double-entry + outbox)
  → response envelope
  → TanStack Query cache invalidation
```

Every error path bypasses the success envelope and is shaped by `ProblemDetailsFilter` into RFC 9457.

---

## 6. Testing Topology

- `domain/` + `application/services/` → Vitest unit tests (`.spec.ts`), colocated.
- `presentation/controllers/` + `infrastructure/repositories/` → E2E tests (`src/apps/api/src/__tests__/*.e2e-spec.ts`) against real PostgreSQL.
- `/tests/` → SRS RTM and concurrency suites, run by `src/apps/api/vitest.e2e.config.mts` via `../../../tests/**/*.spec.ts`.
- `src/apps/web` → colocated `.test.ts(x)` integration tests with Testing Library + MSW (Rule 08).
- Domain objects are instantiated directly, never mocked.
- Controllers and repositories have no unit tests; E2E is their coverage.

The mandatory suite names and the concurrency proof are listed in
[`.agents/rules/05-git-testing-and-workflow.md`](../../.agents/rules/05-git-testing-and-workflow.md).

---

## 7. Milestone 2 Mapping and Implementation Stack Note

The Milestone 2 specification selected Modular Monolith + Hexagonal + Outbox EDA. That decision stands.

Milestone 3 implementation uses **Drizzle ORM + Turborepo + pnpm + Vitest + Vite**, replacing the earlier TypeORM/Prisma/Jest references in the Milestone 2 prose. The M2 diagrams may retain historical labels; this guide and the SRS v2.1 implementation note are authoritative for implementation.

---

## 8. What Not to Copy from the Reference

Do not copy these boilerplate defaults:

- single `public` schema
- Bearer-token auth without cookies
- Redis-only idempotency
- post-commit audit listeners without an outbox
- `/api` prefix without `/v1`
- Next.js admin app
- `code`/`request_id` error fields
- `Idempotency-Key` header instead of `X-Idempotency-Key`
- idempotency handled inside a controller with a Redis-only record (`order.controller.ts`)
- `HttpException` thrown from services or aggregates
- the `Money` value object (`parseFloat`, `CNY` default)
- `app/base/` for base classes (the boilerplate's own code uses `shared-kernel/domain/`)
- E2E CI that uses `db:push` instead of migrations

Worth keeping: progressive layering, the DI wiring contract, shared-kernel admission rules, dependency-cruiser boundaries, `globalThis.e2ePrefix` isolation, and the test-infrastructure layout.

Team SIGMA overrides are listed in [`AGENTS.md`](../../AGENTS.md) Section 4.

---

## 9. Further Reading

- [`api-conventions.md`](./api-conventions.md) — HTTP contract
- [`technology-choices.md`](./technology-choices.md) — baseline stack rationale
- [`../adr/`](../adr/) — architecture decision records
- [`contributing.md`](./contributing.md) — setup, testing, git, troubleshooting
- [`../../.agents/rules/01-monorepo-and-ddd.md`](../../.agents/rules/01-monorepo-and-ddd.md) — package and DDD rules
- [`../../.agents/rules/03-drizzle-and-banking-math.md`](../../.agents/rules/03-drizzle-and-banking-math.md) — schema and money rules
