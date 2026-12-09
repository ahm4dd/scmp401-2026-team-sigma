# TEAM SIGMA — AI AGENT CONSTITUTION & ENGINEERING ROUTER

**Project:** Secure Web-Based Banking System (`scmp401-2026-team-sigma`)
**Course:** SCMP 401 — Software Engineering Studio
**Stack:** NestJS 11 · Drizzle ORM · PostgreSQL 16 · Redis 7 · React 19 · Vite · shadcn/Base UI · TanStack Query · Zod · Turborepo · pnpm · oxlint/oxfmt · Vitest

You are operating inside a regulated financial application repository. Every artifact, diagram, SQL script, test, and line of code you generate MUST conform to the baseline specifications and standards below.

---

## 1. Authoritative Reference Documents (Read Before Acting)

1. **Requirements contract:** `/docs/software_requirements_specification.md` (SRS v2.1 — `UR-1..9`, `DR-1..4`, `SR-1.1..4.4`)
2. **System architecture:** `/docs/architecture/software_architecture_specification.md` (Modular Monolith + Hexagonal + Outbox EDA)
3. **API & DB contracts:** `/docs/ui-ux/openapi.yaml` and `/docs/database/schema.sql` (directory placeholders in `S3-01`; OpenAPI authored in `S3-13`; SQL authored in `S3-11`)
4. **Engineering standards (MANDATORY):**
   - `/docs/standards/architecture.md` — monorepo, opt-in DDD, module boundaries
   - `/docs/standards/api-conventions.md` — `/api/v1`, RFC 9457, idempotency, ETag, auth, OpenAPI
   - `/docs/standards/technology-choices.md` — Drizzle, Vite, Base UI, Turbo, oxlint, Vitest rationale
   - `/docs/standards/contributing.md` — setup, testing, git, PRs, troubleshooting
5. **Directional agent rules (auto-loaded by path):** `/.claude/rules/00-constitution.md` through `06-banking-invariants-and-error-codes.md`
6. **Local code reference:** `/nestjs-boilerplate/` — the `oNo500/nestjs-boilerplate` clone. It is a **local, untracked reference**, not a dependency. Never copy its defaults blindly; Team SIGMA overrides them where the SRS or this file says so.

> **Current state:** `/src/`, `/tests/`, `/docs/ui-ux/`, and `/docs/database/` contain empty `.gitkeep` placeholders only. Application code and contracts are intentionally deferred to `S3-19` (scaffold), `S3-11` (SQL), `S3-13` (OpenAPI), and `S3-24` (RTM suites). The repository currently contains requirements, architecture diagrams, standards, and root tooling. When scaffolding `src/apps/*` and `src/packages/*`, mirror the boilerplate's physical package boundaries and DDD patterns, but apply the Sigma overrides in Section 3.

---

## 2. Non-Negotiable Banking & Architecture Rules (NEVER VIOLATE)

1. **No floating-point money (`DR-1`):** Never use native JavaScript `number` arithmetic for currency, interest, or risk. Use `decimal.js` with `ROUND_HALF_EVEN`, backed by Drizzle `numeric(..., { precision: 19, scale: 4 })`. Money crosses DTO/domain boundaries as decimal strings.
2. **Domain purity:** Files under `*/domain/` MUST NOT import `@nestjs/*`, `drizzle-orm`, `express`, `bcrypt`, `pino`, or infrastructure packages. Domain logic depends only on pure TypeScript, `decimal.js`, and the domain model.
3. **Strict module and schema isolation:** `auth`, `accounts`, `risk`, `transfers`, `payments`, `admin`, and `outbox` MUST NOT query another module's PostgreSQL schema or repository directly. Cross-module calls go through exported ports or domain events.
4. **Deadlock-free ACID transfers (`SR-3.4`):** Every balance-mutating transaction runs inside `db.transaction()`, acquires `SELECT ... FOR UPDATE` locks in **ascending account ID order**, honors `X-Idempotency-Key`, and writes double-entry ledger rows plus `outbox_events` in the **same commit**.
5. **Durable writes:** Financial mutations require `X-Idempotency-Key` (UUID v4, 24h window, SHA-256 payload hash, DB unique constraint). Non-ledger state changes (freeze/unfreeze, profile) use `ETag`/`If-Match` optimistic locking. A Redis cache is an optimization, never the only idempotency guarantee.
6. **No direct DB calls from the UI and no mock state:** The React app calls REST endpoints only. Never store fake balances, session tokens, or auth state in `localStorage`.
7. **Uniform errors:** Never invent ad-hoc error strings. The SRS is authoritative for business error conditions; `S3-02` (`#20`) owns the frozen canonical `ERR_*` catalog. Until that issue closes, throw a `ProblemException` using only SRS-defined codes and do not add local variants. All API errors are RFC 9457 `application/problem+json` with `errorCode` and `requestId`.
8. **PII and secret redaction:** Never log passwords, password hashes, MFA secrets, OTPs, reset tokens, authorization headers, cookies, or raw PII. Use the structured logger's redaction list.
9. **Branch and file boundary protection:** Never push directly to `main` or `develop`. Only modify files belonging to the assigned GitHub issue (`S3-xx`). Do not change `package.json`, `schema.sql`, or `openapi.yaml` without the coordination required by the issue.
10. **No cross-package leakage:** `src/apps/web` must never import `@workspace/database` or NestJS code. Only `src/apps/api` connects to PostgreSQL or Redis. Use `@workspace/api-types` for frontend contracts and `@workspace/ui` for shared components.

