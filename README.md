# Team SIGMA — Secure Web-Based Banking System

**SCMP 401 — Software Engineering Studio**
Node.js 26 · NestJS 12 · Zod 4 · Drizzle ORM · PostgreSQL 18 · Redis 8 · React 19 · Vite 8 · TanStack Query · Turborepo · pnpm 12 · Vitest 5

A regulated banking prototype with fixed-point money, deadlock-free ACID transfers, idempotent financial mutations, cookie-based authentication, role-based access control, and a tamper-evident audit trail.

---

## Status

**Documentation and root-tooling baseline complete.** Empty placeholders now exist for `/src`, `/tests`, `/docs/ui-ux`, and `/docs/database`; the implementation is intentionally deferred to the issues below.

What exists today:

- SRS v2.1, Milestone 2 architecture, diagrams, and engineering standards.
- Root pnpm/Turborepo workspace configuration.
- oxlint/oxfmt quality tooling.
- Docker Compose for PostgreSQL 18 and Redis 8.
- A pnpm version catalog pinning the whole stack ([ADR 0008](docs/adr/0008-runtime-and-dependency-baseline.md)).
- CI (standards, conventions, quality, contract, E2E), CodeQL, Dependabot, PR and issue templates, `CODEOWNERS`.
- Architecture decision records in `docs/adr/`.
- Path-scoped AI rules in `.claude/rules/` (00–08).
- Empty `.gitkeep` placeholders for the application, tests, OpenAPI, and SQL directories.

What arrives next:

| Issue     | Artifact                                                      |
| :-------- | :------------------------------------------------------------ |
| **S3-02** | Frozen `ERR_*` catalog and HTTP status map                    |
| **S3-11** | `docs/database/schema.sql` and `seed.sql`                     |
| **S3-13** | `docs/ui-ux/openapi.yaml` and API specification               |
| **S3-19** | `src/apps/api`, `src/apps/web`, and `src/packages/*` scaffold |
| **S3-24** | `/tests` RTM and concurrency suites                           |

Until S3-19, `pnpm dev`, `pnpm test`, and the database scripts have no workspace packages to run. That is expected.

---

## Architecture at a Glance

```text
Browser (Vite + React 19)
   │  cookie-authenticated REST · shared Zod contracts · generated types
   ▼
NestJS API (/api/v1)
   │  guards: JWT · CSRF · RBAC · throttling · idempotency
   ▼
Application services ──► domain invariants (Money, limits, risk)
   │
   ▼
Drizzle repositories ──► PostgreSQL 18 (five schemas)
   │
   └──► outbox event ──► SHA-256 audit chain + notifications
```

Key decisions:

- **Modular Monolith + Hexagonal + opt-in DDD.** `accounts`, `risk`, `transfers`, and `payments` use full DDD; `auth`, `admin`, and `outbox` stay lean.
- **Five PostgreSQL schemas.** `auth_schema`, `accounts_schema`, `ledger_schema`, `risk_schema`, `audit_schema`; append-only journal and audit tables enforced by grants; module ownership enforced by dependency-cruiser ([ADR 0003](docs/adr/0003-database-roles-and-schema-isolation.md)).
- **Exact money.** `numeric(19,4)` in PostgreSQL, decimal strings across boundaries, a `Money` value object on a private `decimal.js` clone with `ROUND_HALF_EVEN` ([ADR 0006](docs/adr/0006-money-arithmetic.md)).
- **Durable writes.** `X-Idempotency-Key` recorded inside the financial transaction ([ADR 0004](docs/adr/0004-idempotency-processing.md)), `ETag`/`If-Match` for non-ledger state, ascending-ID `FOR UPDATE` with a lock timeout ([ADR 0007](docs/adr/0007-concurrency-control-for-ledger-writes.md)).
- **One schema per shape.** Zod schemas in `@workspace/contracts` validate requests in NestJS, drive React forms, and generate the OpenAPI document that Scalar renders ([ADR 0009](docs/adr/0009-zod-contracts-and-openapi.md)).
- **Uniform errors.** RFC 9457 `application/problem+json` with catalogued `ERR_*` codes and `requestId` ([ADR 0002](docs/adr/0002-error-model-and-error-codes.md)); S3-02 freezes the catalog.
- **No mock state.** The UI calls the API; tokens live in `HttpOnly` cookies, never `localStorage`.

See [`docs/standards/architecture.md`](docs/standards/architecture.md) for the full guide.

---

## Repository Layout

```text
scmp401-2026-team-sigma/
├── AGENTS.md / CLAUDE.md           # universal + Claude entry points
├── package.json                    # root scripts and tooling
├── pnpm-workspace.yaml             # workspace globs, pnpm settings, version catalog
├── turbo.json                      # build, lint, typecheck, test pipeline
├── docker-compose.yml              # PostgreSQL 18 + Redis 8
├── .env.example
├── .claude/rules/                  # path-scoped AI rules 00..08
├── .github/                        # CI, CodeQL, Dependabot, templates, CODEOWNERS
├── SECURITY.md
├── docs/
│   ├── software_requirements_specification.md
│   ├── architecture/
│   ├── adr/                        # architecture decision records
│   ├── standards/
│   │   ├── architecture.md
│   │   ├── api-conventions.md
│   │   ├── technology-choices.md
│   │   └── contributing.md
│   ├── ui-ux/                     # placeholder; openapi.yaml arrives in S3-13
│   └── database/                  # placeholder; schema.sql arrives in S3-11
├── src/                            # placeholder; scaffold in S3-19
└── tests/                          # placeholder; suites in S3-24
```

