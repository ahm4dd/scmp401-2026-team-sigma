# Contributing, Setup, Testing & Git Workflow

**Team SIGMA — SCMP 401**
_Adapted from `oNo500/nestjs-boilerplate`'s contributor guide and the Team SIGMA SRS._

This is the practical runbook for humans and AI agents. Architecture rules live in [`architecture.md`](./architecture.md); HTTP rules live in [`api-conventions.md`](./api-conventions.md). This file covers how to set up, change, verify, and merge code.

---

## 1. Current Repository State

The workspace and frozen contracts are initialized (`S3-02`, `S3-11`, `S3-13`, `S3-19`). The repository currently contains:

- requirements, architecture diagrams, accepted ADRs `0001`–`0013`, and engineering standards;
- frozen API contracts (`docs/ui-ux/{api_contract.md,error_catalog.md,api_specification.md,openapi.yaml}`);
- five-schema PostgreSQL 18 DDL and seeds (`docs/database/{schema.sql,seed.sql}`, ERDs) backed by Drizzle migrations `0000`–`0014` in `src/packages/database/drizzle/`;
- the pnpm/Turborepo workspace under `src/` (`apps/api`, `apps/web`, `packages/{contracts,database,api-types,ui}`);
- root pnpm/Turborepo/oxlint/oxfmt tooling, `.editorconfig`, `.gitattributes`;
- CI, CodeQL, Dependabot, `CODEOWNERS`, PR and issue templates;
- Docker Compose for PostgreSQL 18 and Redis 8;
- the version catalog in `pnpm-workspace.yaml` ([ADR 0008](../adr/0008-runtime-and-dependency-baseline.md));
- the local, untracked `nestjs-boilerplate/` reference clone.

`tests/` is the private `@workspace/rtm-tests` package with the ten SRS RTM and concurrency suites (**`S3-24`**), run by `pnpm --filter api test:e2e`.

Common local checks:

```bash
docker compose up -d
pnpm install
pnpm agents:check         # verifies tool-neutral agent config (ADR 0010)
pnpm lint                 # oxlint across workspace
pnpm format:check         # workspace oxfmt check
pnpm exec oxfmt --check . # formats docs and root config (what CI's standards job runs)
pnpm typecheck            # TypeScript strict check
pnpm test                 # Vitest unit suites
pnpm deps                 # dependency-cruiser boundary checks
```

The SRS and the architecture specification are excluded from automatic formatting (`oxfmt.config.ts`) so their graded diffs stay reviewable.

---

## 2. Prerequisites

- **Node.js 26 LTS** (see `.nvmrc`; `engines` rejects other majors)
- **pnpm 12.28.0** (see `packageManager` in `package.json`)
- **Docker** with Compose v2
- **Git** with your own name and email configured
- No global PostgreSQL or Redis required; use Docker Compose

```bash
node --version    # v26.x
pnpm --version    # 12.28.x
docker --version
docker compose version
```

Install pnpm with npm. Node 25+ no longer ships Corepack, so `corepack enable` does not work on Node 26:

```bash
npm install -g pnpm@12.28.0
```

pnpm settings live in `pnpm-workspace.yaml`, not `.npmrc` or the `pnpm` field of `package.json`. New dependencies are added to the catalog there and referenced as `"<name>": "catalog:"`. Packages published less than 24 hours ago are not installed (`minimumReleaseAge`), and a dependency that needs an install script must be listed under `allowBuilds`.

If you used PostgreSQL 16 locally before, its old Compose volume is no longer mounted; remove it with `docker volume rm scmp401-2026-team-sigma_postgres_data`.

---

## 3. First-Time Setup

