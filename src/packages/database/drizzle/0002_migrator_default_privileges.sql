-- ADR 0003 (#73): least-privilege defaults for objects created by later migrations.
--
-- Migrations run as sigma_migrator_login, whose session role is sigma_migrator
-- (set by `db:bootstrap`), so every new object is owned by sigma_migrator and
-- these defaults apply to it automatically.
--
-- Only read access is defaulted. INSERT, column-level UPDATE, and DELETE are
-- never defaulted: the migration that creates a table MUST grant them
-- explicitly. A default INSERT would also make every new simple view
-- auto-updatable by sigma_app, writing through to the base table with the
-- owner's privileges.

-- PostgreSQL grants EXECUTE to PUBLIC on new functions; per-schema defaults can
-- only add privileges, so this revoke is database-wide for sigma_migrator.
ALTER DEFAULT PRIVILEGES FOR ROLE sigma_migrator REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE sigma_migrator
  IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema"
  GRANT SELECT ON TABLES TO sigma_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES FOR ROLE sigma_migrator
  IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema"
  GRANT USAGE, SELECT ON SEQUENCES TO sigma_app;
