# Technology Choices & Architectural Rationale

**Team SIGMA — SCMP 401**
_Defense Q&A justification guide. Aligned with `oNo500/nestjs-boilerplate`, the SRS v2.1, and the Milestone 2 architecture specification._

This document records **why** each major technology was selected and **why the alternatives were rejected**. When a choice changes, write an ADR in [`../adr/`](../adr/README.md) before changing the code (see §15).

---

## 1. Summary

| Area         | Decision                                      | Primary reason                                                     |
| :----------- | :-------------------------------------------- | :----------------------------------------------------------------- |
| ORM          | **Drizzle ORM**                               | Typed SQL, native row locking, multi-schema, exact numeric strings |
| Database     | **PostgreSQL 18, five schemas**               | ACID, `FOR UPDATE`, least-privilege schema roles, audit isolation  |
| Architecture | **Modular Monolith + Hexagonal + opt-in DDD** | Financial invariants protected without CRUD ceremony               |
| Repository   | **Turborepo + pnpm, workspace under `/src`**  | Package boundaries, fast CI, Milestone 3 `/src` mandate            |
| Backend      | **NestJS 12**                                 | Guards, interceptors, DI, Standard Schema validation, testability  |
| Frontend     | **Vite + React 19 SPA**                       | SRS requires a REST SPA; no SSR/RSC requirement                    |
| UI           | **shadcn/ui on Base UI**                      | Accessible primitives, owned source, WCAG 2.1 AA                   |
| Server state | **TanStack Query**                            | Caching, invalidation, mutation lifecycle                          |
| Validation   | **Zod 4 in `@workspace/contracts`**           | One schema for API validation, forms, and OpenAPI                  |
| Forms        | **React Hook Form + Zod**                     | Typed validation, money-as-string discipline                       |
| API contract | **OpenAPI committed + generated TS types**    | One source of truth, zero frontend drift                           |
| API docs     | **Scalar**                                    | Readable reference rendered from the generated document            |
| Errors       | **RFC 9457 Problem Details**                  | Machine-readable, standard, support-friendly                       |
| Auth         | **HttpOnly cookie JWT + CSRF**                | XSS-resistant transport for a banking SPA                          |
| Tests        | **Vitest + Supertest**                        | Fast, native TS/ESM, boilerplate baseline                          |
| Lint/format  | **oxlint + oxfmt**                            | Millisecond feedback, low CI cost                                  |
| Audit        | **Transactional outbox + SHA-256 chain**      | No lost events, tamper-evident retention                           |

Versions live in the `pnpm-workspace.yaml` catalog and exact resolutions in `pnpm-lock.yaml` ([ADR 0008](../adr/0008-runtime-and-dependency-baseline.md)). Do not upgrade a major version without updating ADR 0008 and running a full regression.

---

## 2. Drizzle ORM over TypeORM or Prisma

**Context.** The ledger needs explicit `SELECT ... FOR UPDATE`, multi-schema isolation, and exact `numeric(19,4)` values. The team also needs TypeScript types that follow the schema without code generation drift.

**Decision.** Use Drizzle ORM in `@workspace/database` and Drizzle repositories in `infrastructure/`.

**Why.**

- Drizzle is a typed SQL builder, not a hidden identity map. The generated SQL is predictable and reviewable.
- `.for('update')` is first-class, which is mandatory for `SR-3.4` deadlock-free transfers.
- `pgSchema` supports the five-schema layout directly.
- `numeric` is returned as a string by the PostgreSQL driver, preserving precision; `Money` parses it with `decimal.js`.
- Schema definitions drive TypeScript types, reducing duplicate DTO/entity code.

**Rejected alternatives.**

- **TypeORM:** decorator-heavy, implicit lazy loading and cascades make transaction behavior harder to audit; row-locking support is less explicit.
- **Prisma:** excellent DX, but `SELECT ... FOR UPDATE` and multi-schema isolation require raw SQL escape hatches; the generated client adds a layer between the domain and the SQL that matters for this project.

**Consequences.** The team owns SQL-shaped repository code and must keep migrations disciplined. That is acceptable for a banking ledger.

