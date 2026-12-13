# Team SIGMA — Database Architecture, ERDs & Verification Guide

**Project:** Secure Web-Based Banking System (`scmp401-2026-team-sigma`, SCMP 401)
**Engine & ORM:** PostgreSQL 18 · Drizzle ORM (`@workspace/database`, migrations `0000`–`0014`)
**Bounded-Context Schemas:** `auth_schema` · `risk_schema` · `accounts_schema` · `ledger_schema` · `audit_schema`

---

## 1. Deliverables Index (`docs/database/`)

| Artifact                                                                                          | Task / Issue                     | Purpose                                                                                                                                                                                                                                                         |
| :------------------------------------------------------------------------------------------------ | :------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`erd-conceptual.drawio`](./erd-conceptual.drawio) · [`erd-conceptual.png`](./erd-conceptual.png) | `S3-08` (`#26`)                  | Conceptual entity-relationship model of core banking domain entities and business relationships                                                                                                                                                                 |
| [`erd-logical.drawio`](./erd-logical.drawio) · [`erd-logical.png`](./erd-logical.png)             | `S3-08` (`#26`)                  | Logical normalized Crow's Foot ERD across the five SRS bounded contexts                                                                                                                                                                                         |
| [`erd-physical.drawio`](./erd-physical.drawio) · [`erd-physical.png`](./erd-physical.png)         | `S3-09` (`#27`), synced in `#28` | Physical PostgreSQL 18 Crow's Foot ERD (`0000`–`0011` visual baseline: 20 tables, 11 enums, 3 views, 9 triggers, column-level grants, 5 append-only tables; post-`0011` hardening `0012`–`0014` is documented in `schema.sql` and `data_dictionary_and_3nf.md`) |
| [`schema.sql`](./schema.sql)                                                                      | `S3-11` (`#29`)                  | Authoritative repeatable PostgreSQL 18 DDL contract (verified 0-diff against Drizzle migrations `0000`–`0014`)                                                                                                                                                  |
| [`seed.sql`](./seed.sql)                                                                          | `S3-11` (`#29`)                  | Idempotent local-development seed script (Low-Risk Alice, High-Risk Bob, Bank Staff, Admin Auditor, 3 merchants, reconciled opening `DEPOSIT` postings, genesis audit entry)                                                                                    |
| [`acid_transfer.sql`](./acid_transfer.sql)                                                        | `S3-12` (`#30`)                  | Canonical `READ COMMITTED` + ordered `SELECT ... FOR UPDATE` transfer transaction, executable rollback proof suite under `sigma_app_login`, and observed two-session PostgreSQL 18 concurrency proofs                                                           |
| [`data_dictionary_and_3nf.md`](./data_dictionary_and_3nf.md)                                      | `S3-10` (`#28`)                  | Complete 1NF → 2NF → 3NF functional dependency proof for all 20 relations plus full 1:1 table, column, `CHECK`, index, trigger, view, and role/grant data dictionary                                                                                            |

---

## 2. Schema & Migration Summary (`@workspace/database`)

Table definitions live in `src/packages/database/src/schemas/{auth,risk,accounts,ledger,audit}/` and are exported via per-schema subpaths (`@workspace/database/auth`, `/risk`, `/accounts`, `/ledger`, `/audit`) enforced by `dependency-cruiser` ([ADR 0003](../adr/0003-database-roles-and-schema-isolation.md)).

### Committed Drizzle Migrations (`src/packages/database/drizzle/`)

