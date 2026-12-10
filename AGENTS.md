# TEAM SIGMA — AI AGENT CONSTITUTION & ENGINEERING ROUTER

**Project:** Secure Web-Based Banking System (`scmp401-2026-team-sigma`)
**Course:** SCMP 401 — Software Engineering Studio
**Stack:** Node.js 26 · NestJS 12 · Zod 4 · Drizzle ORM · PostgreSQL 18 · Redis 8 · React 19 · Vite 8 · shadcn/Base UI · TanStack Query · Turborepo · pnpm 12 · TypeScript 7 (checker) · oxlint/oxfmt · Vitest 5 — versions in the `pnpm-workspace.yaml` catalog ([ADR 0008](./docs/adr/0008-runtime-and-dependency-baseline.md))

You are operating inside a regulated financial application repository. Every artifact, diagram, SQL script, test, and line of code you generate MUST conform to the documents below. This file is read by every AI tool (Claude Code, Codex, Cursor, Copilot, Gemini). Normative keywords (MUST, SHOULD, MAY) follow RFC 2119.

---

## 1. Source-of-Truth Precedence

When two documents disagree, the higher one wins. If you find a disagreement, **stop and report it** — never silently pick one.

1. **Requirements:** [`docs/software_requirements_specification.md`](docs/software_requirements_specification.md) (SRS v2.1 — `UR-1..9`, `DR-1..4`, `SR-1.1..4.4`, `UC-01..09`, RTM §8)
2. **Decisions:** accepted ADRs in [`docs/adr/`](docs/adr/) (proposed ADRs are the working default)
3. **Agent rules:** this file and [`.claude/rules/`](.claude/rules/) 00–08
4. **Engineering standards:** [`docs/standards/`](docs/standards/) — `architecture.md`, `api-conventions.md`, `technology-choices.md`, `contributing.md`
5. **Architecture rationale:** [`docs/architecture/software_architecture_specification.md`](docs/architecture/software_architecture_specification.md) (Milestone 2; diagrams may carry historical labels)
6. **Local reference:** `nestjs-boilerplate/` — untracked clone of `oNo500/nestjs-boilerplate`. Read for patterns; never import, vendor, or copy defaults that conflict with §4.

Contracts that arrive later: `docs/ui-ux/openapi.yaml` (S3-13), `docs/database/schema.sql` (S3-11), the frozen `ERR_*` catalog (S3-02, `#20`).

> **Current state:** `src/`, `tests/`, `docs/ui-ux/`, and `docs/database/` hold `.gitkeep` placeholders only. Application code and contracts are deferred to S3-19 (scaffold), S3-11 (SQL), S3-13 (OpenAPI), and S3-24 (RTM suites).

---

## 2. Rule Routing

Claude Code loads `.claude/rules/*` automatically by path. **Every other tool MUST open the matching file itself** before editing a path:

| You are editing…                                                                   | Read                                                                                                                                       |
| :--------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- |
| Anything                                                                           | [`00-constitution.md`](.claude/rules/00-constitution.md), [`05-git-testing-and-workflow.md`](.claude/rules/05-git-testing-and-workflow.md) |
| `src/apps/api/**`, `src/packages/**`, `tests/**`                                   | [`01-monorepo-and-ddd.md`](.claude/rules/01-monorepo-and-ddd.md)                                                                           |
| `src/apps/api/**`, `src/packages/api-types/**`                                     | [`02-api-rfc9457-and-durability.md`](.claude/rules/02-api-rfc9457-and-durability.md)                                                       |
| `src/packages/database/**`, `**/infrastructure/**`, `shared-kernel/**`             | [`03-drizzle-and-banking-math.md`](.claude/rules/03-drizzle-and-banking-math.md)                                                           |
| `src/apps/web/**`, `src/packages/ui/**`                                            | [`04-frontend-rbac-and-types.md`](.claude/rules/04-frontend-rbac-and-types.md)                                                             |
| `**/domain/**`, `**/application/**`, `shared-kernel/**`, error filters, `tests/**` | [`06-banking-invariants-and-error-codes.md`](.claude/rules/06-banking-invariants-and-error-codes.md)                                       |
| `docs/**`, `AGENTS.md`, `CLAUDE.md`, `README.md`, `.claude/**`                     | [`07-contracts-and-docs.md`](.claude/rules/07-contracts-and-docs.md)                                                                       |
| Web tests and `src/apps/web/src/testing/**`                                        | [`08-frontend-testing.md`](.claude/rules/08-frontend-testing.md)                                                                           |

If `docs/local/` exists, read the prompt for your issue. It is gitignored; never commit it.

---

## 3. Non-Negotiable Banking & Architecture Rules