---

## 3. Five PostgreSQL Schemas over a Single `public` Schema

**Context.** The SRS requires module isolation, least privilege, and a tamper-evident audit trail.

**Decision.** Use `auth_schema`, `accounts_schema`, `ledger_schema`, `risk_schema`, and `audit_schema`, each owned by one module. The role model (one runtime role with append-only grants, a read-only reporting role, and code-enforced module ownership) is refined in [ADR 0003](../adr/0003-database-roles-and-schema-isolation.md), because one ACID transfer cannot span several per-module login roles.

**Why.**

- A buggy module cannot import another module's tables (dependency-cruiser on per-schema package subpaths).
- Reporting gets read-only views, not broad table access.
- Audit writes can be restricted to `INSERT`/`SELECT`.
- Schema ownership is visible in code review and ERDs.

**Rejected alternative.** A single `public` schema with naming conventions is simpler, but it relies on discipline rather than database permissions. For a regulated ledger, permission boundaries are worth the setup cost.

**Consequences.** Cross-schema reporting must use views or ports. This is intentional.

---

## 4. Opt-in DDD, Not DDD Everywhere

**Context.** The team has six engineers and a short delivery window. `auth` is mostly CRUD plus security controls; `transfers` contains the highest-risk invariants.

**Decision.** Full DDD for `accounts`, `risk`, `transfers`, and `payments`; lean service modules for `auth`, `admin`, and `outbox`.

**Why.**

- Domain aggregates make overdraft, Savings-floor, trust-tier, and double-entry rules directly unit-testable without NestJS or PostgreSQL.
- Forcing entities, mappers, and repositories onto read-only reporting adds ceremony with no invariant protection.
- Progressive layering lets a module grow into DDD when complexity appears.

**Rejected alternative.** Full DDD everywhere creates mapper boilerplate and slows down simple endpoints. The Milestone 2 complexity analysis explicitly warns against this.

**Consequences.** Reviewers must check that a lean module does not quietly accumulate financial rules. If it does, promote it to DDD.

---

## 5. Turborepo + pnpm, Workspace Inside `/src`

**Context.** Milestone 3 requires prototype source inside `/src`. The reference boilerplate uses a Turborepo + pnpm workspace.

**Decision.** Put the workspace at `src/apps/*` and `src/packages/*`, orchestrated from the repository root.

**Why.**

- Physical package boundaries prevent `apps/web` from importing database or NestJS code.
- pnpm's strict `node_modules` exposes undeclared dependencies early.
- Turborepo caches lint, build, typecheck, and test tasks.
- Root scripts stay stable while packages are added in `S3-19`.

**Rejected alternatives.**

- Loose `frontend/` and `backend/` folders invite duplicated types and cross-imports.
- npm/yarn workspaces work but do not match the chosen boilerplate or its caching model.

**Consequences.** Every shared dependency must be declared where it is used. The root `package.json` is for orchestration and root tooling only.

---

## 6. Vite + React 19, Not Next.js

**Context.** The reference boilerplate includes a Next.js admin app. The SRS requires a secure web banking SPA that calls REST endpoints; there is no SSR, SEO, or RSC requirement.

**Decision.** Use Vite + React 19 + React Router in `src/apps/web`.

**Why.**

- A pure SPA matches the SRS architecture and cookie-based API.
- Vite gives fast local startup and a simple static production build.
- No server-side runtime means fewer deployment and security surfaces.
- React Router keeps role-based route guards explicit.

**Rejected alternatives.**

- **Next.js:** adds SSR/RSC concepts, server actions, and a second server runtime that the project does not need. It also makes it easier to accidentally bypass the API contract.
- **Remix:** same mismatch; the SRS assumes a REST API.

**Consequences.** The team must implement its own route-level code splitting and error boundaries. That is a small cost for a simpler security model.

---

## 7. RFC 9457 Problem Details

**Context.** The UI needs stable error codes for banners, support needs correlation IDs, and the SRS requires deterministic error handling.

**Decision.** Every error is `application/problem+json` with `type`, `title`, `status`, `detail`, `instance`, `errorCode`, `requestId`, `timestamp`, and optional `errors[]`.

