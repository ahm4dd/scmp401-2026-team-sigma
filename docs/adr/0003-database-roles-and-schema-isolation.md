# 0003 — Database Roles and Schema-Isolation Enforcement

- **Status:** Accepted
- **Date:** 2026-12-09 (amended 2026-12-11 for `#90`: F16 `fk_accounts_user_id`, F24 `ledger_schema.v_financial_summary` & customer-level `v_risk_exposure`, F26 `failed_recovery_count`; `#103`: revoke `UPDATE` on append-only `risk_schema.el_nrp_snapshots` and add `trg_el_nrp_snapshots_append_only`; `#107`: mandatory fail-closed `NODE_ENV=production` DB role verification with bounded retries, query/connect gating until verified, and table-owner role rejection)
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

| Role              | Used by                          | Privileges                                                                                                                                                                                                                                                                                                                                                                                                                    |
| :---------------- | :------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sigma_migrator`  | `drizzle-kit migrate`, seeds, CI | Owns all schemas and objects. Never used by the running API.                                                                                                                                                                                                                                                                                                                                                                  |
| `sigma_app`       | The NestJS API and outbox worker | `SELECT, INSERT` on its tables. `UPDATE` only as **column-level** grants on the columns a documented state transition changes (see below); never table-wide. **`SELECT, INSERT` only** on `ledger_schema` journal tables, `audit_schema` audit tables, `risk_schema.el_nrp_snapshots`, `merchants`, and `idempotency_keys` (plus `DELETE` of expired keys). `UPDATE, DELETE, TRUNCATE` revoked on append-only tables. No DDL. |
| `sigma_reporting` | The `admin` reporting read path  | `SELECT` only, on reporting views (`ledger_schema.v_financial_summary`, `audit_schema.v_security_audit`, `risk_schema.v_risk_exposure`) with `USAGE` on `ledger_schema`, `audit_schema`, and `risk_schema`. Separate read-only pool; never joins a write transaction.                                                                                                                                                         |

- Grants and `REVOKE`s MUST be committed as migrations, not applied by hand.

### Column-level `UPDATE` and immutable columns

`sigma_app` may `UPDATE` only these columns. Every other column (identifiers, ownership, amounts, fees, payloads, and timestamps of record) is immutable for the runtime role; corrections are new compensating rows.

| Table                                    | Updatable columns                                                                                                                                                                                                                                               | Why (SRS / ADR)            |
| :--------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------- |
| `accounts_schema.accounts`               | `balance`, `overdraft_limit`, `status`, `freeze_reason_code`, `version`, `updated_at`                                                                                                                                                                           | SR-3.1–3.5, SR-2.4, SR-4.4 |
| `accounts_schema.account_daily_balances` | `min_daily_balance`, `closing_balance`, `recorded_at`                                                                                                                                                                                                           | SR-2.3                     |
| `ledger_schema.ledger_transactions`      | `status`, `settled_at`                                                                                                                                                                                                                                          | SR-3.5, ADR 0012           |
| `ledger_schema.payment_holds`            | `status`, `gateway_reference`, `settled_at`                                                                                                                                                                                                                     | SR-3.5                     |
| `audit_schema.outbox_events`             | `status`, `retry_count`, `next_retry_at`, `processed_at`                                                                                                                                                                                                        | ADR 0005                   |
| `auth_schema.users`                      | `password_hash`, `auth_status`, `mfa_enabled`, `kyc_verified`, `kyc_id_encrypted`, `failed_login_count`, `first_failed_login_at`, `locked_until`, `recovery_cooldown_until`, `failed_recovery_count`, `version`, `updated_at`                                   | SR-1.2–1.5, UC-08          |
| `auth_schema.sessions`                   | `last_active_at`, `revoked_at`                                                                                                                                                                                                                                  | SR-1.1, SR-1.3             |
| `auth_schema.mfa_factors`                | `is_active`, `verified_at`                                                                                                                                                                                                                                      | SR-1.4                     |
| `auth_schema.recovery_tokens`            | `failed_attempts`, `used_at`                                                                                                                                                                                                                                    | SR-1.3                     |
| `auth_schema.mfa_backup_codes`           | `used_at`                                                                                                                                                                                                                                                       | SR-1.4                     |
| `risk_schema.trust_profiles`             | `trust_score`, `risk_tier`, `kyc_score`, `credit_score`, `tenure_score`, `penalty_flags`, `probability_of_default`, `loss_given_default`, `consecutive_negative_cycles`, `overdraft_suspended`, `last_evaluated_cycle`, `version`, `evaluated_at`, `updated_at` | SR-2.1, SR-2.4             |

- A new column gets no `UPDATE` until a migration grants it, with the requirement that changes it.
- `BEFORE UPDATE` triggers (`fn_reject_immutable_column_update` and `risk_schema.fn_reject_append_only_update`) reject changes to the immutable financial and ownership columns of `accounts`, `ledger_transactions`, `payment_holds`, and `outbox_events` — and any update to append-only `risk_schema.el_nrp_snapshots` (`#103`) — for every role, the owner included, with SQLSTATE `23000`. They are defence in depth behind the grants (which fail first, with `42501`). A migration that renames or drops a listed column MUST update the trigger arguments; the function rejects unknown column names.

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
- The API MUST reject any database session that is a superuser (`rolsuper`), has an elevated attribute (`CREATEROLE`, `CREATEDB`, `REPLICATION`, `BYPASSRLS`), owns relations/views/sequences in the five application schemas, switches `current_user` away from `session_user`, or inherits any role other than `sigma_app`.
- In `NODE_ENV=production`, `DatabaseRoleVerifier` is mandatory at startup (cannot be disabled or skipped) with bounded retries on transient startup unreachability, and refuses to start if the database remains unreachable or fails verification. In non-production (`development`, `test`), an initially unreachable database does not block startup (`/health` and `/health/ready` report it), while `DatabaseModule` gates `pool.query` and `pool.connect` so `/health/ready` and application queries verify the session role before executing and fail closed permanently if any privilege violation is detected.
- Tests run as `sigma_app_login`. They MUST NOT delete rows the app role cannot delete; isolate data with random IDs and `globalThis.e2ePrefix` instead.
- `outbox_events` lives in `audit_schema`. Producers insert it through the `OutboxWriter` port, inside their own transaction, via `sigma_app`.
- Module ownership of schemas MUST be enforced in code:
  - `@workspace/database` exposes one subpath export per schema (`@workspace/database/auth`, `/accounts`, `/ledger`, `/risk`, `/audit`).
  - dependency-cruiser rules allow only the owning module's `infrastructure/` to import its subpaths: `auth` → `auth`; `accounts` → `accounts`, `ledger`; `risk` → `risk`; `outbox` → `audit`. `admin` reads through `sigma_reporting` views or ports.
  - `transfers` and `payments` import no schema; they call `accounts` through `UnitOfWork` / `AccountLedgerPort`.
  - Physical DB-level referential integrity foreign keys (including `accounts_schema.accounts.user_id → auth_schema.users.user_id` via `fk_accounts_user_id`, `#90` / F16) enforce relational integrity in PostgreSQL without coupling NestJS application modules; module isolation in application code remains enforced strictly by subpath exports and dependency-cruiser.
- The SAS role names (`role_auth`, `role_ledger`, …) describe logical ownership. This ADR supersedes them as physical database roles.

## Consequences

- Positive: transfers stay atomic; the guarantees that matter most for DR-2 and DR-4 (journal and audit rows cannot be updated or deleted) are enforced by the database engine; schema ownership fails the build, not code review.
- Negative: a compromised API process can read every schema it has grants on. Accepted for a single deployable monolith; the perimeter, RBAC, and audit chain are the compensating controls.
- Negative: every environment needs one superuser-run bootstrap step (`db:bootstrap` locally and in CI) before migrations, and three connection strings instead of one.
- Follow-up: S3-11 writes the role and grant DDL; #73 adds the login roles, the split connection strings, and default privileges; #74 replaces table-wide `UPDATE` with column-level grants and immutable-column triggers; S3-19 adds the subpath exports and dependency-cruiser rules; the architecture spec carries a note pointing here.
