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
- `outbox_events` lives in `audit_schema`. Producers insert it through the `OutboxWriter` port, inside their own transaction, via `sigma_app`.
- Module ownership of schemas MUST be enforced in code:
  - `@workspace/database` exposes one subpath export per schema (`@workspace/database/auth`, `/accounts`, `/ledger`, `/risk`, `/audit`).
  - dependency-cruiser rules allow only the owning module's `infrastructure/` to import its subpaths: `auth` → `auth`; `accounts` → `accounts`, `ledger`; `risk` → `risk`; `outbox` → `audit`. `admin` reads through `sigma_reporting` views or ports.
  - `transfers` and `payments` import no schema; they call `accounts` through `UnitOfWork` / `AccountLedgerPort`.
- The SAS role names (`role_auth`, `role_ledger`, …) describe logical ownership. This ADR supersedes them as physical database roles.

## Consequences

- Positive: transfers stay atomic; the guarantees that matter most for DR-2 and DR-4 (journal and audit rows cannot be updated or deleted) are enforced by the database engine; schema ownership fails the build, not code review.
- Negative: a compromised API process can read every schema it has grants on. Accepted for a single deployable monolith; the perimeter, RBAC, and audit chain are the compensating controls.
- Follow-up: S3-11 writes the role and grant DDL; S3-19 adds the subpath exports and dependency-cruiser rules; the architecture spec carries a note pointing here.