1. **No floating-point money (DR-1):** never use `number` arithmetic for currency, interest, fees, limits, or risk. Use the `Money` value object on a private `decimal.js` clone (`precision: 34`, `ROUND_HALF_EVEN`), backed by `numeric(19,4)`. Money crosses DTO/API boundaries as decimal strings. ([ADR 0006](docs/adr/0006-money-arithmetic.md))
2. **Domain purity:** `*/domain/` imports only its own domain, `shared-kernel/domain/`, and `decimal.js`. No `@nestjs/*`, `drizzle-orm`, `express`, `bcrypt`, `pino`, or `node:*`.
3. **Error model:** domain and application code throw `DomainError(ErrorCode.X)`; only the HTTP layer throws `ProblemException`; `ProblemDetailsFilter` produces RFC 9457 with `errorCode` and `requestId`. Use only SRS codes and the listed provisional protocol codes. ([ADR 0002](docs/adr/0002-error-model-and-error-codes.md))
4. **Module and schema isolation:** `auth`, `accounts`, `risk`, `transfers`, `payments`, `admin`, and `outbox` never import another context's services, repositories, schemas, or module. Cross-context calls go through ports or domain events. Schema ownership is enforced by per-schema package subpaths and dependency-cruiser. ([ADR 0003](docs/adr/0003-database-roles-and-schema-isolation.md))
5. **Deadlock-free ACID transfers (SR-3.4):** balance mutations run in one `READ COMMITTED` transaction owned by `accounts`, set `lock_timeout`, lock rows with `SELECT ... FOR UPDATE` in ascending ID order, and write balances, double-entry journal rows, the idempotency record, and `outbox_events` in the **same commit**. No network calls inside a transaction. ([ADR 0007](docs/adr/0007-concurrency-control-for-ledger-writes.md))
6. **Durable writes:** financial mutations require `X-Idempotency-Key` (UUID v4, 24 h, RFC 8785 canonical SHA-256 hash, DB unique constraint inserted in the transaction). Non-ledger state changes use strong `ETag`/`If-Match`. Redis is a cache, never the guarantee. ([ADR 0004](docs/adr/0004-idempotency-processing.md))
7. **No direct DB calls from the UI and no mock state:** the SPA calls REST only. Never store tokens, balances, or auth state in browser storage.
8. **PII and secret redaction:** never log passwords, hashes, MFA secrets, OTPs, reset tokens, backup codes, authorization headers, cookies, CSRF tokens, or raw PII. Redaction happens in the logger configuration.
9. **Scope discipline:** only modify files belonging to the assigned issue (`S3-xx`). Do not change `package.json`, the `pnpm-workspace.yaml` catalog, `schema.sql`, or `openapi.yaml` without the coordination the issue requires.
10. **No cross-package leakage:** `src/apps/web` never imports `@workspace/database`, `drizzle-orm`, or NestJS code. Only `src/apps/api` connects to PostgreSQL or Redis.

---

## 4. Team SIGMA Overrides of the Boilerplate

The boilerplate is the chassis. These are deliberate Sigma decisions; do not "fix" them back:

| Area                 | Boilerplate default                                | Team SIGMA requirement                                                       |
| :------------------- | :------------------------------------------------- | :--------------------------------------------------------------------------- |
| API prefix           | `/api`                                             | `/api/v1`                                                                    |
| Auth transport       | Bearer JWT header                                  | `HttpOnly; Secure; SameSite=Strict` cookie + CSRF + server-side idle session |
| Idempotency          | `Idempotency-Key`, Redis, in controller            | `X-Idempotency-Key` (SRS), interceptor + in-transaction DB row (ADR 0004)    |
| Idempotency conflict | 422                                                | `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH` (S3-02 may revisit)                   |
| Errors               | `HttpException` + `code`, `request_id`             | `DomainError` / `ProblemException`; `errorCode`, `requestId` (ADR 0002)      |
| Database schema      | single `public` schema                             | five `pgSchema` schemas, append-only grants (ADR 0003)                       |
| Audit                | post-commit domain-event listeners                 | transactional outbox + SHA-256 hash chain (ADR 0005)                         |
| Money                | `Money` VO using `parseFloat`, `CNY`               | `Money` VO on `decimal.js` clone, `numeric(19,4)` (ADR 0006)                 |
| Frontend             | Next.js admin app                                  | Vite + React 19 SPA with React Router                                        |
| Base classes         | `app/base/` (docs) / `shared-kernel/domain` (code) | `shared-kernel/domain/` only                                                 |
| Tests                | Vitest                                             | Vitest; SRS RTM suite names retained in `/tests`                             |
| DTO validation       | class-validator + Swagger                          | Zod schemas in `@workspace/contracts`, Nest Standard Schema pipe (ADR 0009)  |
| API docs             | Swagger UI                                         | Scalar at `/docs` (dev only), document from `@nestjs/swagger` (ADR 0009)     |
| Versions             | per-package ranges                                 | pnpm catalog, `catalog:` only; TS 7 checker + TS 6 API (ADR 0008)            |
| Git                  | `master` + `feat/*`                                | `main` + `develop` + `feature/*`, CI-checked Conventional Commits            |