```bash
# 1. Clone and enter the repository
git clone <repo-url> scmp401-2026-team-sigma
cd scmp401-2026-team-sigma

# 2. Start infrastructure
docker compose up -d

# 3. Copy environment variables
cp .env.example .env

# 4. Install root/workspace dependencies
pnpm install

# 5. Provision the database login roles (once per database; idempotent),
#    then migrate and seed as the migrator role. Export the .env values first.
set -a && . ./.env && set +a
pnpm --filter @workspace/database db:bootstrap
pnpm db:migrate
pnpm db:seed

# 6. Run the apps
pnpm dev
```

Expected local endpoints:

| Service          | URL                                                           |
| :--------------- | :------------------------------------------------------------ |
| API              | `http://localhost:3000/api/v1`                                |
| API reference    | `http://localhost:3000/docs` (Scalar, dev only)               |
| OpenAPI document | `/openapi.json`, `/openapi.yaml`                              |
| Web SPA          | `http://localhost:8080`                                       |
| PostgreSQL       | `localhost:5432` / `sigma_bank` (login roles: `.env.example`) |
| Redis            | `localhost:6379`                                              |

**Never commit `.env`.** It is ignored. Use `.env.example` as the documented template.

### Seeded demo accounts

The seed must create:

- **Low-Risk Alice** — Current Account with `$500` overdraft;
- **High-Risk Bob** — Trust Score 42 (High tier): Savings Account only, `$100` minimum balance, `$0` overdraft (SR-2.1 rejects Current Accounts for this tier);
- **Admin Auditor** — `ADMIN_AUDITOR` role for reporting, account freeze, and user unlock; never unfreeze ([ADR 0013](../adr/0013-separation-of-duties-admin-auditor.md));
- **Bank Staff** — `BANK_STAFF` role for freeze, unfreeze, unlock, and reporting.

Do not invent production-like credentials in documentation. The seed script prints the local-only values.

---

## 4. Repository Layout

```text
scmp401-2026-team-sigma/
├── AGENTS.md                       # entry point for every AI tool
├── CLAUDE.md / opencode.json / .gemini/ / .geminiignore   # generated
├── package.json / pnpm-workspace.yaml / turbo.json
├── docker-compose.yml / .env.example
├── .agents/                        # AI rules, skills, ignore list
├── .github/workflows/ci.yml
├── docs/
│   ├── software_requirements_specification.md
│   ├── architecture/
│   ├── standards/
│   ├── ui-ux/                      # api_contract.md, error_catalog.md, api_specification.md, openapi.yaml
│   └── database/                   # schema.sql, seed.sql, ERDs
├── src/
│   ├── apps/api/
│   ├── apps/web/
│   └── packages/{contracts,database,api-types,ui}/
├── tests/                          # @workspace/rtm-tests: SRS RTM + concurrency suites (S3-24)
└── nestjs-boilerplate/             # local reference only; gitignored
```

---

## 5. Common Commands

```bash
# Infrastructure
docker compose up -d
docker compose down
docker compose logs -f postgres

# Workspace
pnpm install
pnpm dev
pnpm build
pnpm lint
pnpm lint:fix
pnpm format
pnpm format:check
pnpm typecheck
pnpm test
pnpm test:e2e
pnpm deps

# Database
pnpm --filter @workspace/database db:bootstrap   # login roles; superuser DATABASE_ADMIN_URL
pnpm db:generate
pnpm db:migrate
pnpm db:push       # throwaway local databases only; CI and shared DBs use db:migrate
pnpm db:seed

# API types
pnpm api:types
```

Task-specific equivalents:

```bash
pnpm --filter api test
pnpm --filter @workspace/database db:generate
pnpm --filter @workspace/api-types api:gen
```

---

## 6. Development Workflows

### 6.1 Add or change an API module

1. Read the SRS requirement and the relevant rule.
2. Decide whether the context needs full DDD (see [`architecture.md`](./architecture.md) §3.2).
3. Create only the layers the context needs.
4. Add or extend the Zod request/response schemas in `@workspace/contracts`, bind them in the controller (`@Body({ schema })`, `@ApiResponse({ standardSchema })`), and add `@ApiOperation`.
5. Throw `DomainError` with an existing code from ADR 0002 for new business failure paths (`ProblemException` only for HTTP-protocol failures in `app/`/`presentation/`).
6. Add unit tests for domain/application logic and an E2E test for the route.
7. Re-export OpenAPI (`pnpm openapi:export`) and regenerate `@workspace/api-types` if the contract changed.