| Migration                                                  | Scope                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| :--------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0000_initial_five_schema_tables.sql`                      | Initial five `pgSchema` namespaces, enums, and core tables                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `0001_roles_grants_triggers_views.sql`                     | Physical `NOLOGIN` group roles (`sigma_migrator`, `sigma_app`, `sigma_reporting`), initial grants, and reporting views                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `0002_migrator_default_privileges.sql`                     | `ALTER DEFAULT PRIVILEGES FOR ROLE sigma_migrator` (`SELECT`-only default for `sigma_app`; no `EXECUTE` for `PUBLIC`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `0003_column_level_update_grants.sql`                      | Replaces table-wide `UPDATE` with column-level `UPDATE` grants and adds 4 `BEFORE UPDATE` immutable-column triggers (`#74`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `0004_accounts_drop_static_balance_floor_checks.sql`       | Retires static balance floor `CHECK` constraints so `SR-2.4` overdraft suspension succeeds on overdrawn accounts (`#67`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `0005_accounts_debit_floor_trigger.sql`                    | Installs debit-only `trg_accounts_debit_within_floor` with `SR-3.5` payment-hold forced-post exemption (`#67`, [ADR 0007](../adr/0007-concurrency-control-for-ledger-writes.md))                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `0006_ledger_gl_accounts_and_journal_integrity.sql`        | Creates `ledger_schema.gl_accounts` table, `gl_account_class_enum`, nullable `journal_entries.{account_id,gl_account_id,balance_after}`, and physical `ledger_schema → accounts_schema` FKs (`#70`, [ADR 0012](../adr/0012-double-entry-ledger-and-gl-accounts.md))                                                                                                                                                                                                                                                                                                                                             |
| `0007_ledger_double_entry_and_reconciliation_triggers.sql` | Seeds the 4 internal `gl_accounts` rows (`CASH_CLEARING`, `MERCHANT_SETTLEMENT`, `FEE_INCOME`, `INTEREST_EXPENSE`) and installs commit-time `DEFERRABLE INITIALLY DEFERRED` triggers for opening floor, `balance = Σ credits − Σ debits` reconciliation, and zero-sum double entry (`#70`, [ADR 0012](../adr/0012-double-entry-ledger-and-gl-accounts.md))                                                                                                                                                                                                                                                      |
| `0008_risk_last_evaluated_cycle.sql`                       | Adds `risk_schema.trust_profiles.last_evaluated_cycle` (`YYYY-MM` format check) for idempotent monthly cycle evaluation (`#68`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `0009_risk_backfill_last_evaluated_cycle.sql`              | Backfills `last_evaluated_cycle` from `el_nrp_snapshots` and grants column-level `UPDATE` to `sigma_app` (`#68`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `0010_database_p2_p3_hardening.sql`                        | Hardening (`#90`): widens `users.phone_number` to `text` (AES-256-GCM, F13), adds `mfa_backup_codes` hex check, drops `audit_logs.event_id` physical FK for outbox pruning (F14), adds `fk_accounts_user_id` (F16), normalizes `<= 63`-byte FK names (F25), relaxes `recovery_tokens.failed_attempts >= 0` and adds `users.failed_recovery_count` (F26)                                                                                                                                                                                                                                                         |
| `0011_reporting_views_and_recovery_grants.sql`             | Moves `v_financial_summary` to `ledger_schema` (`sigma_reporting`-only), aggregates `v_risk_exposure` to one row per customer (F24), and grants `UPDATE (failed_recovery_count)` to `sigma_app` (`#90`)                                                                                                                                                                                                                                                                                                                                                                                                         |
| `0012_ledger_reversal_reference.sql`                       | Adds nullable self-referencing `ledger_schema.ledger_transactions.reversed_transaction_id` (`fk_ledger_tx_reversed_tx_id`), partial unique index `uq_ledger_tx_reversed_tx_id`, `chk_ledger_tx_reversed_not_self`, and `chk_ledger_tx_reversed_requires_status` for DR-2 compensating reversals (`#103`/C2, [ADR 0012](../adr/0012-double-entry-ledger-and-gl-accounts.md))                                                                                                                                                                                                                                     |
| `0013_ledger_triggers_grants_and_views_hardening.sql`      | Binds payment-hold forced-post exemption to single-use `sigma.settling_payment_hold_id` + deferred `trg_accounts_verify_hold_settlement` (`C1`), adds `trg_payment_holds_status_transition` and `trg_ledger_tx_status_transition`, protects `reversed_transaction_id` (13 immutable columns) and validates compensating reversal double-entry legs (`C2`), revokes `UPDATE` and installs `trg_el_nrp_snapshots_append_only` on `risk_schema.el_nrp_snapshots` (`H5`), excludes reversal rows from `v_financial_summary`, and scopes `v_risk_exposure.total_overdraft_limit` to `ACTIVE` accounts (`M7`, `#103`) |
| `0014_risk_el_nrp_snapshots_point_in_time.sql`             | Adds point-in-time `trust_score`, `risk_tier`, and `consecutive_negative_cycles` columns (plus `chk_el_nrp_snapshots_trust_score_range` and `chk_el_nrp_snapshots_negative_cycles_non_negative`) to append-only `risk_schema.el_nrp_snapshots` and backfills from `trust_profiles` (`#110`/M1)                                                                                                                                                                                                                                                                                                                  |

---

## 3. Roles & Connection Strings (`ADR 0003`)

| Login Role              | Group Role        | Env Variable             | Usage                                                                                             |
| :---------------------- | :---------------- | :----------------------- | :------------------------------------------------------------------------------------------------ |
| `sigma_migrator_login`  | `sigma_migrator`  | `MIGRATOR_DATABASE_URL`  | `db:migrate`, `db:seed`, `drizzle-kit` (owns all DB objects; never used by API)                   |
| `sigma_app_login`       | `sigma_app`       | `DATABASE_URL`           | NestJS API, outbox worker, E2E suites (least-privilege column `UPDATE` + append-only revocations) |
| `sigma_reporting_login` | `sigma_reporting` | `REPORTING_DATABASE_URL` | `admin` reporting pool (`SELECT` only on the 3 reporting views)                                   |

---

## 4. Verification Commands

### 4.1 Local PostgreSQL 18 Provisioning, Migration, Seed & Parity Gate

```bash
# 1. Start PostgreSQL 18 (and Redis 8 if running API E2E tests)
docker compose up -d postgres

# 2. Provision least-privilege login roles (requires DATABASE_ADMIN_URL)
pnpm --filter @workspace/database db:bootstrap

# 3. Apply committed Drizzle migrations as sigma_migrator_login
pnpm db:migrate

# 4. Seed local demo personas, merchants, and reconciled opening balances
pnpm db:seed

# 5. Verify 0-diff pg_dump parity between Drizzle migrations (0000-0014) and schema.sql
pnpm db:check-parity
```

### 4.2 Direct `psql` Verification of `schema.sql`, `seed.sql` & `acid_transfer.sql`

```bash
# Apply authoritative DDL and idempotent seed directly against a disposable database
psql "$DATABASE_ADMIN_URL" -v ON_ERROR_STOP=1 -f docs/database/schema.sql
psql "$MIGRATOR_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/database/seed.sql

# Run the ACID transfer, ordered-lock, limit, and rollback proof as sigma_app_login
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/database/acid_transfer.sql
```

> **Note:** Running `acid_transfer.sql` permanently creates two `SIGMA-D*` demo accounts and one `PENDING` outbox row because `journal_entries` and `outbox_events` are append-only (`ADR 0003`). Run it against a disposable database or re-seed afterward.

### 4.3 Documentation Formatting & Repository Policy Checks

```bash
pnpm exec oxfmt --check .
pnpm agents:check
pnpm format:check
```

---

## 5. Authoritative References

- [Software Requirements Specification (SRS v2.1)](../software_requirements_specification.md)
- [Frozen API Contract (`docs/ui-ux/api_contract.md`)](../ui-ux/api_contract.md)
- [Frozen Canonical Error Catalog (`docs/ui-ux/error_catalog.md`)](../ui-ux/error_catalog.md)
- [ADR Index (`docs/adr/README.md`)](../adr/README.md) — specifically ADRs [0003](../adr/0003-database-roles-and-schema-isolation.md), [0004](../adr/0004-idempotency-processing.md), [0005](../adr/0005-outbox-worker-and-audit-hash-chain.md), [0006](../adr/0006-money-arithmetic.md), [0007](../adr/0007-concurrency-control-for-ledger-writes.md), [0012](../adr/0012-double-entry-ledger-and-gl-accounts.md), and [0013](../adr/0013-separation-of-duties-admin-auditor.md)
- [Rule 03 — Drizzle ORM, Schema Isolation, Money & Transactions](../../.agents/rules/03-drizzle-and-banking-math.md)