**Why.**

- Standard shape is easy to document and test.
- `errorCode` drives UI branching without parsing prose.
- `requestId` links a user report to server logs.
- Validation pointers give field-level feedback.

**Rejected alternative.** Ad-hoc `{ error: "..." }` payloads leak implementation details, break clients, and make error tests brittle.

**Consequences.** All exceptions go through `ProblemDetailsFilter`; controllers never hand-roll error JSON.

---

## 8. shadcn/ui on Base UI + TanStack Query + RHF/Zod

**Context.** Banking screens need accessible dialogs, forms, tables, and clear mutation states.

**Decision.** Use shadcn/ui components built on `@base-ui/react`, TanStack Query for server state, and React Hook Form + Zod for forms.

**Why.**

- Base UI provides WAI-ARIA behavior (focus traps, keyboard navigation) that custom divs usually get wrong.
- shadcn copies source into `packages/ui`, so the team can audit and adapt components.
- TanStack Query handles caching, retries, invalidation, and pending states consistently.
- RHF + Zod validate money as strings before the request leaves the browser.

**Rejected alternatives.**

- Custom unstyled modals routinely fail WCAG 2.1 AA keyboard and screen-reader checks.
- Redux for server state adds boilerplate and duplicate caches.
- Formik is older and less type-friendly with Zod.

**Consequences.** The team must follow Base UI's `render` prop pattern, not Radix's `asChild`.

---

## 9. OpenAPI as the Frontend Contract

**Context.** Backend and frontend are developed in parallel. Hand-written interfaces drift.

**Decision.** Generate the OpenAPI document with `@nestjs/swagger` from the Zod route schemas (ADR 0009), export it to `docs/ui-ux/openapi.yaml`, render it with Scalar in development, and generate `@workspace/api-types` from that file with `openapi-typescript`.

**Why.**

- One committed contract is reviewable in PRs.
- Frontend types are generated, not guessed.
- CI can fail on drift.
- The contract doubles as API documentation for grading and integration.

**Rejected alternative.** Hand-written shared interfaces are fast at first but diverge silently. Runtime-only validation catches errors too late.

**Consequences.** API changes require a contract update and type regeneration in the same PR.

---

## 10. HttpOnly Cookie JWT + CSRF over Bearer Tokens

**Context.** The SPA runs in a browser and handles banking sessions. XSS is a realistic threat.

**Decision.** Store the access JWT in an `HttpOnly; Secure; SameSite=Strict` cookie, add CSRF protection for unsafe methods, and keep a Redis JTI revocation list.

**Why.**

- JavaScript cannot read an HttpOnly cookie, reducing token theft via XSS.
- `SameSite=Strict` blocks most cross-site requests.
- CSRF tokens cover the remaining cookie-authenticated mutation risk.
- Redis revocation enables immediate logout, password-reset, and freeze enforcement.

**Rejected alternative.** Bearer tokens in `localStorage` are simple but expose the token to any injected script and are hard to revoke promptly.

**Consequences.** The frontend must use `credentials: 'include'`, and every mutating request needs CSRF handling. The API must set the cookie correctly in local and production environments.

---

## 11. Zod Everywhere: API, Forms, Configuration

> Superseded the original "class-validator for DTOs, Zod for frontend" decision. Full record: [ADR 0009](../adr/0009-zod-contracts-and-openapi.md).

**Context.** NestJS 12 validates and documents routes from any Standard Schema library natively. Keeping class-validator on the server and Zod in the browser would define every shape twice, and `class-transformer` has not been released since 2021.

**Decision.** Request and response schemas are Zod schemas in `@workspace/contracts`. The API binds them with `@Body({ schema })` and `StandardSchemaValidationPipe`; `@nestjs/swagger` turns them into OpenAPI; React Hook Form uses the same schemas through `zodResolver`; `@nestjs/config` and the web `config/env.ts` validate environment variables with Zod.

**Why.**

- One definition per shape: the browser, the server, the docs, and the generated types cannot disagree.
- `z.strictObject` rejects unknown keys; response schemas strip internal fields.
- No decorator metadata or reflection for validation.