Controllers must stay thin: guards, decorators, one use-case call, response mapping. No business rules.

### 6.2 Change the database schema

1. Update the Drizzle schema in `src/packages/database/src/schemas/`.
2. Run `pnpm db:generate`; review the generated SQL.
3. Run `pnpm db:migrate` against local PostgreSQL (it connects as `sigma_migrator_login`). Grant any `INSERT`, column-level `UPDATE`, or `DELETE` a new table needs in the same change: new tables get only `SELECT` for `sigma_app` by default.
4. Update seeds if needed.
5. Export the human-readable DDL to `docs/database/schema.sql` when the issue requires it.
6. Add or update repository E2E tests.

Never hand-edit a generated migration. Never query another module's schema directly.

### 6.3 Sync API types

```bash
# After changing contract schemas or controllers
pnpm openapi:export
pnpm api:types
```

If the generated types differ, commit both the OpenAPI document and the generated package output. Do not hand-edit `@workspace/api-types`.

### 6.4 Add a web feature

1. Create `src/apps/web/src/features/<feature>/`.
2. Build forms on the contract schemas from `@workspace/contracts` (`zodResolver`); extend them only for UI-only fields.
3. Add TanStack Query hooks using `@workspace/api-types`.
4. Add the route in `app/` and the path in `config/app-paths.ts`.
5. Wrap staff/admin controls in `<RoleGate>`.
6. Add Testing Library tests and MSW handlers.
7. Attach `X-Idempotency-Key` to financial mutations; disable submit while pending.

No mock balances, no token storage, no direct database access.

### 6.5 Add a UI primitive

```bash
pnpm --dir src/packages/ui dlx shadcn@latest add <component>
```

- Components live in `src/packages/ui/src/components/`.
- Base UI uses the `render` prop, not Radix's `asChild`.
- Preserve accessibility behavior; do not strip focus management.
- Add a component test for keyboard interaction when behavior changes.

### 6.6 Add a canonical error code

The canonical 41-code `ERR_*` catalog is frozen by **S3-02 (`#20`)** and **`#107`** in [`docs/ui-ux/error_catalog.md`](../ui-ux/error_catalog.md) and [ADR 0002](../adr/0002-error-model-and-error-codes.md). New codes require issue-level approval and synchronized updates across all contract artifacts.

1. Confirm the condition is not already covered by the SRS codes or the provisional protocol codes in [ADR 0002](../adr/0002-error-model-and-error-codes.md).
2. Record the proposal on `#20`. Do not add it locally.
3. Once approved, add it to `shared-kernel/domain/errors/error-code.ts` with its HTTP status.
4. Throw `DomainError` (business rule) or `ProblemException` (HTTP protocol) as appropriate.
5. Add a test asserting the code and status.
6. Document it in OpenAPI for every route that can return it.
7. Update ADR 0002's lists and Rule 06 in the same PR.

No ad-hoc strings in controllers or services.

---

## 7. Testing

### 7.1 Test layers

| Layer                     | Location                                   | Tool                                 | Notes                                           |
| :------------------------ | :----------------------------------------- | :----------------------------------- | :---------------------------------------------- |
| Domain/application unit   | Colocated `*.spec.ts`                      | Vitest                               | Instantiate domain objects directly; mock ports |
| Controller/repository E2E | `src/apps/api/src/__tests__/*.e2e-spec.ts` | Vitest + Supertest + real PostgreSQL | No mocked DB for ledger tests                   |
| SRS RTM / concurrency     | `/tests/<SuiteName>.spec.ts`               | Vitest + real PostgreSQL/Redis       | Names map 1:1 to SRS §8                         |
| Web integration/unit      | Colocated `*.test.ts(x)`                   | Vitest + Testing Library + MSW       | See Rule 08                                     |
| Browser critical journeys | `src/apps/web/e2e/*.spec.ts`               | Playwright (Chromium) + real stack   | Seeded database; see §7.4                       |

