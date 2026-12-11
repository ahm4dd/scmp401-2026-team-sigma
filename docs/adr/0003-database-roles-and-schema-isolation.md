# 0003 — Database Roles and Schema-Isolation Enforcement

- **Status:** Proposed
- **Date:** 2026-12-09
- **Deciders:** System Architects, Database & Back-End Lead
- **Requirements:** SR-3.4, DR-2, DR-4, Architecture spec §2.3 and §4.4

## Context

The architecture specification (§4.4) assigns one PostgreSQL role per module (`role_auth`, `role_ledger`, `role_risk`, `role_reporting`, `role_audit_writer`). The standards named the accounts role `role_accounts`. The standards also require that a transfer writes balances, ledger rows, the idempotency record, and the `outbox_events` row **in one commit**.

A PostgreSQL transaction runs on one connection, and a connection authenticates as one role. So "each module connects with its own role" and "one transaction spans the accounts, ledger, and outbox tables" cannot both be literally true. The `outbox_events` table was also listed under `audit_schema`, where only `role_audit_writer` may insert, while the accounts transaction must insert into it.

## Options Considered

1. **One pool per module role** — real per-module DB isolation, but a transfer could not be atomic across accounts, ledger, and outbox. Violates SR-3.4 and DR-2. Rejected.
2. **`SET LOCAL ROLE` per repository call inside one transaction** — the login role must be a member of every module role, so a compromised app still has all privileges. Every repository must switch roles correctly; one mistake is silent. High complexity, little real security. Rejected.
3. **One runtime role with least-privilege grants, DB-enforced append-only invariants, and code-enforced module isolation.** Accepted.

## Decision

Keep the five schemas (`auth_schema`, `accounts_schema`, `ledger_schema`, `risk_schema`, `audit_schema`). Use three roles:

| Role              | Used by                          | Privileges                                                                                                                                                                                                                                                                                                                                                                        |
| :---------------- | :------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sigma_migrator`  | `drizzle-kit migrate`, seeds, CI | Owns all schemas and objects. Never used by the running API.                                                                                                                                                                                                                                                                                                                      |
| `sigma_app`       | The NestJS API and outbox worker | `SELECT, INSERT, UPDATE` on mutable tables (`accounts`, holds, idempotency keys, sessions, risk profiles). **`SELECT, INSERT` only** on `ledger_schema` journal tables and on `audit_schema` audit tables. `SELECT, INSERT, UPDATE` on `audit_schema.outbox_events` (status columns only for the worker). `UPDATE, DELETE, TRUNCATE` revoked on journal and audit tables. No DDL. |
| `sigma_reporting` | The `admin` reporting read path  | `SELECT` only, on reporting views. Separate read-only pool; never joins a write transaction.                                                                                                                                                                                                                                                                                      |

- Grants and `REVOKE`s MUST be committed as migrations, not applied by hand.

### Login roles and connection strings

The three roles above are `NOLOGIN` group roles that hold the privileges. Processes authenticate as a login role that inherits exactly one group role:

| Login role              | Inherits          | Connection string        | Used by                                    |
| :---------------------- | :---------------- | :----------------------- | :----------------------------------------- |
| `sigma_migrator_login`  | `sigma_migrator`  | `MIGRATOR_DATABASE_URL`  | `db:migrate`, `db:seed`, `drizzle-kit`, CI |
| `sigma_app_login`       | `sigma_app`       | `DATABASE_URL`           | The NestJS API, outbox worker, E2E suites  |
| `sigma_reporting_login` | `sigma_reporting` | `REPORTING_DATABASE_URL` | The `admin` reporting read path            |

- No login role is a superuser or has `CREATEROLE`, `CREATEDB`, `REPLICATION`, or `BYPASSRLS`.
- Roles are cluster-wide and carry passwords, so migrations MUST NOT create login roles or contain passwords. `pnpm --filter @workspace/database db:bootstrap` provisions them idempotently for local development and CI: it connects as a superuser through `DATABASE_ADMIN_URL`, creates any missing role, sets each login role's password from its own connection string, keeps each login role a member of its one group role only, revokes database access from `PUBLIC`, and grants `CONNECT` (plus `CREATE` for `sigma_migrator`). Shared and production environments provision the same roles out of band; `DATABASE_ADMIN_URL` is never given to the API.
- `sigma_migrator_login` runs with session role `sigma_migrator` (`ALTER ROLE ... SET role`), so every object a migration creates is owned by `sigma_migrator`.
- `ALTER DEFAULT PRIVILEGES FOR ROLE sigma_migrator` gives objects created by later migrations `SELECT` (tables and views) and `USAGE, SELECT` (sequences) for `sigma_app`, and no `EXECUTE` for `PUBLIC` on functions. Write privileges (`INSERT`, column-level `UPDATE`, `DELETE`) are never defaulted; the migration that creates a table MUST grant them explicitly. A default `INSERT` would also let `sigma_app` write through any new auto-updatable view.
- The API MUST refuse to start when its database session is a superuser, has an elevated attribute, or inherits any role other than `sigma_app`. An unreachable database does not block startup; `/health` reports it.
- Tests run as `sigma_app_login`. They MUST NOT delete rows the app role cannot delete; isolate data with random IDs and `globalThis.e2ePrefix` instead.
- `outbox_events` lives in `audit_schema`. Producers insert it through the `OutboxWriter` port, inside their own transaction, via `sigma_app`.
- Module ownership of schemas MUST be enforced in code:
  - `@workspace/database` exposes one subpath export per schema (`@workspace/database/auth`, `/accounts`, `/ledger`, `/risk`, `/audit`).
  - dependency-cruiser rules allow only the owning module's `infrastructure/` to import its subpaths: `auth` → `auth`; `accounts` → `accounts`, `ledger`; `risk` → `risk`; `outbox` → `audit`. `admin` reads through `sigma_reporting` views or ports.
  - `transfers` and `payments` import no schema; they call `accounts` through `UnitOfWork` / `AccountLedgerPort`.
- The SAS role names (`role_auth`, `role_ledger`, …) describe logical ownership. This ADR supersedes them as physical database roles.

## Consequences

- Positive: transfers stay atomic; the guarantees that matter most for DR-2 and DR-4 (journal and audit rows cannot be updated or deleted) are enforced by the database engine; schema ownership fails the build, not code review.
- Negative: a compromised API process can read every schema it has grants on. Accepted for a single deployable monolith; the perimeter, RBAC, and audit chain are the compensating controls.
- Negative: every environment needs one superuser-run bootstrap step (`db:bootstrap` locally and in CI) before migrations, and three connection strings instead of one.
- Follow-up: S3-11 writes the role and grant DDL; #73 adds the login roles, the split connection strings, and default privileges; S3-19 adds the subpath exports and dependency-cruiser rules; the architecture spec carries a note pointing here.
