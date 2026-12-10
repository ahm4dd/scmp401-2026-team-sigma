# 0008 — Runtime and Dependency Version Baseline

- **Status:** Proposed
- **Date:** 2026-12-10
- **Deciders:** System Architects, ScrumMaster
- **Requirements:** NFR security baseline (0 critical SAST/dependency findings), DR-1

## Context

The Milestone 3 baseline was copied from the reference boilerplate (about March 2026). By December 2026 most of it was a major version behind: Node.js 22 had been in maintenance since October 2025, pnpm 10 and NestJS 11 had successors, and PostgreSQL 16 and Redis 7 were two and one majors behind. The first dependency audit in CI also found two critical advisories in a transitive dependency of the formatter.

No application code exists yet (`S3-19` scaffolds it), so this is the cheapest moment to move. Versions also lived only in prose; nothing stopped two workspace packages from resolving different majors.

## Options Considered

1. Keep the boilerplate versions and upgrade later.
2. Take the latest release of everything, including pre-releases.
3. Take the latest **stable** release of everything, except where a dependency we need cannot support it yet; record the exception and the trigger that removes it.

## Decision

Option 3. `pnpm-workspace.yaml` `catalog:` is the single source of truth for versions. Workspace packages MUST reference catalog entries (`"zod": "catalog:"`), never a literal range. `pnpm-lock.yaml` pins the exact resolutions.

### Runtime and infrastructure

| Item           | Version                                                            | Notes                                                                                                                                    |
| :------------- | :----------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js        | **26 LTS** (`.nvmrc` `26`)                                         | Active LTS since 2026-10-28, end of life 2029-04-30. `engines.node` is `^26.15.0` and `engineStrict` is on.                              |
| pnpm           | **12.28.0**                                                        | `packageManager` field. Node 25+ no longer bundles Corepack: install with `npm install -g pnpm@12.28.0`. CI uses `pnpm/action-setup`.    |
| PostgreSQL     | **18** (`postgres:18-alpine`)                                      | 19.0 shipped 2026-11-19; wait for 19.1+. The 18 image keeps `PGDATA` under `/var/lib/postgresql/18/docker`; mount `/var/lib/postgresql`. |
| Redis          | **8** (`redis:8-alpine`)                                           | Redis 8 is tri-licensed (RSALv2/SSPLv1/AGPLv3), acceptable for this unmodified academic deployment. Valkey 9 is the drop-in fallback.    |
| GitHub Actions | checkout v7, setup-node v7, pnpm/action-setup v6, codeql-action v4 | The previous majors ran on the end-of-life Node 20 action runtime.                                                                       |

### TypeScript: 7 for type-checking, 6 for the compiler API

TypeScript 7 (the native port) emits decorator metadata and type-checks NestJS code, but 7.0 ships no stable programmatic API; a new, different API arrives in 7.1. Tools we need still import the TypeScript 6 API: `@nestjs/schematics` 12 requires TypeScript 6 as a peer, `@nestjs/swagger` 12 accepts `^5.5 || ^6`, and `openapi-typescript` uses the compiler factory. Following the TypeScript team's side-by-side guidance:

- `typescript` → `npm:@typescript/typescript6` (the TypeScript 6 API; its CLI is `tsc6`).
- `typescript7` → `npm:typescript@^7` (provides `tsc`). The alias MUST NOT be named `@typescript/native`: `typescript-eslint` treats that name as an optional peer that must be 7.1+.
- `typecheck` scripts run `tsc --noEmit` (TypeScript 7). Emit is never done by `tsc`: SWC builds the API (`nest build -b swc`, `decoratorMetadata: true`), Vite/oxc builds the web app, and `tsdown` builds packages.
- Every `tsconfig` MUST be valid under TypeScript 7: no `baseUrl` (`paths` relative to the config), `moduleResolution` `nodenext` (API, packages) or `bundler` (web), `strict: true`, explicit `types`, no `target: es5`, no `downlevelIteration`.

**Trigger to remove TypeScript 6:** `@nestjs/schematics`, `@nestjs/swagger`, and `openapi-typescript` declare TypeScript 7 support. Then point `typescript` at `^7` and delete the alias.

### Libraries

| Area           | Baseline                                                                                                                                                               |
| :------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend        | NestJS 12.6 (`common`, `core`, `platform-express`, `config`, `swagger`, `schedule`, `terminus`), `@nestjs/throttler` 6.8, `nestjs-cls` 7, `nestjs-pino` 5, pino 10     |
| Contracts      | Zod 4.6 (ADR 0009)                                                                                                                                                     |
| Database       | `drizzle-orm` **~0.45.4**, `drizzle-kit` ~0.31.11, `pg` 8.23                                                                                                           |
| Frontend       | React 19.3, React Router 8, TanStack Query 5.108, React Hook Form 7.93 + `@hookform/resolvers` 7, Base UI 1.9, Tailwind CSS 4.3, Vite 8                                |
| API docs/types | `@scalar/nestjs-api-reference`, `openapi-typescript` 7.13, `openapi-fetch` 0.17                                                                                        |
| Testing        | Vitest 5, `@golevelup/ts-vitest` 4, Supertest 7, MSW 3, jsdom 31, Testing Library, `@chialab/vitest-axe` + `axe-core` (replaces `vitest-axe`, unmaintained since 2022) |
| Quality        | oxlint 1.97, oxfmt 0.82, dependency-cruiser 18, turbo 2.11                                                                                                             |

**Drizzle stays on 0.45.** 1.0 has been a release candidate since 2026-04-30, and `1.0.0-rc.6` (2026-11-20) still changed how drivers decode values — the layer `Money` depends on for exact `numeric` strings (ADR 0006). **Trigger:** `drizzle-orm@1.0.0` is final and has one patch release. Drizzle is confined to `@workspace/database` and `*/infrastructure/`, so the upgrade touches no domain code.

### Package-manager policy

- pnpm 11+ reads settings only from `pnpm-workspace.yaml`; `.npmrc` is for registry/auth only and the `pnpm` field in `package.json` is ignored.
- Supply chain: `minimumReleaseAge: 1440` (packages younger than a day are not resolved), `blockExoticSubdeps: true`, `strictDepBuilds: true`. `allowBuilds` lists every package allowed to run install scripts; telemetry (`@scarf/scarf`) and cosmetic postinstalls are denied.
- `pnpm audit --audit-level critical` runs in CI.

## Consequences

- Positive: every runtime is on a supported line through the project's life; versions are enforced by the catalog instead of prose; type-checking uses the fast native compiler without breaking API-based tools.
- Negative: two TypeScript packages until the ecosystem catches up; contributors must install pnpm without Corepack; existing local PostgreSQL 16 volumes are abandoned (the Compose volume is renamed to `postgres18_data`; delete the old one with `docker volume rm`).
- Major upgrades still require updating this ADR and a full regression run (`technology-choices.md`). Minor and patch updates arrive through Dependabot.