`src/apps/api/vitest.e2e.config.mts` must include `../../../tests/**/*.spec.ts` (three levels up from `src/apps/api` is the repository root), so `pnpm --filter api test:e2e` executes the RTM suites. They require a migrated PostgreSQL and Redis (`REDIS_URL`). The app under test and the suites' assertion pool both connect as the app login role (`DATABASE_URL` is never the superuser or migrator; [ADR 0003](../adr/0003-database-roles-and-schema-isolation.md)). The migrator login (`MIGRATOR_DATABASE_URL`) is used only to apply the idempotent `seed.sql` baseline, as the existing e2e specs do, and for one commented time-travel fixture (ageing a reset token) that the app role cannot write; it is never used for assertions or for the app. E2E data is isolated with random IDs and `globalThis.e2ePrefix`, never deleted as the app; keep `vitest.config.mts` unit tests database-free and give it 85% coverage thresholds on `domain/` and `application/`.

### 7.2 Mandatory RTM suites

Keep these names:

1. `AuthenticationLogic.spec.ts`
2. `AccountCreationAndRisk.spec.ts`
3. `BalanceInquiry.spec.ts`
4. `DepositAtomic.spec.ts`
5. `WithdrawalAtomic.spec.ts`
6. `TransferAtomic.spec.ts`
7. `PaymentGatewayAtomic.spec.ts`
8. `CredentialRecovery.spec.ts`
9. `AdminRiskReporting.spec.ts`
10. `SecurityAndResilience.spec.ts`

The concurrency proof is non-negotiable: two simultaneous `$400` withdrawals against a `$200` balance with a `$500` overdraft must produce exactly one `201`, one `422`, and a final balance of `-$200.0000`.

### 7.3 Test rules

- Arrange → Act → Assert.
- No `test.skip`, no hard-coded sleeps.
- Use deterministic polling or call the outbox worker method directly.
- Domain math needs boundary cases: `$500.00` vs `$500.01`, `$100.00` vs `$99.99`, `$2,500.00` vs `$2,500.01`.
- Minimum **85%** line/branch coverage across `*/domain/` and `*/application/`.

### 7.4 Browser E2E (Playwright)

`src/apps/web/e2e/` drives the Rule 08 critical journeys in Chromium against the real API, PostgreSQL, and Redis: one exception path for each use case `UC-01`…`UC-10`, plus sign-in with MFA, a transfer, a payment receipt, and the admin reports. Each failure is checked on the wire (RFC 9457 `errorCode`, body `requestId` equal to `X-Request-Id`) and in the `role="alert"` banner.

With the database migrated and seeded and the `.env` values exported (§3, step 5):

```bash
pnpm --filter web exec playwright install chromium   # once per Playwright version
RATE_LIMIT_AUTH_MAX=50 RATE_LIMIT_DEFAULT_MAX=1000 pnpm --filter web test:browser
```

On a bare Linux host Chromium also needs its system libraries: install them with `pnpm --filter web exec playwright install --with-deps chromium` (uses `sudo`), or from your distribution's packages.