**Rejected alternative.** `nestjs-zod` (redundant on NestJS 12 and limited to `@nestjs/swagger` 11), class-validator DTOs (duplication, stale transformer), and contract-first routers such as ts-rest (would replace the controller architecture).

**Consequences.** Server validation stays authoritative; the browser runs the same rules for UX. Schemas live in a package both apps depend on, so contract changes are reviewed in one place.

---

## 12. Vitest over Jest

**Context.** The reference boilerplate uses Vitest. The SRS RTM names must be preserved.

**Decision.** Use Vitest for unit, integration, E2E, and concurrency tests. Keep RTM suite names as `.spec.ts` / `.e2e-spec.ts`.

**Why.**

- Native TypeScript and ESM support without a separate transform.
- Fast watch mode and good NestJS/Supertest compatibility.
- Matches the boilerplate and reduces configuration drift.
- `@golevelup/ts-vitest` provides typed mocks.

**Rejected alternative.** Jest requires extra ESM/TypeScript configuration and is slower for this workspace.

**Consequences.** The SRS implementation note records the runner change; no requirement or RTM coverage is removed.

Browser critical journeys are the one exception: they run in Playwright (Chromium) against the real stack, as Rule 08 allows ([contributing §7.4](./contributing.md#74-browser-e2e-playwright)).

---

## 13. Transactional Outbox over Post-Commit Listeners

**Context.** Audit rows and notifications must not be lost if a process crashes after a ledger commit. In-place post-commit listeners can lose events.

**Decision.** Write `outbox_events` in the same transaction as the financial mutation; a worker appends the SHA-256 chained audit row and dispatches notifications.

**Why.**

- The event is committed atomically with the money movement.
- Retries are safe and idempotent.
- Audit hash-chain appends can be serialized.
- Notification failures never roll back a completed transfer.

**Rejected alternative.** Fire-and-forget listeners after commit are simpler but create a durability gap that is unacceptable for `DR-4`.

**Consequences.** The worker must be monitored, and outbox rows need retention/cleanup policies.

---

## 14. oxlint + oxfmt

**Context.** Six engineers and AI agents will produce many small commits. Slow lint/format loops reduce review quality.

**Decision.** Use oxlint for linting and oxfmt for formatting, configured from `@infra-x/code-quality`.

**Why.**

- Rust-based tools run in milliseconds.
- One root configuration applies across the monorepo.
- CI cost stays low.
- Formatting is deterministic for AI-generated code.

**Rejected alternatives.** ESLint + Prettier are mature but slower and require more plugin configuration. They remain an option if a required rule is unavailable, but that is an ADR-level change.

**Consequences.** Some niche ESLint plugins may not exist. Boundary enforcement also uses dependency-cruiser once the workspace exists.

---

## 15. Changing a Decision

This document is the baseline record of the original stack. New and changed decisions are recorded as architecture decision records in [`../adr/`](../adr/README.md), using the template there. Do not change a major technology, schema layout, or security control without an accepted ADR.

Decisions refined since this baseline:

- Error model and catalog — [ADR 0002](../adr/0002-error-model-and-error-codes.md)
- Database roles and schema isolation (refines §3) — [ADR 0003](../adr/0003-database-roles-and-schema-isolation.md)
- Idempotency processing — [ADR 0004](../adr/0004-idempotency-processing.md)
- Outbox worker: database polling, not BullMQ (refines §13) — [ADR 0005](../adr/0005-outbox-worker-and-audit-hash-chain.md)
- Money arithmetic — [ADR 0006](../adr/0006-money-arithmetic.md)
- Concurrency control for ledger writes — [ADR 0007](../adr/0007-concurrency-control-for-ledger-writes.md)
- Runtime and dependency version baseline (Node 26, pnpm 12, NestJS 12, PostgreSQL 18) — [ADR 0008](../adr/0008-runtime-and-dependency-baseline.md)
- Zod contracts, Standard Schema validation, OpenAPI, and Scalar (supersedes §11) — [ADR 0009](../adr/0009-zod-contracts-and-openapi.md)