---

## 3. Team SIGMA Overrides of the Boilerplate

The reference boilerplate is the chassis, but these are deliberate Sigma decisions. Do not "fix" them back to boilerplate defaults:

| Area                 | Boilerplate default                | Team SIGMA requirement                                       |
| :------------------- | :--------------------------------- | :----------------------------------------------------------- |
| API prefix           | `/api`                             | `/api/v1`                                                    |
| Auth transport       | Bearer JWT header                  | `HttpOnly; Secure; SameSite=Strict` cookie + CSRF protection |
| Idempotency          | `Idempotency-Key`, Redis           | `X-Idempotency-Key`, DB unique constraint + Redis cache      |
| Idempotency conflict | 422                                | `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`                       |
| Error extension      | `code`, `request_id`               | `errorCode`, `requestId`                                     |
| Database schema      | single `public` schema             | five `pgSchema` schemas + schema-scoped roles                |
| Audit                | post-commit domain-event listeners | transactional outbox + SHA-256 hash-chained audit            |
| Frontend             | Next.js admin app                  | Vite + React 19 SPA with React Router                        |
| Tests                | Vitest                             | Vitest (Sigma standard; RTM suite names retained)            |
| DTO validation       | class-validator + Swagger          | class-validator + Swagger; Zod for frontend forms and env    |
| Money                | generic numeric                    | `numeric(19,4)` + `Money` + banker's rounding                |
| Git                  | `master` + `feat/*`                | `main` + `develop` + `feature/*`                             |

---

## 4. Target Repository Layout

```text
scmp401-2026-team-sigma/
├── AGENTS.md
├── CLAUDE.md
├── package.json / pnpm-workspace.yaml / turbo.json
├── oxlint.config.ts / oxfmt.config.ts
├── docker-compose.yml / .env.example
├── .claude/rules/00..06
├── .github/workflows/ci.yml
├── docs/
│   ├── software_requirements_specification.md
│   ├── architecture/
│   ├── standards/{architecture,api-conventions,technology-choices,contributing}.md
│   ├── ui-ux/openapi.yaml                  # S3-13
│   └── database/schema.sql                 # S3-11
├── src/                                    # empty placeholder; scaffold in S3-19
│   ├── apps/api/                           # NestJS 11 backend
│   ├── apps/web/                           # Vite + React 19 SPA
│   └── packages/{database,api-types,ui}/
└── tests/                                  # empty placeholder; suites in S3-24
```

Local-only Claude execution prompts may live under `docs/local/`, which is gitignored and never part of the committed repository tree.

---

## 5. Commands

```bash
# Infrastructure
docker compose up -d

# Root workspace (after S3-19 creates the packages)
pnpm install
pnpm dev
pnpm build
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm deps

# Database and API types (after S3-11 / S3-13)
pnpm db:generate
pnpm db:migrate
pnpm db:push
pnpm db:seed
pnpm api:types
```

Until `S3-19` initializes the workspace, `pnpm install` installs only the root tooling. Every workspace task is expected to become active after `S3-19`.

---

## 6. Agent Execution Checklist (Before Finishing Any Task)

- [ ] Read the relevant SRS section, architecture spec, standard, and path-scoped `.claude/rules/*` file.
- [ ] Listed the exact files to create/modify and confirmed none belong to another teammate's issue.
- [ ] Kept `*/domain/` free of framework, ORM, and infrastructure imports.
- [ ] Used only `decimal.js`/`Money` for monetary values and no `any`/`@ts-ignore`.
- [ ] Added/updated Vitest unit, integration, or concurrency tests.
- [ ] Added idempotency, locking, RBAC, validation, audit, and PII redaction where the change touches money or identity.
- [ ] Ran `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test`, and (after `S3-19`) `pnpm deps` with zero errors, or recorded why the workspace is not yet initialized.
- [ ] Used a Conventional Commit message with `Closes #<issue>`.

---

## 7. Git Discipline

- `main`: production-ready milestone releases only; PRs arrive from `develop`.
- `develop`: integration branch; PRs arrive from `feature/*`, `fix/*`, `docs/*`, `test/*`, or `chore/*`.
- Branch names: `<type>/<short-kebab-topic>`.
- Commit grammar: `<type>(<scope>): <imperative lowercase summary>` (max 72 chars, no trailing period).
- Every PR into `develop` must include `Closes #<issue>`, pass CI, and receive approval from the ScrumMaster or a System Architect.
- Every teammate commits from their own Git identity, even when assisted by an AI agent.

---

## 8. Stop and Ask

Stop and ask the human before:

- Creating or changing a database schema, API contract, or cross-module port.
- Adding a new third-party dependency at the root or in a shared package.
- Changing `main`, `develop`, `package.json`, `schema.sql`, or `openapi.yaml`.
- Introducing a new architectural layer or deviating from the five-schema/two-app layout.
- Making a security-sensitive trade-off (cookie/CSRF, MFA, encryption, audit retention).