- Keep `MFA_ENCRYPTION_KEY` and `BACKUP_CODE_PEPPER` at their `.env.example` values. The seeded MFA ciphertexts and backup-code HMACs are bound to them; any other key turns every MFA check into `500 ERR_INTERNAL`.
- Start from a freshly seeded database. Balance assertions are relative, so a re-run passes, but only a re-seed restores the personas.
- Auth routes allow 5 requests/min and other routes 100/min by default, and one client IP runs every persona. The run needs `RATE_LIMIT_AUTH_MAX` and `RATE_LIMIT_DEFAULT_MAX` raised (non-production only); `playwright.config.ts` passes `50` and `1000` to the API it starts.
- `playwright.config.ts` builds and starts the API (`:3000`) and the SPA (`:8080`); under `CI` it only starts them, because the job builds first. Locally it reuses servers already running there (`pnpm dev`); that API then needs the raised limits too.
- Tests run serially (`workers: 1`): they share one seeded database, and a TOTP code is single-use per 30 s step, so a sign-in may wait for the next step.
- CI's `web-e2e` job runs the suite on a freshly seeded database and uploads the report and traces when it fails.

---

## 8. Quality Gates

Run before every PR:

```bash
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
```

Also run:

```bash
pnpm deps        # dependency-cruiser boundary rules
pnpm test:e2e    # when the change touches HTTP, DB, or auth
```

CI runs the same commands, plus checks that do not need a local run:

| CI job        | What it enforces                                                                                                      |
| :------------ | :-------------------------------------------------------------------------------------------------------------------- |
| `standards`   | Valid JSON/Compose, `pnpm agents:check`, `oxfmt --check .` (docs included), `pnpm audit` with no critical advisories  |
| `conventions` | Branch name, PR title, every commit subject, `Closes #<issue>` in the PR body, linked issue assigned to the PR author |
| `quality`     | Lint, format, typecheck, dependency-cruiser, build, unit tests with coverage thresholds                               |
| `contract`    | Re-exported `openapi.yaml` and regenerated `@workspace/api-types` match what is committed                             |
| `e2e`         | `db:bootstrap` and `db:migrate` (migrator role), then `test:e2e` including the RTM suites as the app login role       |
| `web-e2e`     | `db:bootstrap`, `db:migrate`, `db:seed`, then the Playwright browser journeys (§7.4) on the built API and SPA         |
| CodeQL        | Static analysis (SAST) for JavaScript/TypeScript                                                                      |

A red pipeline blocks merge.

---

## 9. Git Workflow

### Branches

- `main` — milestone releases only; protected.
- `develop` — integration; protected.
- Work branches: `<type>/<kebab-topic>` with `<type>` in `feature`, `fix`, `docs`, `test`, `chore`, `ci`, `refactor`, `perf`. Prefer `<type>/<scope>-<topic>`.

Never push directly to `main` or `develop`. `develop` is the GitHub default branch.

### Issues and the project board

Every issue moves through the board's Status field ([ADR 0011](../adr/0011-issue-lifecycle-and-board-automation.md)):

**Backlog → Ready → In Progress → In Review (PR) → Done**

```bash
gh auth refresh -s project   # once: lets the helper update the board
pnpm issue:check 42          # who owns #42 and its status; fails if someone else has it
pnpm issue:start 42          # claim it: assign you, set In Progress, create its branch from develop
```

- Check before you start. If an issue is assigned to someone else, or is already In Progress or In Review, ask its owner or the ScrumMaster instead of starting it.
- One issue In Progress per person. `issue:start` refuses a second one.
- Opening a PR with `Closes #42` moves the issue to In Review. Merging it into `develop` closes the issue and moves it to Done.
- To hand an issue back, unassign yourself, set it to Ready, and comment on what is done.
- CI fails a PR whose linked issue is not assigned to the PR author.

Board automations (project ⋯ → Workflows; maintainers): "Item added to project" → Backlog, "Pull request linked to issue" → In Review (PR), "Item closed" → Done, "Pull request merged" → Done, "Auto-add to project" for this repository.

Repository settings (maintainers): protect `main` and `develop` with "require a pull request", "require review from Code Owners", "require status checks" (`standards`, `conventions`, `quality`, `e2e`, CodeQL), "require branches to be up to date", and "block force pushes".

### Commits

```text
<type>(<scope>): <imperative lowercase summary>
```

