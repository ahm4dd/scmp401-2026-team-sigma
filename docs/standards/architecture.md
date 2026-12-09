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

These principles are codified in [`.claude/rules/00-constitution.md`](../../.claude/rules/00-constitution.md).

---

## 2. Workspace Dependency Graph

```text
src/apps/web (Vite + React 19, :8080)
     │ imports types                 │ imports components
     ▼                               ▼
@workspace/api-types            @workspace/ui
(openapi-typescript)            (shadcn / @base-ui/react)
     ▲
     │ generated from docs/ui-ux/openapi.yaml
     │
src/apps/api (NestJS 11, :3000)
     │ imports schemas and DB client
     ▼
@workspace/database
(PostgreSQL 16 schemas + migrations + seeds)
```

**Physical boundary enforcement:**

- `apps/web` can never import `@workspace/database` or NestJS modules.
- Only `apps/api` connects to PostgreSQL and Redis.
- `packages/api-types` is generated, never hand-edited.
- `packages/ui` has no business logic and no API calls.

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
├── app/              # framework glue: config, database module, filters, interceptors, logger
├── modules/          # bounded contexts, one per business capability
└── shared-kernel/    # cross-context contracts only
```

- `app/` holds no business semantics.
- `modules/` is the business surface. Contexts never import each other's implementations.
- `shared-kernel/` holds base classes, generic DTOs, port interfaces, and canonical error codes. It has no concrete business rules.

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

- `domain/` imports only pure TypeScript and `decimal.js`.
- `application/services/` injects ports, never Drizzle clients.
- `infrastructure/` implements ports; it makes no business decisions.
- `presentation/` is a thin HTTP adapter with class-validator DTOs and Swagger decorators.

### 3.4 Request lifecycle

```text
HTTP request
  ├── 1. RequestContextMiddleware  ──► X-Request-Id (AsyncLocalStorage)
  ├── 2. ThrottlerGuard (Redis)    ──► /auth/* 5 req/min; API 100 req/min
  ├── 3. JwtAuthGuard & RolesGuard ──► HttpOnly cookie, Redis JTI, RBAC
  ├── 4. CSRF guard                ──► cookie-authenticated mutations
  ├── 5. IdempotencyInterceptor    ──► X-Idempotency-Key + payload hash
  ├── 6. ValidationPipe            ──► class-validator DTOs, whitelist, forbidNonWhitelisted
  ├── 7. Controller                ──► extract headers/ETag, call one use case
  ├── 8. Service + Domain + Drizzle ──► ACID transaction, ordered FOR UPDATE, outbox insert
  ├── 9. Outbox worker             ──► SHA-256 chained audit + notifications
  └── 10. ProblemDetailsFilter     ──► RFC 9457 problem+json + PII-safe logs
```

### 3.5 Database schemas and roles

| Schema            | Owner      | Purpose                                                            |
| :---------------- | :--------- | :----------------------------------------------------------------- |
| `auth_schema`     | `auth`     | users, credentials, sessions, MFA factors, recovery tokens         |
| `accounts_schema` | `accounts` | accounts, balances, overdraft/floor configuration                  |
| `ledger_schema`   | `accounts` | ledger transactions, double-entry journal, idempotency keys, holds |
| `risk_schema`     | `risk`     | trust profiles, risk evaluations, EL/NRP snapshots                 |
| `audit_schema`    | `outbox`   | hash-chained audit entries, login logs                             |

`accounts` is the **Accounts & Ledger** context and owns both `accounts_schema` and `ledger_schema`. `transfers` and `payments` orchestrate through exported `UnitOfWork`/`AccountLedgerPort` contracts; they do not query either schema directly. This preserves schema ownership while keeping the transfer in one ACID transaction.

Least-privilege roles:

- `role_auth` → `auth_schema`
- `role_accounts` → `accounts_schema` + `ledger_schema`
- `role_risk` → `risk_schema`
- `role_reporting` → read-only reporting views
- `role_audit_writer` → `INSERT`/`SELECT` only on `audit_schema`

No module may query another module's schema directly. Cross-context access goes through a port or an event.

### 3.6 Transactional outbox

The outbox replaces the boilerplate's purely post-commit audit listeners:

1. The financial transaction inserts an `outbox_events` row through the exported `OutboxWriter` port (implemented in `outbox/infrastructure`, bound to the same transaction client).
2. The worker polls with `FOR UPDATE SKIP LOCKED` (or a single-consumer queue).
3. It appends a SHA-256 hash-chained row to `audit_schema`.
4. It dispatches notifications/AML alerts.
5. Failures are retried idempotently; the ledger transaction is never rolled back because a notification failed.

Hash-chain appends must be serialized so `prev_hash` is stable. Financial contexts never query `audit_schema` directly; they only call the outbox port.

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
- `presentation/controllers/` + `infrastructure/repositories/` → E2E tests (`.e2e-spec.ts`) against real PostgreSQL.
- `/tests/` → SRS RTM and concurrency suites.
- Domain objects are instantiated directly, never mocked.
- Controllers and repositories have no unit tests; E2E is their coverage.

The mandatory suite names and the concurrency proof are listed in
[`.claude/rules/05-git-testing-and-workflow.md`](../../.claude/rules/05-git-testing-and-workflow.md).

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

Team SIGMA overrides are listed in [`AGENTS.md`](../../AGENTS.md) Section 3.

---

## 9. Further Reading

- [`api-conventions.md`](./api-conventions.md) — HTTP contract
- [`technology-choices.md`](./technology-choices.md) — ADR-style rationale
- [`contributing.md`](./contributing.md) — setup, testing, git, troubleshooting
- [`../../.claude/rules/01-monorepo-and-ddd.md`](../../.claude/rules/01-monorepo-and-ddd.md) — package and DDD rules
- [`../../.claude/rules/03-drizzle-and-banking-math.md`](../../.claude/rules/03-drizzle-and-banking-math.md) — schema and money rules