Local-only Claude execution prompts may live under `docs/local/`, which is gitignored and never committed.

`nestjs-boilerplate/` is an untracked local reference clone. Do not vendor or import it.

---

## Getting Started

### Prerequisites

- Node.js 26 LTS (`.nvmrc` = `26`)
- pnpm 12.28.0: `npm install -g pnpm@12.28.0` (Node 25+ no longer ships Corepack)
- Docker with Compose v2
- Git configured with your own identity

### Local setup

```bash
git clone <repo-url> scmp401-2026-team-sigma
cd scmp401-2026-team-sigma

docker compose up -d
cp .env.example .env
pnpm install
```

After `S3-11` and `S3-19`:

```bash
pnpm db:migrate
pnpm db:seed
pnpm dev
```

| Endpoint         | URL                                                 |
| :--------------- | :-------------------------------------------------- |
| API              | `http://localhost:3000/api/v1`                      |
| API reference    | `http://localhost:3000/docs` (Scalar, dev only)     |
| OpenAPI document | `/openapi.json`, `/openapi.yaml`                    |
| Web SPA          | `http://localhost:8080`                             |
| PostgreSQL       | `localhost:5432` (`sigma` / `sigma` / `sigma_bank`) |
| Redis            | `localhost:6379`                                    |

Never commit `.env`. It is gitignored.

---

## Quality Gates

```bash
pnpm lint          # oxlint
pnpm format:check  # oxfmt
pnpm typecheck     # TypeScript strict
pnpm test          # Vitest
pnpm deps          # dependency-cruiser (after S3-19)
```

Minimum coverage is **85%** across `*/domain/` and `*/application/`. CI runs the same gates.

---

## Documentation

| Document                                                                                                               | Purpose                                          |
| :--------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------- |
| [`AGENTS.md`](AGENTS.md)                                                                                               | Universal AI constitution and engineering router |
| [`CLAUDE.md`](CLAUDE.md)                                                                                               | Claude Code entry point                          |
| [`docs/software_requirements_specification.md`](docs/software_requirements_specification.md)                           | Requirements contract (SRS v2.1)                 |
| [`docs/architecture/software_architecture_specification.md`](docs/architecture/software_architecture_specification.md) | Milestone 2 architecture                         |
| [`docs/adr/`](docs/adr/)                                                                                               | Architecture decision records (binding)          |
| [`docs/standards/architecture.md`](docs/standards/architecture.md)                                                     | Implementation architecture and DDD              |
| [`docs/standards/api-conventions.md`](docs/standards/api-conventions.md)                                               | `/api/v1`, RFC 9457, idempotency, ETag, auth     |
| [`docs/standards/technology-choices.md`](docs/standards/technology-choices.md)                                         | ADR-style rationale                              |
| [`docs/standards/contributing.md`](docs/standards/contributing.md)                                                     | Setup, testing, git, troubleshooting             |
| [`.claude/rules/`](.claude/rules/)                                                                                     | Path-scoped rules for AI agents                  |
| [`SECURITY.md`](SECURITY.md)                                                                                           | Vulnerability reporting and secret handling      |

When documents disagree, the SRS wins, then accepted ADRs, then `AGENTS.md` and the rules, then the standards. See [Rule 00](.claude/rules/00-constitution.md).

---

## Security and Banking Invariants

- **DR-1** — exact fixed-point money; no floating-point arithmetic.
- **DR-2** — zero-sum double-entry conservation for all transfers and payments.
- **DR-3** — KYC before overdraft-enabled Current Accounts; AML flag at `>= $10,000`.
- **DR-4** — immutable, hash-chained audit retention for at least seven years.
- **SR-3.4** — transfers lock accounts in ascending ID order and honor idempotency.
- **SR-1.3 / SR-4.4** — password/MFA reset and freeze/unfreeze revoke sessions immediately.

All API failures are RFC 9457 `application/problem+json` with a canonical `ERR_*` code and `requestId`. Never log passwords, hashes, MFA secrets, OTPs, reset tokens, authorization headers, or cookies.

---

## Contributing

1. Branch from `develop`: `<type>/<scope>-<topic>`.
2. Follow Conventional Commits: `<type>(<scope>): <summary>` (CI checks it).
3. Open a PR into `develop` with `Closes #<issue>` and fill in the template.
4. Pass CI and get approval from the ScrumMaster or a System Architect (`CODEOWNERS`).

Full workflow: [`docs/standards/contributing.md`](docs/standards/contributing.md).

---

## License

Academic course project — SCMP 401, Software Engineering Studio. Not licensed for production banking use.