- Types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`, `perf`, `style`, `build`, `revert`.
- Scopes (required): `auth`, `accounts`, `risk`, `transfers`, `payments`, `admin`, `outbox`, `database`, `api-types`, `ui`, `web`, `standards`, `srs`, `arch`, `tests`, `release`, `repo`, `deps`.
- Max 72 characters, lowercase after the colon, no trailing period. CI rejects non-conforming subjects.
- Body explains **why**, formulas/constraints, and affected files.
- Footer: `Closes #<issue>`. `Co-authored-by:` is for human teammates only. AI co-author trailers and "Generated with" lines are forbidden, and CI rejects them; disclose AI assistance in the PR template instead. Claude Code's trailer is already off through `attribution.commit` in the generated `.claude/settings.json`; turn off the equivalent default in any other tool you use.

Each teammate commits from their own Git identity, even when an AI agent assisted.

### Pull requests

Every PR into `develop` must:

- link the issue with `Closes #<issue>`, and be opened by the person the issue is assigned to;
- list the SRS requirement and RTM suite;
- pass CI;
- include screenshots for UI changes;
- receive approval from the ScrumMaster or a System Architect.

PRs into `main` come from `develop` only.

---

## 10. Agent Workflow

Use the four gates:

1. **Plan** — run `pnpm issue:check <n>` and stop if someone else owns the issue; read `AGENTS.md` and every rule it imports, the SRS section, the relevant ADRs and rules, and the issue; claim it with `pnpm issue:start <n>`.
2. **Reference** — inspect `nestjs-boilerplate/` for patterns, but apply the Sigma overrides.
3. **Diff** — list exact files and wait for approval; touch only the assigned issue's files.
4. **Verify** — run the quality gates and report the real results.

Claude Code, Codex, Gemini CLI, and OpenCode load the same rules from `.agents/rules/` (see `AGENTS.md` §2 and [ADR 0010](../adr/0010-tool-neutral-agent-instructions.md)). To change agent behaviour:

- Edit a rule, a skill (`.agents/skills/<name>/SKILL.md`), or the no-read list (`.agents/ignore`).
- Run `pnpm agents:sync` to regenerate `CLAUDE.md`, `opencode.json`, `.gemini/settings.json`, `.geminiignore`, `.claude/settings.json`, and `.claude/skills/`.
- Commit the source and the generated files together. CI runs `pnpm agents:check` and fails on any difference.

Personal settings go in gitignored files (`.claude/settings.local.json`, `CLAUDE.local.md`). Never create `AGENTS.override.md`: Codex reads it instead of `AGENTS.md`.

Boundary enforcement is mechanical:

- `oxlint` catches style issues, `drizzle/enforce-*-with-where`, and test-quality rules.
- `dependency-cruiser` enforces layer direction, domain purity (`decimal.js` only), cross-context isolation, schema ownership, and web/backend separation. Its rules match resolved paths (`preserveSymlinks`, no `includeOnly`). Each rule has a deliberate-violation fixture in `src/apps/<app>/dependency-fixtures/`, and both `pnpm deps` and `pnpm test` fail if a rule stops matching it; add a fixture with every new rule.
- CI enforces formatting, commit conventions, coverage, contract drift, and migrations.
- Code review catches what tools cannot: business-rule placement, error-code choice, and test quality.

---

## 11. Troubleshooting