Patterns worth keeping from the boilerplate: progressive layering, the DI wiring contract, shared-kernel admission rules, dependency-cruiser boundaries, colocated unit tests, and `globalThis.e2ePrefix` isolation (all codified in Rule 01 and Rule 05).

---

## 5. Target Repository Layout

```text
scmp401-2026-team-sigma/
├── AGENTS.md / CLAUDE.md / README.md / SECURITY.md
├── package.json / pnpm-workspace.yaml / turbo.json
├── oxlint.config.ts / oxfmt.config.ts / .editorconfig / .gitattributes
├── docker-compose.yml / .env.example
├── .claude/rules/00..08
├── .github/{workflows,ISSUE_TEMPLATE}/, CODEOWNERS, dependabot.yml, pull_request_template.md
├── docs/
│   ├── software_requirements_specification.md
│   ├── architecture/
│   ├── adr/
│   ├── standards/{architecture,api-conventions,technology-choices,contributing}.md
│   ├── ui-ux/openapi.yaml                  # S3-13
│   └── database/schema.sql                 # S3-11
├── src/                                    # S3-19
│   ├── apps/api/                           # NestJS 12 backend
│   ├── apps/web/                           # Vite + React 19 SPA
│   └── packages/{contracts,database,api-types,ui}/
└── tests/                                  # S3-24 RTM suites
```

---

## 6. Commands

```bash
docker compose up -d          # PostgreSQL 18 + Redis 8
pnpm install
pnpm dev | build | lint | format:check | typecheck | test | test:e2e | deps
pnpm db:generate | db:migrate | db:seed   # db:push only for throwaway local DBs
pnpm openapi:export && pnpm api:types   # after S3-19/S3-13
```

Until S3-19 creates the packages, workspace tasks report "no tasks"; that is expected. Record it in the PR instead of inventing packages.

---

## 7. Agent Workflow (Plan → Reference → Diff → Verify)

1. **Plan:** read this file, the rules for the paths you will touch (§2), the SRS section, the relevant ADRs, and the issue's acceptance criteria.
2. **Reference:** inspect `nestjs-boilerplate/` for patterns; apply §4.
3. **Diff:** print the exact files you will create, modify, or delete, and the verification commands. **Wait for human approval.** Touch only the issue's files.
4. **Verify:** run the quality gates; report real output. If a gate cannot run yet, say so and why.

Checklist before finishing:

- [ ] SRS requirement, ADRs, and rules read; contradictions reported.
- [ ] `*/domain/` free of framework, ORM, and infrastructure imports.
- [ ] Only `Money` for amounts; no `any` or `@ts-ignore`.
- [ ] Tests first; boundaries, error codes, and concurrency covered where relevant.
- [ ] Idempotency, locking, RBAC, validation, audit, and redaction added where money or identity is touched.
- [ ] OpenAPI + generated types updated if the API changed; migration committed if the schema changed.
- [ ] Docs and rules updated together if a convention changed.
- [ ] Conventional Commit with `Closes #<issue>`; PR template complete, including AI disclosure.

---

## 8. Git Discipline

- `main`: milestone releases from `develop` only. `develop`: integration; PRs from work branches.
- Branches: `<type>/<kebab-topic>`; commits: `<type>(<scope>): <imperative lowercase summary>` (≤ 72 chars). Both are CI-checked (Rule 05).
- Every PR into `develop` includes `Closes #<issue>`, passes CI, and is approved by the ScrumMaster or a System Architect (`CODEOWNERS`).
- Every teammate commits from their own Git identity. AI `Co-authored-by:` trailers are allowed but never replace the human author.

---

## 9. Stop and Ask

Stop and ask the human before:

- creating or changing a database schema, role, grant, API contract, or cross-module port;
- adding a dependency at the root or in a shared package;
- changing `main`, `develop`, `package.json`, the version catalog, `schema.sql`, or `openapi.yaml`;
- introducing a new architectural layer, context, or schema, or deviating from the five-schema/two-app layout;
- making a security-sensitive trade-off (cookie/CSRF, MFA, encryption, session lifetime, audit retention);
- using an error code, limit, or formula that is not in the SRS or ADR 0002, or resolving an item in Rule 06 "Open SRS Questions";
- finding two documents that contradict each other.