| Symptom                                                   | Fix                                                                                                      |
| :-------------------------------------------------------- | :------------------------------------------------------------------------------------------------------- |
| `pnpm` not found                                          | `npm install -g pnpm@12.28.0` (Corepack is not bundled with Node 26)                                     |
| `ERR_PNPM_UNSUPPORTED_ENGINE`                             | Switch to Node 26 (`nvm use` reads `.nvmrc`)                                                             |
| Install fails: package "is too new" / `minimumReleaseAge` | Wait 24 h for the release to age, or pin the previous version in the catalog                             |
| Install fails: build script not allowed                   | Add the package to `allowBuilds` in `pnpm-workspace.yaml` (`true` only if it truly needs to build)       |
| `docker compose up` port conflict                         | Stop the local PostgreSQL/Redis using ports 5432/6379, or change the host port mapping                   |
| `ECONNREFUSED 5432`                                       | `docker compose ps`; wait for the PostgreSQL health check                                                |
| API refuses to start: session `violates ADR 0003`         | `DATABASE_URL` must use `sigma_app_login`; run `db:bootstrap`, then migrate as `MIGRATOR_DATABASE_URL`   |
| `password authentication failed for user "sigma_*_login"` | Rerun `pnpm --filter @workspace/database db:bootstrap` with the same `.env` (it resets the passwords)    |
| `428 ERR_PRECONDITION_REQUIRED`                           | Send `If-Match` from the latest `GET`                                                                    |
| `412 ERR_PRECONDITION_FAILED`                             | Refresh the resource; the version is stale                                                               |
| `409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`                    | Use a new `X-Idempotency-Key` for a different payload                                                    |
| `409 ERR_CONCURRENT_TX_CONFLICT`                          | Expected under stress; retry with the same idempotency key                                               |
| API types out of sync                                     | Regenerate OpenAPI, then `pnpm --filter @workspace/api-types api:gen`                                    |
| `domain/` import lint error                               | Move the infrastructure call behind a port                                                               |
| Migration drift                                           | Reset the local DB, re-run migrations, and regenerate; never hand-edit history                           |
| CI `conventions` fails on a commit subject                | `git rebase -i develop` and reword to `<type>(<scope>): <lowercase summary>` (≤ 72 chars, scope from §9) |
| CI `conventions` fails on the PR body                     | Add `Closes #<issue>` to the PR description                                                              |
| CI `conventions` says the issue is not assigned to you    | Claim it with `pnpm issue:start <n>` (or ask its owner), then re-run the check                           |
| `issue:start` fails with a `project` scope error          | Run `gh auth refresh -s project` once                                                                    |
| CI `standards` fails on formatting                        | `pnpm exec oxfmt .` and commit the result                                                                |

---

## 12. Definition of Done

- [ ] SRS requirement and issue scope satisfied.
- [ ] Architecture, API, and banking invariants respected.
- [ ] Unit/E2E/concurrency tests added or updated.
- [ ] No secrets, PII, or raw credentials in logs/errors.
- [ ] Idempotency, ETag, RBAC, and audit added where relevant.
- [ ] OpenAPI and generated types updated if the contract changed.
- [ ] Migration committed and database package rebuilt if the schema changed.
- [ ] ADR written or updated if the change meets the ADR criteria; rules and standards updated together.
- [ ] All CI jobs pass.
- [ ] PR links `Closes #<issue>`, documents verification, and discloses AI assistance.

---

## 13. Reference vs. Team SIGMA

The local `nestjs-boilerplate/` clone is a reference, not a dependency. Do **not** import from it, vendor it, or copy its defaults where they conflict with Team SIGMA:

- API prefix `/api` → **`/api/v1`**
- Bearer JWT → **HttpOnly cookie + CSRF**
- `Idempotency-Key` + Redis → **`X-Idempotency-Key` + DB unique constraint**
- 422 idempotency conflict → **`409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH`**
- `code` / `request_id` → **`errorCode` / `requestId`**
- single `public` schema → **five `pgSchema` schemas**
- post-commit audit listeners → **transactional outbox + SHA-256 chain**
- Next.js admin → **Vite + React 19 SPA**
- `master` / `feat/*` → **`main` / `develop` / `feature/*`**
- `HttpException` in services → **`DomainError` in domain/application**
- `Money` VO with `parseFloat` → **`Money` VO on a `decimal.js` clone**

The full table is in [`AGENTS.md`](../../AGENTS.md) §4. When in doubt, follow the precedence in Rule 00: SRS, then accepted ADRs, then rules and standards.
