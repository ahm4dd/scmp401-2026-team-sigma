-- =============================================================================
-- Team SIGMA — Secure Web-Based Banking System (SCMP 401)
-- PostgreSQL 18 Five-Schema Authoritative DDL Contract (S3-11 / #29)
--
-- Precedence & Sources:
--   - SRS v2.1 (UR-1..9, DR-1..4, SR-1.1..4.4)
--   - ADRs 0003 (Roles & Schema Isolation), 0004 (Idempotency),
--     0005 (Outbox & Audit Hash Chain), 0006 (Money Precision),
--     0007 (Locking), 0012 (Double-Entry Ledger & GL Accounts)
--   - Frozen Contract: docs/ui-ux/api_contract.md §6
--   - Physical ERD: docs/database/erd-physical.drawio
--   - Drizzle Migrations: src/packages/database/drizzle/0000..0011
--
-- Design Properties:
--   - Repeatable execution against an existing database (no CREATE DATABASE).
--   - Zero business tables in public schema.
--   - Physical FKs enforce referential integrity within ledger_schema -> accounts_schema
--     (ADR 0012) and accounts_schema.accounts.user_id -> auth_schema.users.user_id
--     (fk_accounts_user_id, ADR 0003); NestJS module isolation is enforced in code.
--   - Double entry (DR-2) and balance = journal sum are enforced at COMMIT.
--   - All monetary amounts are numeric(19,4); rates/PD/LGD are numeric(6,4).
--   - Append-only enforcement on journal_entries, audit_logs, and login_logs.
--   - Column-level UPDATE grants for sigma_app plus immutable-column triggers
--     on accounts, ledger_transactions, payment_holds, and outbox_events.
--
-- Login Roles (ADR 0003):
--   Roles are cluster-wide and carry passwords, so they are provisioned by
--   `pnpm --filter @workspace/database db:bootstrap` (superuser, idempotent),
--   not by this file or by migrations:
--     sigma_migrator_login  -> sigma_migrator   (MIGRATOR_DATABASE_URL; session role sigma_migrator)
--     sigma_app_login       -> sigma_app        (DATABASE_URL; the API)
--     sigma_reporting_login -> sigma_reporting  (REPORTING_DATABASE_URL)
--   Run db:bootstrap before this file; run this file as a superuser.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Isolated Bounded-Context Schemas (ADR 0003)
-- -----------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS "auth_schema";
CREATE SCHEMA IF NOT EXISTS "risk_schema";
CREATE SCHEMA IF NOT EXISTS "accounts_schema";
CREATE SCHEMA IF NOT EXISTS "ledger_schema";
CREATE SCHEMA IF NOT EXISTS "audit_schema";

-- -----------------------------------------------------------------------------
-- 2. Frozen Schema-Scoped Enumerations (docs/ui-ux/api_contract.md §6.1)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'auth_schema' AND t.typname = 'role_enum'
  ) THEN
    CREATE TYPE "auth_schema"."role_enum" AS ENUM ('CUSTOMER', 'BANK_STAFF', 'ADMIN_AUDITOR');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'auth_schema' AND t.typname = 'user_auth_status_enum'
  ) THEN
    CREATE TYPE "auth_schema"."user_auth_status_enum" AS ENUM ('ACTIVE', 'LOCKED', 'FROZEN');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'risk_schema' AND t.typname = 'risk_tier_enum'
  ) THEN
    CREATE TYPE "risk_schema"."risk_tier_enum" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'accounts_schema' AND t.typname = 'account_type_enum'
  ) THEN
    CREATE TYPE "accounts_schema"."account_type_enum" AS ENUM ('CURRENT', 'SAVINGS');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'accounts_schema' AND t.typname = 'account_status_enum'
  ) THEN
    CREATE TYPE "accounts_schema"."account_status_enum" AS ENUM ('ACTIVE', 'FROZEN', 'CLOSED');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'ledger_schema' AND t.typname = 'transaction_type_enum'
  ) THEN
    CREATE TYPE "ledger_schema"."transaction_type_enum" AS ENUM (
      'DEPOSIT',
      'WITHDRAWAL',
      'TRANSFER',
      'PAYMENT',
      'INTEREST'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'ledger_schema' AND t.typname = 'transaction_status_enum'
  ) THEN
    CREATE TYPE "ledger_schema"."transaction_status_enum" AS ENUM (
      'PENDING_SETTLEMENT',
      'COMPLETED',
      'FAILED',
      'REVERSED'
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'ledger_schema' AND t.typname = 'journal_entry_side_enum'
  ) THEN
    CREATE TYPE "ledger_schema"."journal_entry_side_enum" AS ENUM ('DEBIT', 'CREDIT');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'ledger_schema' AND t.typname = 'gl_account_class_enum'
  ) THEN
    CREATE TYPE "ledger_schema"."gl_account_class_enum" AS ENUM ('ASSET', 'LIABILITY', 'INCOME', 'EXPENSE');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'audit_schema' AND t.typname = 'audit_outcome_enum'
  ) THEN
    CREATE TYPE "audit_schema"."audit_outcome_enum" AS ENUM ('SUCCESS', 'FAILURE');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'audit_schema' AND t.typname = 'outbox_status_enum'
  ) THEN
    CREATE TYPE "audit_schema"."outbox_status_enum" AS ENUM ('PENDING', 'PROCESSED', 'FAILED');
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 3. auth_schema Tables (Owner module: auth)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "auth_schema"."users" (
  "user_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "email" varchar(255) NOT NULL,
  "full_name" varchar(120) NOT NULL,
  -- AES-256-GCM ciphertext (`v1:<iv>:<tag>:<ciphertext>`), matching kyc_id_encrypted (F13).
  "phone_number" text NOT NULL,
  -- BCrypt cost-12 hash (60 chars); password input is capped at 72 UTF-8 bytes (F13).
  "password_hash" varchar(72) NOT NULL,
  "role" "auth_schema"."role_enum" NOT NULL,
  "auth_status" "auth_schema"."user_auth_status_enum" DEFAULT 'ACTIVE' NOT NULL,
  "mfa_enabled" boolean DEFAULT true NOT NULL,
  "kyc_verified" boolean DEFAULT false NOT NULL,
  "kyc_id_encrypted" text,
  "failed_login_count" integer DEFAULT 0 NOT NULL,
  "first_failed_login_at" timestamp with time zone,
  "locked_until" timestamp with time zone,
  "recovery_cooldown_until" timestamp with time zone,
  "version" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "failed_recovery_count" integer DEFAULT 0 NOT NULL,
  CONSTRAINT "uq_users_email" UNIQUE ("email"),
  CONSTRAINT "chk_users_email_lowercase" CHECK ("email" = lower("email")),
  CONSTRAINT "chk_users_failed_login_count_non_negative" CHECK ("failed_login_count" >= 0),
  CONSTRAINT "chk_users_failed_recovery_count_non_negative" CHECK ("failed_recovery_count" >= 0),
  CONSTRAINT "chk_users_version_positive" CHECK ("version" >= 1)
);

CREATE TABLE IF NOT EXISTS "auth_schema"."sessions" (
  "session_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "jti" uuid NOT NULL,
  "issued_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_active_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  CONSTRAINT "uq_sessions_jti" UNIQUE ("jti"),
  CONSTRAINT "sessions_user_id_users_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth_schema"."users" ("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_sessions_expires_after_issued" CHECK ("expires_at" > "issued_at")
);

CREATE INDEX IF NOT EXISTS "idx_sessions_user_revoked"
  ON "auth_schema"."sessions" USING btree ("user_id", "revoked_at");

CREATE TABLE IF NOT EXISTS "auth_schema"."mfa_factors" (
  "mfa_factor_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "factor_type" varchar(16) DEFAULT 'TOTP' NOT NULL,
  "mfa_secret_encrypted" text NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "verified_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "mfa_factors_user_id_users_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth_schema"."users" ("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_mfa_factors_type" CHECK ("factor_type" IN ('TOTP'))
);

CREATE INDEX IF NOT EXISTS "idx_mfa_factors_user_active"
  ON "auth_schema"."mfa_factors" USING btree ("user_id")
  WHERE ("is_active" = true);

CREATE TABLE IF NOT EXISTS "auth_schema"."password_history" (
  "password_history_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "password_hash" varchar(72) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "password_history_user_id_users_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth_schema"."users" ("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX IF NOT EXISTS "idx_password_history_user_created"
  ON "auth_schema"."password_history" USING btree ("user_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "auth_schema"."recovery_tokens" (
  "recovery_token_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "reset_token_hash" char(64) NOT NULL,
  "purpose" varchar(32) NOT NULL,
  "failed_attempts" integer DEFAULT 0 NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "uq_recovery_tokens_hash" UNIQUE ("reset_token_hash"),
  CONSTRAINT "recovery_tokens_user_id_users_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth_schema"."users" ("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_recovery_tokens_failed_attempts_non_negative" CHECK ("failed_attempts" >= 0),
  CONSTRAINT "chk_recovery_tokens_expires_after_created" CHECK ("expires_at" > "created_at")
);

CREATE INDEX IF NOT EXISTS "idx_recovery_tokens_user_expires"
  ON "auth_schema"."recovery_tokens" USING btree ("user_id", "expires_at");

-- Single-use 10-character MFA backup codes (SR-1.4, F13).
-- `backup_code_hash` MUST be HMAC-SHA256(BACKUP_CODE_PEPPER, normalized_code) lowercase hex
-- (never unsalted SHA-256).
CREATE TABLE IF NOT EXISTS "auth_schema"."mfa_backup_codes" (
  "backup_code_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "backup_code_hash" char(64) NOT NULL,
  "used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "mfa_backup_codes_user_id_users_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth_schema"."users" ("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_mfa_backup_codes_hash_hex" CHECK ("backup_code_hash" ~ '^[0-9a-f]{64}$')
);

CREATE INDEX IF NOT EXISTS "idx_mfa_backup_codes_user_unused"
  ON "auth_schema"."mfa_backup_codes" USING btree ("user_id")
  WHERE ("used_at" IS NULL);

-- -----------------------------------------------------------------------------
-- 4. risk_schema Tables (Owner module: risk)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "risk_schema"."trust_profiles" (
  "risk_profile_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "trust_score" integer NOT NULL,
  "risk_tier" "risk_schema"."risk_tier_enum" NOT NULL,
  "kyc_score" integer NOT NULL,
  "credit_score" integer NOT NULL,
  "tenure_score" integer NOT NULL,
  "penalty_flags" integer DEFAULT 0 NOT NULL,
  "probability_of_default" numeric(6, 4) NOT NULL,
  "loss_given_default" numeric(6, 4) DEFAULT '0.7500' NOT NULL,
  "consecutive_negative_cycles" integer DEFAULT 0 NOT NULL,
  "overdraft_suspended" boolean DEFAULT false NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "evaluated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_evaluated_cycle" char(7),
  CONSTRAINT "uq_trust_profiles_user_id" UNIQUE ("user_id"),
  CONSTRAINT "chk_trust_profiles_trust_score_range" CHECK ("trust_score" BETWEEN 0 AND 100),
  CONSTRAINT "chk_trust_profiles_kyc_score_range" CHECK ("kyc_score" BETWEEN 0 AND 40),
  CONSTRAINT "chk_trust_profiles_credit_score_range" CHECK ("credit_score" BETWEEN 0 AND 35),
  CONSTRAINT "chk_trust_profiles_tenure_score_range" CHECK ("tenure_score" BETWEEN 0 AND 25),
  CONSTRAINT "chk_trust_profiles_penalty_flags_non_negative" CHECK ("penalty_flags" >= 0),
  CONSTRAINT "chk_trust_profiles_pd_valid" CHECK ("probability_of_default" IN (0.0200, 0.1000, 0.2500, 0.5000)),
  CONSTRAINT "chk_trust_profiles_lgd_fixed" CHECK ("loss_given_default" = 0.7500),
  CONSTRAINT "chk_trust_profiles_negative_cycles_non_negative" CHECK ("consecutive_negative_cycles" >= 0),
  CONSTRAINT "chk_trust_profiles_version_positive" CHECK ("version" >= 1),
  CONSTRAINT "chk_trust_profiles_last_evaluated_cycle_format" CHECK ("last_evaluated_cycle" IS NULL OR "last_evaluated_cycle" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);

CREATE TABLE IF NOT EXISTS "risk_schema"."risk_evaluations" (
  "evaluation_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "risk_profile_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "account_id" uuid,
  "trigger_reason" varchar(64) NOT NULL,
  "kyc_score" integer NOT NULL,
  "credit_score" integer NOT NULL,
  "tenure_score" integer NOT NULL,
  "penalty_flags" integer NOT NULL,
  "trust_score" integer NOT NULL,
  "risk_tier" "risk_schema"."risk_tier_enum" NOT NULL,
  "assigned_overdraft_limit" numeric(19, 4) NOT NULL,
  "evaluated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "fk_risk_evaluations_risk_profile_id" FOREIGN KEY ("risk_profile_id") REFERENCES "risk_schema"."trust_profiles" ("risk_profile_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_risk_evaluations_trust_score_range" CHECK ("trust_score" BETWEEN 0 AND 100),
  CONSTRAINT "chk_risk_evaluations_kyc_score_range" CHECK ("kyc_score" BETWEEN 0 AND 40),
  CONSTRAINT "chk_risk_evaluations_credit_score_range" CHECK ("credit_score" BETWEEN 0 AND 35),
  CONSTRAINT "chk_risk_evaluations_tenure_score_range" CHECK ("tenure_score" BETWEEN 0 AND 25),
  CONSTRAINT "chk_risk_evaluations_penalty_flags_non_negative" CHECK ("penalty_flags" >= 0),
  CONSTRAINT "chk_risk_evaluations_assigned_overdraft_non_negative" CHECK ("assigned_overdraft_limit" >= 0)
);

CREATE INDEX IF NOT EXISTS "idx_risk_evaluations_user_evaluated"
  ON "risk_schema"."risk_evaluations" USING btree ("user_id", "evaluated_at" DESC);

CREATE TABLE IF NOT EXISTS "risk_schema"."el_nrp_snapshots" (
  "snapshot_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "risk_profile_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "account_id" uuid NOT NULL,
  "billing_cycle" char(7) NOT NULL,
  "probability_of_default" numeric(6, 4) NOT NULL,
  "exposure_at_default" numeric(19, 4) NOT NULL,
  "loss_given_default" numeric(6, 4) NOT NULL,
  "expected_loss" numeric(19, 4) NOT NULL,
  "gross_profit" numeric(19, 4) NOT NULL,
  "net_risk_adjusted_profit" numeric(19, 4) NOT NULL,
  "overdraft_suspended" boolean DEFAULT false NOT NULL,
  "evaluated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "trust_score" integer NOT NULL,
  "risk_tier" "risk_schema"."risk_tier_enum" NOT NULL,
  "consecutive_negative_cycles" integer DEFAULT 0 NOT NULL,
  CONSTRAINT "uq_el_nrp_snapshots_account_cycle" UNIQUE ("account_id", "billing_cycle"),
  CONSTRAINT "fk_el_nrp_snapshots_risk_profile_id" FOREIGN KEY ("risk_profile_id") REFERENCES "risk_schema"."trust_profiles" ("risk_profile_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_el_nrp_snapshots_billing_cycle_format" CHECK ("billing_cycle" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT "chk_el_nrp_snapshots_ead_non_negative" CHECK ("exposure_at_default" >= 0),
  CONSTRAINT "chk_el_nrp_snapshots_el_non_negative" CHECK ("expected_loss" >= 0),
  CONSTRAINT "chk_el_nrp_snapshots_pd_valid" CHECK ("probability_of_default" IN (0.0200, 0.1000, 0.2500, 0.5000)),
  CONSTRAINT "chk_el_nrp_snapshots_lgd_fixed" CHECK ("loss_given_default" = 0.7500),
  CONSTRAINT "chk_el_nrp_snapshots_trust_score_range" CHECK ("trust_score" >= 0 AND "trust_score" <= 100),
  CONSTRAINT "chk_el_nrp_snapshots_negative_cycles_non_negative" CHECK ("consecutive_negative_cycles" >= 0)
);

CREATE INDEX IF NOT EXISTS "idx_el_nrp_snapshots_user_cycle"
  ON "risk_schema"."el_nrp_snapshots" USING btree ("user_id", "billing_cycle" DESC);

-- -----------------------------------------------------------------------------
-- 5. accounts_schema Tables (Owner module: accounts)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "accounts_schema"."accounts" (
  "account_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "account_number" varchar(24) NOT NULL,
  "user_id" uuid NOT NULL,
  "account_type" "accounts_schema"."account_type_enum" NOT NULL,
  "status" "accounts_schema"."account_status_enum" DEFAULT 'ACTIVE' NOT NULL,
  "currency" char(3) DEFAULT 'USD' NOT NULL,
  "balance" numeric(19, 4) DEFAULT '0.0000' NOT NULL,
  "overdraft_limit" numeric(19, 4) DEFAULT '0.0000' NOT NULL,
  "min_balance_floor" numeric(19, 4) DEFAULT '0.0000' NOT NULL,
  "interest_rate" numeric(6, 4) DEFAULT '0.0000' NOT NULL,
  "freeze_reason_code" varchar(64),
  "version" integer DEFAULT 1 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "uq_accounts_account_number" UNIQUE ("account_number"),
  CONSTRAINT "fk_accounts_user_id" FOREIGN KEY ("user_id") REFERENCES "auth_schema"."users" ("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_accounts_overdraft_non_negative" CHECK ("overdraft_limit" >= 0),
  CONSTRAINT "chk_accounts_min_balance_floor_non_negative" CHECK ("min_balance_floor" >= 0),
  CONSTRAINT "chk_accounts_interest_rate_non_negative" CHECK ("interest_rate" >= 0),
  CONSTRAINT "chk_accounts_currency_usd" CHECK ("currency" = 'USD'),
  CONSTRAINT "chk_accounts_version_positive" CHECK ("version" >= 1),
  CONSTRAINT "chk_accounts_savings_no_overdraft" CHECK ("account_type" <> 'SAVINGS' OR "overdraft_limit" = 0),
  CONSTRAINT "chk_accounts_savings_min_floor" CHECK ("account_type" <> 'SAVINGS' OR "min_balance_floor" >= 100.0000)
);

CREATE INDEX IF NOT EXISTS "idx_accounts_user_id"
  ON "accounts_schema"."accounts" USING btree ("user_id");

-- Retired static floor CHECKs (#67): re-running this file on an older database
-- converges it on the debit-only trigger in section 8.
ALTER TABLE "accounts_schema"."accounts" DROP CONSTRAINT IF EXISTS "chk_accounts_balance_within_overdraft";
ALTER TABLE "accounts_schema"."accounts" DROP CONSTRAINT IF EXISTS "chk_accounts_savings_balance_floor";

CREATE TABLE IF NOT EXISTS "accounts_schema"."account_daily_balances" (
  "daily_balance_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "account_id" uuid NOT NULL,
  "balance_date" date NOT NULL,
  "min_daily_balance" numeric(19, 4) NOT NULL,
  "closing_balance" numeric(19, 4) NOT NULL,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "uq_account_daily_balances_account_date" UNIQUE ("account_id", "balance_date"),
  CONSTRAINT "account_daily_balances_account_id_accounts_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "accounts_schema"."accounts" ("account_id") ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE INDEX IF NOT EXISTS "idx_account_daily_balances_account_date_desc"
  ON "accounts_schema"."account_daily_balances" USING btree ("account_id", "balance_date" DESC);

-- -----------------------------------------------------------------------------
-- 6. ledger_schema Tables (Owner module: accounts)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "ledger_schema"."idempotency_keys" (
  "idempotency_record_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "method" varchar(10) NOT NULL,
  "path" varchar(255) NOT NULL,
  "idempotency_key" uuid NOT NULL,
  "request_hash" char(64) NOT NULL,
  "response_status" smallint NOT NULL,
  "response_body" jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  CONSTRAINT "uq_idempotency_keys_scope" UNIQUE ("user_id", "method", "path", "idempotency_key"),
  CONSTRAINT "chk_idempotency_keys_expires_after_created" CHECK ("expires_at" > "created_at"),
  CONSTRAINT "chk_idempotency_keys_status_range" CHECK ("response_status" BETWEEN 100 AND 599),
  CONSTRAINT "chk_idempotency_keys_request_hash_hex" CHECK ("request_hash" ~ '^[0-9a-f]{64}$')
);

CREATE INDEX IF NOT EXISTS "idx_idempotency_keys_expires_at"
  ON "ledger_schema"."idempotency_keys" USING btree ("expires_at");

CREATE TABLE IF NOT EXISTS "ledger_schema"."merchants" (
  "merchant_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "merchant_code" varchar(32) NOT NULL,
  "name" varchar(120) NOT NULL,
  "category" varchar(64) NOT NULL,
  "fee_amount" numeric(19, 4) DEFAULT '0.0000' NOT NULL,
  "currency" char(3) DEFAULT 'USD' NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "uq_merchants_merchant_code" UNIQUE ("merchant_code"),
  CONSTRAINT "chk_merchants_fee_non_negative" CHECK ("fee_amount" >= 0),
  CONSTRAINT "chk_merchants_currency_usd" CHECK ("currency" = 'USD')
);

CREATE INDEX IF NOT EXISTS "idx_merchants_active"
  ON "ledger_schema"."merchants" USING btree ("is_active")
  WHERE ("is_active" = true);

CREATE TABLE IF NOT EXISTS "ledger_schema"."ledger_transactions" (
  "transaction_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "source_account_id" uuid,
  "destination_account_id" uuid,
  "merchant_id" uuid,
  "transaction_type" "ledger_schema"."transaction_type_enum" NOT NULL,
  "status" "ledger_schema"."transaction_status_enum" NOT NULL,
  "amount" numeric(19, 4) NOT NULL,
  "fee_amount" numeric(19, 4) DEFAULT '0.0000' NOT NULL,
  "currency" char(3) DEFAULT 'USD' NOT NULL,
  "reference_note" varchar(140),
  "aml_flagged" boolean DEFAULT false NOT NULL,
  "idempotency_key" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "settled_at" timestamp with time zone,
  "reversed_transaction_id" uuid,
  CONSTRAINT "ledger_transactions_merchant_id_merchants_merchant_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "ledger_schema"."merchants" ("merchant_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "ledger_transactions_source_account_id_accounts_account_id_fk" FOREIGN KEY ("source_account_id") REFERENCES "accounts_schema"."accounts" ("account_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_ledger_tx_destination_account" FOREIGN KEY ("destination_account_id") REFERENCES "accounts_schema"."accounts" ("account_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "fk_ledger_tx_reversed_tx_id" FOREIGN KEY ("reversed_transaction_id") REFERENCES "ledger_schema"."ledger_transactions" ("transaction_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_ledger_transactions_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "chk_ledger_transactions_fee_non_negative" CHECK ("fee_amount" >= 0),
  CONSTRAINT "chk_ledger_transactions_currency_usd" CHECK ("currency" = 'USD'),
  CONSTRAINT "chk_ledger_transactions_distinct_accounts" CHECK ("source_account_id" IS NULL OR "destination_account_id" IS NULL OR "source_account_id" <> "destination_account_id"),
  CONSTRAINT "chk_ledger_tx_reversed_not_self" CHECK ("reversed_transaction_id" IS NULL OR "reversed_transaction_id" <> "transaction_id"),
  CONSTRAINT "chk_ledger_tx_reversed_requires_status" CHECK ("reversed_transaction_id" IS NULL OR "status" = 'REVERSED'),
  -- Customer accounts a type touches (api_contract.md §6.5); GL legs live in journal_entries.
  CONSTRAINT "chk_ledger_transactions_shape_by_type" CHECK (
    ("transaction_type" IN ('DEPOSIT', 'INTEREST') AND "source_account_id" IS NULL AND "destination_account_id" IS NOT NULL AND "merchant_id" IS NULL)
    OR ("transaction_type" = 'WITHDRAWAL' AND "source_account_id" IS NOT NULL AND "destination_account_id" IS NULL AND "merchant_id" IS NULL)
    OR ("transaction_type" = 'TRANSFER' AND "source_account_id" IS NOT NULL AND "destination_account_id" IS NOT NULL AND "merchant_id" IS NULL)
    OR ("transaction_type" = 'PAYMENT' AND "source_account_id" IS NOT NULL AND "destination_account_id" IS NULL AND "merchant_id" IS NOT NULL)
  ),
  CONSTRAINT "chk_ledger_transactions_pending_only_payment" CHECK ("status" <> 'PENDING_SETTLEMENT' OR "transaction_type" = 'PAYMENT')
);

CREATE UNIQUE INDEX IF NOT EXISTS "uq_ledger_tx_reversed_tx_id"
  ON "ledger_schema"."ledger_transactions" USING btree ("reversed_transaction_id")
  WHERE ("reversed_transaction_id" IS NOT NULL);

CREATE INDEX IF NOT EXISTS "idx_ledger_tx_source_type_created"
  ON "ledger_schema"."ledger_transactions" USING btree ("source_account_id", "transaction_type", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_ledger_tx_destination_created"
  ON "ledger_schema"."ledger_transactions" USING btree ("destination_account_id", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_ledger_tx_aml_flagged"
  ON "ledger_schema"."ledger_transactions" USING btree ("created_at" DESC)
  WHERE ("aml_flagged" = true);

-- Internal chart of accounts (ADR 0012): the other leg of every posting that is
-- not customer-to-customer. Reference data only; no stored balance.
CREATE TABLE IF NOT EXISTS "ledger_schema"."gl_accounts" (
  "gl_account_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "gl_code" varchar(32) NOT NULL,
  "name" varchar(120) NOT NULL,
  "gl_class" "ledger_schema"."gl_account_class_enum" NOT NULL,
  "currency" char(3) DEFAULT 'USD' NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "uq_gl_accounts_gl_code" UNIQUE ("gl_code"),
  CONSTRAINT "chk_gl_accounts_gl_code_format" CHECK ("gl_code" ~ '^[A-Z][A-Z0-9_]*$'),
  CONSTRAINT "chk_gl_accounts_currency_usd" CHECK ("currency" = 'USD')
);

INSERT INTO "ledger_schema"."gl_accounts" ("gl_account_id", "gl_code", "name", "gl_class")
VALUES
  ('0a000000-0000-4000-8000-000000000001', 'CASH_CLEARING', 'Cash and external funds clearing', 'ASSET'),
  ('0a000000-0000-4000-8000-000000000002', 'MERCHANT_SETTLEMENT', 'Payments owed to merchants via the gateway', 'LIABILITY'),
  ('0a000000-0000-4000-8000-000000000003', 'FEE_INCOME', 'Payment fee income', 'INCOME'),
  ('0a000000-0000-4000-8000-000000000004', 'INTEREST_EXPENSE', 'Savings interest expense', 'EXPENSE')
ON CONFLICT ("gl_account_id") DO NOTHING;

-- One leg names exactly one account: a customer account (credit raises its
-- balance, debit lowers it) or an internal GL account (no balance_after).
CREATE TABLE IF NOT EXISTS "ledger_schema"."journal_entries" (
  "journal_entry_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "transaction_id" uuid NOT NULL,
  "account_id" uuid,
  "side" "ledger_schema"."journal_entry_side_enum" NOT NULL,
  "amount" numeric(19, 4) NOT NULL,
  "balance_after" numeric(19, 4),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "gl_account_id" uuid,
  CONSTRAINT "fk_journal_entries_transaction_id" FOREIGN KEY ("transaction_id") REFERENCES "ledger_schema"."ledger_transactions" ("transaction_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "journal_entries_account_id_accounts_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "accounts_schema"."accounts" ("account_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "journal_entries_gl_account_id_gl_accounts_gl_account_id_fk" FOREIGN KEY ("gl_account_id") REFERENCES "ledger_schema"."gl_accounts" ("gl_account_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_journal_entries_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "chk_journal_entries_exactly_one_account" CHECK (num_nonnulls("account_id", "gl_account_id") = 1),
  CONSTRAINT "chk_journal_entries_balance_after_customer_only" CHECK (("account_id" IS NULL) = ("balance_after" IS NULL))
);

CREATE INDEX IF NOT EXISTS "idx_journal_entries_transaction_id"
  ON "ledger_schema"."journal_entries" USING btree ("transaction_id");

CREATE INDEX IF NOT EXISTS "idx_journal_entries_account_created"
  ON "ledger_schema"."journal_entries" USING btree ("account_id", "created_at" DESC, "journal_entry_id" DESC);

CREATE INDEX IF NOT EXISTS "idx_journal_entries_gl_account_created"
  ON "ledger_schema"."journal_entries" USING btree ("gl_account_id", "created_at" DESC)
  WHERE ("gl_account_id" IS NOT NULL);

CREATE TABLE IF NOT EXISTS "ledger_schema"."payment_holds" (
  "payment_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "transaction_id" uuid NOT NULL,
  "source_account_id" uuid NOT NULL,
  "merchant_id" uuid NOT NULL,
  "invoice_reference" varchar(64) NOT NULL,
  "amount" numeric(19, 4) NOT NULL,
  "fee_amount" numeric(19, 4) DEFAULT '0.0000' NOT NULL,
  "status" "ledger_schema"."transaction_status_enum" NOT NULL,
  "gateway_reference" varchar(128),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "settled_at" timestamp with time zone,
  CONSTRAINT "uq_payment_holds_transaction_id" UNIQUE ("transaction_id"),
  CONSTRAINT "fk_payment_holds_transaction_id" FOREIGN KEY ("transaction_id") REFERENCES "ledger_schema"."ledger_transactions" ("transaction_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "payment_holds_merchant_id_merchants_merchant_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "ledger_schema"."merchants" ("merchant_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "payment_holds_source_account_id_accounts_account_id_fk" FOREIGN KEY ("source_account_id") REFERENCES "accounts_schema"."accounts" ("account_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_payment_holds_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "chk_payment_holds_fee_non_negative" CHECK ("fee_amount" >= 0)
);

CREATE INDEX IF NOT EXISTS "idx_payment_holds_source_pending"
  ON "ledger_schema"."payment_holds" USING btree ("source_account_id")
  WHERE ("status" = 'PENDING_SETTLEMENT');

-- -----------------------------------------------------------------------------
-- 7. audit_schema Tables (Owner module: outbox)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "audit_schema"."outbox_events" (
  "outbox_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "seq_no" bigint GENERATED ALWAYS AS IDENTITY (SEQUENCE NAME "audit_schema"."outbox_events_seq_no_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  "event_id" uuid NOT NULL,
  "aggregate_type" varchar(48) NOT NULL,
  "aggregate_id" uuid NOT NULL,
  "event_type" varchar(64) NOT NULL,
  "payload" jsonb NOT NULL,
  "status" "audit_schema"."outbox_status_enum" DEFAULT 'PENDING' NOT NULL,
  "retry_count" integer DEFAULT 0 NOT NULL,
  "next_retry_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "processed_at" timestamp with time zone,
  CONSTRAINT "uq_outbox_events_seq_no" UNIQUE ("seq_no"),
  CONSTRAINT "uq_outbox_events_event_id" UNIQUE ("event_id"),
  CONSTRAINT "chk_outbox_events_retry_count_non_negative" CHECK ("retry_count" >= 0)
);

CREATE INDEX IF NOT EXISTS "idx_outbox_events_pending_poll"
  ON "audit_schema"."outbox_events" USING btree ("seq_no")
  WHERE ("status" = 'PENDING');

CREATE TABLE IF NOT EXISTS "audit_schema"."audit_logs" (
  "audit_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "chain_seq" bigint GENERATED ALWAYS AS IDENTITY (SEQUENCE NAME "audit_schema"."audit_logs_chain_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  "event_id" uuid NOT NULL,
  "actor_id" uuid,
  "account_id" uuid,
  "occurred_at" timestamp with time zone NOT NULL,
  "role" varchar(32),
  "action" varchar(64) NOT NULL,
  "resource_type" varchar(48),
  "resource_id" uuid,
  "amount" numeric(19, 4),
  "outcome" "audit_schema"."audit_outcome_enum" NOT NULL,
  "reason_code" varchar(64),
  "request_id" varchar(64) NOT NULL,
  "prev_hash" char(64) NOT NULL,
  "entry_hash" char(64) NOT NULL,
  CONSTRAINT "uq_audit_logs_chain_seq" UNIQUE ("chain_seq"),
  -- Unique idempotency key intentionally without a physical FK to outbox_events so
  -- processed outbox rows can be pruned without blocking 7-year audit retention (ADR 0005).
  CONSTRAINT "uq_audit_logs_event_id" UNIQUE ("event_id"),
  CONSTRAINT "uq_audit_logs_entry_hash" UNIQUE ("entry_hash"),
  CONSTRAINT "chk_audit_logs_prev_hash_hex" CHECK ("prev_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "chk_audit_logs_entry_hash_hex" CHECK ("entry_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "chk_audit_logs_role_valid" CHECK ("role" IS NULL OR "role" IN ('CUSTOMER', 'BANK_STAFF', 'ADMIN_AUDITOR'))
);

ALTER TABLE "audit_schema"."audit_logs" DROP CONSTRAINT IF EXISTS "audit_logs_event_id_outbox_events_event_id_fk";

CREATE INDEX IF NOT EXISTS "idx_audit_logs_occurred_desc"
  ON "audit_schema"."audit_logs" USING btree ("occurred_at" DESC, "audit_id" DESC);

CREATE INDEX IF NOT EXISTS "idx_audit_logs_actor_occurred"
  ON "audit_schema"."audit_logs" USING btree ("actor_id", "occurred_at" DESC);

CREATE TABLE IF NOT EXISTS "audit_schema"."login_logs" (
  "login_log_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid,
  "email_attempted" varchar(255) NOT NULL,
  "outcome" "audit_schema"."audit_outcome_enum" NOT NULL,
  "failure_reason" varchar(64),
  "ip_address" inet NOT NULL,
  "user_agent" varchar(255),
  "request_id" varchar(64) NOT NULL,
  "occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_login_logs_user_occurred"
  ON "audit_schema"."login_logs" USING btree ("user_id", "occurred_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_login_logs_email_occurred"
  ON "audit_schema"."login_logs" USING btree ("email_attempted", "occurred_at" DESC);

-- -----------------------------------------------------------------------------
-- 8. Ledger Integrity: Debit Floor, Opening Floor, Reconciliation, Double Entry
--    (DR-2, SR-2.2, SR-2.3, SR-2.4, SR-3.5, ADR 0007, ADR 0012)
--    Sign convention: customer balance = Σ credits − Σ debits.
--    SQLSTATE 23514 constraint -> ERR_* mapping for the accounts infrastructure:
--      trg_accounts_debit_within_floor       -> 422 ERR_INSUFFICIENT_FUNDS
--      trg_accounts_opening_floor            -> 422 ERR_MIN_BALANCE_FLOOR
--      trg_ledger_transactions_double_entry  -> 500 ERR_TX_ROLLBACK
--      trg_accounts_balance_matches_journal  -> 500 ERR_TX_ROLLBACK
-- -----------------------------------------------------------------------------
-- 8a. Effective balance floor of a customer account (SR-2.2, SR-2.3).
CREATE OR REPLACE FUNCTION "accounts_schema"."fn_account_floor"(
  p_account_type "accounts_schema"."account_type_enum",
  p_status "accounts_schema"."account_status_enum",
  p_overdraft_limit numeric,
  p_min_balance_floor numeric
)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_account_type = 'SAVINGS' AND p_status <> 'CLOSED' THEN p_min_balance_floor
    ELSE -p_overdraft_limit
  END;
$$;

-- 8b. Debit backstop (#67, #103), now UPDATE-only: opening balances come from journal
--     postings in the opening transaction and are checked at COMMIT (section 8c).
CREATE OR REPLACE FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_hold_id_text text;
  v_consumed text;
  v_hold_id uuid;
BEGIN
  IF NEW."balance" >= OLD."balance"
    OR NEW."balance" >= "accounts_schema"."fn_account_floor"(
      NEW."account_type", NEW."status", NEW."overdraft_limit", NEW."min_balance_floor"
    ) THEN
    RETURN NEW;
  END IF;

  -- Forced post: settlement of a specific hold authorized earlier (SR-3.5, ADR 0007).
  -- Caller MUST set `SET LOCAL sigma.settling_payment_hold_id = '<payment_id>'`.
  -- Exemption is single-use per transaction and verified at COMMIT.
  v_hold_id_text := NULLIF(current_setting('sigma.settling_payment_hold_id', true), '');
  v_consumed := COALESCE(current_setting('sigma.settling_payment_hold_consumed', true), '');

  IF v_hold_id_text IS NOT NULL
    AND v_consumed = ''
    AND v_hold_id_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  THEN
    SELECT ph."payment_id"
      INTO v_hold_id
      FROM "ledger_schema"."payment_holds" ph
     WHERE ph."payment_id" = v_hold_id_text::uuid
       AND ph."source_account_id" = NEW."account_id"
       AND ph."status" = 'PENDING_SETTLEMENT'
       AND ph."amount" + ph."fee_amount" = OLD."balance" - NEW."balance"
     FOR UPDATE;

    IF FOUND THEN
      PERFORM set_config('sigma.settling_payment_hold_consumed', v_hold_id::text, true);
      RETURN NEW;
    END IF;
  END IF;

  RAISE EXCEPTION 'Debit floor violated on account %', NEW."account_id"
    USING
      ERRCODE = 'check_violation',
      CONSTRAINT = 'trg_accounts_debit_within_floor',
      SCHEMA = 'accounts_schema',
      TABLE = 'accounts';
END;
$$;
DROP TRIGGER IF EXISTS "trg_accounts_debit_within_floor" ON "accounts_schema"."accounts";
CREATE TRIGGER "trg_accounts_debit_within_floor"
BEFORE UPDATE OF "balance" ON "accounts_schema"."accounts"
FOR EACH ROW
EXECUTE FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"();

CREATE OR REPLACE FUNCTION "accounts_schema"."fn_verify_payment_hold_settlement"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_consumed text;
  v_hold record;
BEGIN
  v_consumed := NULLIF(current_setting('sigma.settling_payment_hold_consumed', true), '');
  IF v_consumed IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT
    ph."source_account_id",
    ph."status" AS "hold_status",
    lt."status" AS "tx_status",
    lt."transaction_type"
    INTO v_hold
    FROM "ledger_schema"."payment_holds" ph
    JOIN "ledger_schema"."ledger_transactions" lt
      ON lt."transaction_id" = ph."transaction_id"
   WHERE ph."payment_id" = v_consumed::uuid;

  IF FOUND AND v_hold."source_account_id" <> NEW."account_id" THEN
    RETURN NULL;
  END IF;

  IF NOT FOUND
    OR v_hold."hold_status" <> 'COMPLETED'
    OR v_hold."tx_status" <> 'COMPLETED'
    OR v_hold."transaction_type" <> 'PAYMENT'
  THEN
    RAISE EXCEPTION 'Payment hold % was not finalized to COMPLETED in the settlement transaction', v_consumed
      USING
        ERRCODE = 'check_violation',
        CONSTRAINT = 'trg_accounts_debit_within_floor',
        SCHEMA = 'accounts_schema',
        TABLE = 'accounts';
  END IF;

  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS "trg_accounts_verify_hold_settlement" ON "accounts_schema"."accounts";
CREATE CONSTRAINT TRIGGER "trg_accounts_verify_hold_settlement"
AFTER UPDATE OF "balance" ON "accounts_schema"."accounts"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "accounts_schema"."fn_verify_payment_hold_settlement"();

-- 8c. Opening floor at COMMIT: an account opened in this transaction must end
--     the transaction at or above its floor (UC-02 4a: Savings opening >= B_min).
CREATE OR REPLACE FUNCTION "accounts_schema"."fn_enforce_account_opening_floor"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_account record;
BEGIN
  SELECT a."balance", a."account_type", a."status", a."overdraft_limit", a."min_balance_floor"
  INTO v_account
  FROM "accounts_schema"."accounts" a
  WHERE a."account_id" = NEW."account_id";

  IF FOUND AND v_account."balance" < "accounts_schema"."fn_account_floor"(
    v_account."account_type", v_account."status", v_account."overdraft_limit", v_account."min_balance_floor"
  ) THEN
    RAISE EXCEPTION 'Opening balance below floor on account %', NEW."account_id"
      USING
        ERRCODE = 'check_violation',
        CONSTRAINT = 'trg_accounts_opening_floor',
        SCHEMA = 'accounts_schema',
        TABLE = 'accounts';
  END IF;

  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS "trg_accounts_opening_floor" ON "accounts_schema"."accounts";
CREATE CONSTRAINT TRIGGER "trg_accounts_opening_floor"
AFTER INSERT ON "accounts_schema"."accounts"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "accounts_schema"."fn_enforce_account_opening_floor"();

-- 8d. Immutable-Column & Status-Transition Triggers (ADR 0003, #74, #103)
-- Defence in depth behind the column-level grants: reject changes to financial
-- and ownership columns for every role, owner included. Corrections are new
-- compensating rows. The accounts context owns accounts_schema and
-- ledger_schema, so both use the ledger_schema copy of the function.
CREATE OR REPLACE FUNCTION "ledger_schema"."fn_reject_immutable_column_update"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_old jsonb := to_jsonb(OLD);
  v_new jsonb := to_jsonb(NEW);
  v_column text;
BEGIN
  FOREACH v_column IN ARRAY TG_ARGV LOOP
    IF NOT (v_old ? v_column) THEN
      RAISE EXCEPTION 'immutable-column trigger on %.% names unknown column %',
        TG_TABLE_SCHEMA, TG_TABLE_NAME, v_column
        USING ERRCODE = 'undefined_column';
    END IF;
    IF (v_old -> v_column) IS DISTINCT FROM (v_new -> v_column) THEN
      RAISE EXCEPTION 'column %.%.% is immutable', TG_TABLE_SCHEMA, TG_TABLE_NAME, v_column
        USING ERRCODE = 'integrity_constraint_violation',
              HINT = 'Record a compensating row instead of editing history (ADR 0003).';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "audit_schema"."fn_reject_immutable_column_update"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_old jsonb := to_jsonb(OLD);
  v_new jsonb := to_jsonb(NEW);
  v_column text;
BEGIN
  FOREACH v_column IN ARRAY TG_ARGV LOOP
    IF NOT (v_old ? v_column) THEN
      RAISE EXCEPTION 'immutable-column trigger on %.% names unknown column %',
        TG_TABLE_SCHEMA, TG_TABLE_NAME, v_column
        USING ERRCODE = 'undefined_column';
    END IF;
    IF (v_old -> v_column) IS DISTINCT FROM (v_new -> v_column) THEN
      RAISE EXCEPTION 'column %.%.% is immutable', TG_TABLE_SCHEMA, TG_TABLE_NAME, v_column
        USING ERRCODE = 'integrity_constraint_violation',
              HINT = 'Record a compensating row instead of editing history (ADR 0003).';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "risk_schema"."fn_reject_append_only_update"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'table %.% is append-only and cannot be updated', TG_TABLE_SCHEMA, TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation',
          HINT = 'Historical EL/NRP snapshots are immutable (ADR 0003).';
END;
$$;

DROP TRIGGER IF EXISTS "trg_accounts_immutable_columns" ON "accounts_schema"."accounts";

CREATE TRIGGER "trg_accounts_immutable_columns"
BEFORE UPDATE ON "accounts_schema"."accounts"
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_reject_immutable_column_update"(
  'account_id', 'account_number', 'user_id', 'account_type', 'currency', 'created_at'
);

DROP TRIGGER IF EXISTS "trg_ledger_transactions_immutable_columns" ON "ledger_schema"."ledger_transactions";

CREATE TRIGGER "trg_ledger_transactions_immutable_columns"
BEFORE UPDATE ON "ledger_schema"."ledger_transactions"
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_reject_immutable_column_update"(
  'transaction_id', 'source_account_id', 'destination_account_id', 'merchant_id',
  'reversed_transaction_id', 'transaction_type', 'amount', 'fee_amount', 'currency',
  'reference_note', 'aml_flagged', 'idempotency_key', 'created_at'
);

DROP TRIGGER IF EXISTS "trg_payment_holds_immutable_columns" ON "ledger_schema"."payment_holds";

CREATE TRIGGER "trg_payment_holds_immutable_columns"
BEFORE UPDATE ON "ledger_schema"."payment_holds"
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_reject_immutable_column_update"(
  'payment_id', 'transaction_id', 'source_account_id', 'merchant_id',
  'invoice_reference', 'amount', 'fee_amount', 'created_at'
);

DROP TRIGGER IF EXISTS "trg_outbox_events_immutable_columns" ON "audit_schema"."outbox_events";

CREATE TRIGGER "trg_outbox_events_immutable_columns"
BEFORE UPDATE ON "audit_schema"."outbox_events"
FOR EACH ROW
EXECUTE FUNCTION "audit_schema"."fn_reject_immutable_column_update"(
  'outbox_id', 'seq_no', 'event_id', 'aggregate_type', 'aggregate_id', 'event_type',
  'payload', 'created_at'
);

DROP TRIGGER IF EXISTS "trg_el_nrp_snapshots_append_only" ON "risk_schema"."el_nrp_snapshots";

CREATE TRIGGER "trg_el_nrp_snapshots_append_only"
BEFORE UPDATE ON "risk_schema"."el_nrp_snapshots"
FOR EACH ROW
EXECUTE FUNCTION "risk_schema"."fn_reject_append_only_update"();

CREATE OR REPLACE FUNCTION "ledger_schema"."fn_enforce_payment_hold_status_transition"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."status" = OLD."status" THEN
    RETURN NEW;
  END IF;

  IF (OLD."status" = 'PENDING_SETTLEMENT' AND NEW."status" IN ('COMPLETED', 'FAILED'))
    OR (OLD."status" = 'COMPLETED' AND NEW."status" = 'REVERSED')
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Invalid payment_holds status transition from % to % on payment %',
    OLD."status", NEW."status", OLD."payment_id"
    USING
      ERRCODE = 'check_violation',
      CONSTRAINT = 'trg_payment_holds_status_transition',
      SCHEMA = 'ledger_schema',
      TABLE = 'payment_holds';
END;
$$;
DROP TRIGGER IF EXISTS "trg_payment_holds_status_transition" ON "ledger_schema"."payment_holds";
CREATE TRIGGER "trg_payment_holds_status_transition"
BEFORE UPDATE OF "status" ON "ledger_schema"."payment_holds"
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_enforce_payment_hold_status_transition"();

CREATE OR REPLACE FUNCTION "ledger_schema"."fn_enforce_ledger_tx_status_transition"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."status" = OLD."status" THEN
    RETURN NEW;
  END IF;

  IF (OLD."status" = 'PENDING_SETTLEMENT' AND NEW."status" IN ('COMPLETED', 'FAILED'))
    OR (
      OLD."status" = 'COMPLETED'
      AND NEW."status" = 'REVERSED'
      AND OLD."reversed_transaction_id" IS NULL
    )
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Invalid ledger_transactions status transition from % to % on transaction %',
    OLD."status", NEW."status", OLD."transaction_id"
    USING
      ERRCODE = 'check_violation',
      CONSTRAINT = 'trg_ledger_tx_status_transition',
      SCHEMA = 'ledger_schema',
      TABLE = 'ledger_transactions';
END;
$$;
DROP TRIGGER IF EXISTS "trg_ledger_tx_status_transition" ON "ledger_schema"."ledger_transactions";
CREATE TRIGGER "trg_ledger_tx_status_transition"
BEFORE UPDATE OF "status" ON "ledger_schema"."ledger_transactions"
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_enforce_ledger_tx_status_transition"();

-- 8e. Reconciliation: a customer balance always equals its journal sum.
CREATE OR REPLACE FUNCTION "ledger_schema"."fn_assert_account_reconciled"(p_account_id uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_balance numeric(19, 4);
  v_journal_balance numeric;
BEGIN
  SELECT a."balance"
  INTO v_balance
  FROM "accounts_schema"."accounts" a
  WHERE a."account_id" = p_account_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT COALESCE(SUM(CASE WHEN je."side" = 'CREDIT' THEN je."amount" ELSE -je."amount" END), 0)
  INTO v_journal_balance
  FROM "ledger_schema"."journal_entries" je
  WHERE je."account_id" = p_account_id;

  IF v_balance <> v_journal_balance THEN
    RAISE EXCEPTION 'Balance of account % does not equal its journal sum', p_account_id
      USING
        ERRCODE = 'check_violation',
        CONSTRAINT = 'trg_accounts_balance_matches_journal',
        SCHEMA = 'accounts_schema',
        TABLE = 'accounts';
  END IF;
END;
$$;
CREATE OR REPLACE FUNCTION "accounts_schema"."fn_enforce_account_reconciled"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM "ledger_schema"."fn_assert_account_reconciled"(NEW."account_id");
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS "trg_accounts_balance_matches_journal" ON "accounts_schema"."accounts";
CREATE CONSTRAINT TRIGGER "trg_accounts_balance_matches_journal"
AFTER INSERT OR UPDATE OF "balance" ON "accounts_schema"."accounts"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "accounts_schema"."fn_enforce_account_reconciled"();

-- 8f. Double entry per ledger transaction, checked at COMMIT (DR-2, ADR 0012).
--     PENDING_SETTLEMENT / FAILED: no legs (a hold is a memo; a failure moves no money).
--     COMPLETED / original REVERSED (reversed_transaction_id IS NULL):
--       - at least two legs; Σ debits = Σ credits = amount + fee_amount;
--       - customer DEBIT legs only on source_account_id, totalling amount + fee_amount;
--       - customer CREDIT legs only on destination_account_id, totalling amount;
--       - no account (customer or GL) on both sides;
--       - if status = REVERSED, a paired compensating reversal row must exist;
--       - every customer account on the transaction reconciles with its journal sum.
--     Compensating REVERSED (reversed_transaction_id IS NOT NULL):
--       - references an original REVERSED row with matching economic terms;
--       - exact inverted legs (source CREDIT = amount + fee_amount, destination DEBIT = amount).
CREATE OR REPLACE FUNCTION "ledger_schema"."fn_assert_double_entry"(p_transaction_id uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_tx record;
  v_orig record;
  v_total numeric(19, 4);
  v_leg_count integer;
  v_debits numeric;
  v_credits numeric;
  v_source_debits numeric;
  v_destination_credits numeric;
  v_source_credits numeric;
  v_destination_debits numeric;
  v_misplaced_forward_legs integer;
  v_misplaced_reversal_legs integer;
  v_problem text;
BEGIN
  SELECT
    lt."status",
    lt."transaction_type",
    lt."amount",
    lt."fee_amount",
    lt."currency",
    lt."source_account_id",
    lt."destination_account_id",
    lt."merchant_id",
    lt."reversed_transaction_id"
    INTO v_tx
    FROM "ledger_schema"."ledger_transactions" lt
   WHERE lt."transaction_id" = p_transaction_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT
    COUNT(*),
    COALESCE(SUM(je."amount") FILTER (WHERE je."side" = 'DEBIT'), 0),
    COALESCE(SUM(je."amount") FILTER (WHERE je."side" = 'CREDIT'), 0),
    COALESCE(SUM(je."amount") FILTER (
      WHERE je."side" = 'DEBIT' AND je."account_id" = v_tx."source_account_id"
    ), 0),
    COALESCE(SUM(je."amount") FILTER (
      WHERE je."side" = 'CREDIT' AND je."account_id" = v_tx."destination_account_id"
    ), 0),
    COALESCE(SUM(je."amount") FILTER (
      WHERE je."side" = 'CREDIT' AND je."account_id" = v_tx."source_account_id"
    ), 0),
    COALESCE(SUM(je."amount") FILTER (
      WHERE je."side" = 'DEBIT' AND je."account_id" = v_tx."destination_account_id"
    ), 0),
    COUNT(*) FILTER (
      WHERE je."account_id" IS NOT NULL
        AND (
          (je."side" = 'DEBIT' AND je."account_id" IS DISTINCT FROM v_tx."source_account_id")
          OR (je."side" = 'CREDIT' AND je."account_id" IS DISTINCT FROM v_tx."destination_account_id")
        )
    ),
    COUNT(*) FILTER (
      WHERE je."account_id" IS NOT NULL
        AND (
          (je."side" = 'CREDIT' AND je."account_id" IS DISTINCT FROM v_tx."source_account_id")
          OR (je."side" = 'DEBIT' AND je."account_id" IS DISTINCT FROM v_tx."destination_account_id")
        )
    )
    INTO
      v_leg_count,
      v_debits,
      v_credits,
      v_source_debits,
      v_destination_credits,
      v_source_credits,
      v_destination_debits,
      v_misplaced_forward_legs,
      v_misplaced_reversal_legs
    FROM "ledger_schema"."journal_entries" je
   WHERE je."transaction_id" = p_transaction_id;

  v_total := v_tx."amount" + v_tx."fee_amount";

  IF v_tx."status" IN ('PENDING_SETTLEMENT', 'FAILED') THEN
    IF v_leg_count > 0 THEN
      v_problem := format('a %s transaction must not post journal legs', v_tx."status");
    END IF;
  ELSIF v_tx."reversed_transaction_id" IS NOT NULL THEN
    -- Compensating reversal row (ADR 0012 Option A): must reference an original
    -- REVERSED row with matching economic terms and post exact inverted legs.
    SELECT
      orig."status",
      orig."transaction_type",
      orig."amount",
      orig."fee_amount",
      orig."currency",
      orig."source_account_id",
      orig."destination_account_id",
      orig."merchant_id",
      orig."reversed_transaction_id"
      INTO v_orig
      FROM "ledger_schema"."ledger_transactions" orig
     WHERE orig."transaction_id" = v_tx."reversed_transaction_id";

    IF NOT FOUND THEN
      v_problem := 'reversed_transaction_id references a missing transaction';
    ELSIF v_orig."reversed_transaction_id" IS NOT NULL THEN
      v_problem := 'cannot reverse a compensating reversal transaction';
    ELSIF v_orig."status" <> 'REVERSED' THEN
      v_problem := format('original transaction must have status REVERSED, got %s', v_orig."status");
    ELSIF v_orig."transaction_type" <> v_tx."transaction_type"
      OR v_orig."source_account_id" IS DISTINCT FROM v_tx."source_account_id"
      OR v_orig."destination_account_id" IS DISTINCT FROM v_tx."destination_account_id"
      OR v_orig."merchant_id" IS DISTINCT FROM v_tx."merchant_id"
      OR v_orig."amount" <> v_tx."amount"
      OR v_orig."fee_amount" <> v_tx."fee_amount"
      OR v_orig."currency" <> v_tx."currency"
    THEN
      v_problem := 'compensating reversal terms do not match the original transaction';
    ELSIF v_leg_count < 2 THEN
      v_problem := format('%s journal leg(s); at least two are required', v_leg_count);
    ELSIF v_debits <> v_total OR v_credits <> v_total THEN
      v_problem := format('debits=%s credits=%s, expected %s each', v_debits, v_credits, v_total);
    ELSIF v_misplaced_reversal_legs > 0 THEN
      v_problem := 'a customer reversal leg is not on the transaction''s source (credit) or destination (debit) account';
    ELSIF v_tx."source_account_id" IS NOT NULL AND v_source_credits <> v_total THEN
      v_problem := format('reversal source credits=%s, expected %s', v_source_credits, v_total);
    ELSIF v_tx."destination_account_id" IS NOT NULL AND v_destination_debits <> v_tx."amount" THEN
      v_problem := format('reversal destination debits=%s, expected %s', v_destination_debits, v_tx."amount");
    ELSIF EXISTS (
      SELECT 1
        FROM "ledger_schema"."journal_entries" je
       WHERE je."transaction_id" = p_transaction_id
       GROUP BY je."account_id", je."gl_account_id"
      HAVING COUNT(DISTINCT je."side") > 1
    ) THEN
      v_problem := 'an account is both debited and credited';
    END IF;
  ELSE
    -- Forward posting (COMPLETED, or original row marked REVERSED with immutable forward legs).
    IF v_leg_count < 2 THEN
      v_problem := format('%s journal leg(s); at least two are required', v_leg_count);
    ELSIF v_debits <> v_total OR v_credits <> v_total THEN
      v_problem := format('debits=%s credits=%s, expected %s each', v_debits, v_credits, v_total);
    ELSIF v_misplaced_forward_legs > 0 THEN
      v_problem := 'a customer leg is not on the transaction''s source (debit) or destination (credit) account';
    ELSIF v_tx."source_account_id" IS NOT NULL AND v_source_debits <> v_total THEN
      v_problem := format('source debits=%s, expected %s', v_source_debits, v_total);
    ELSIF v_tx."destination_account_id" IS NOT NULL AND v_destination_credits <> v_tx."amount" THEN
      v_problem := format('destination credits=%s, expected %s', v_destination_credits, v_tx."amount");
    ELSIF EXISTS (
      SELECT 1
        FROM "ledger_schema"."journal_entries" je
       WHERE je."transaction_id" = p_transaction_id
       GROUP BY je."account_id", je."gl_account_id"
      HAVING COUNT(DISTINCT je."side") > 1
    ) THEN
      v_problem := 'an account is both debited and credited';
    ELSIF v_tx."status" = 'REVERSED' AND NOT EXISTS (
      SELECT 1
        FROM "ledger_schema"."ledger_transactions" rev
       WHERE rev."reversed_transaction_id" = p_transaction_id
         AND rev."status" = 'REVERSED'
    ) THEN
      v_problem := 'a REVERSED original transaction requires a paired compensating reversal transaction';
    END IF;
  END IF;

  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'DR-2 double entry violated for ledger transaction %: %', p_transaction_id, v_problem
      USING
        ERRCODE = 'check_violation',
        CONSTRAINT = 'trg_ledger_transactions_double_entry',
        SCHEMA = 'ledger_schema',
        TABLE = 'ledger_transactions';
  END IF;

  IF v_tx."source_account_id" IS NOT NULL THEN
    PERFORM "ledger_schema"."fn_assert_account_reconciled"(v_tx."source_account_id");
  END IF;
  IF v_tx."destination_account_id" IS NOT NULL THEN
    PERFORM "ledger_schema"."fn_assert_account_reconciled"(v_tx."destination_account_id");
  END IF;
END;
$$;
CREATE OR REPLACE FUNCTION "ledger_schema"."fn_enforce_double_entry"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE'
    OR (TG_OP = 'UPDATE' AND OLD."transaction_id" IS DISTINCT FROM NEW."transaction_id") THEN
    PERFORM "ledger_schema"."fn_assert_double_entry"(OLD."transaction_id");
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM "ledger_schema"."fn_assert_double_entry"(NEW."transaction_id");
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS "trg_journal_entries_zero_sum" ON "ledger_schema"."journal_entries";
DROP FUNCTION IF EXISTS "ledger_schema"."fn_enforce_double_entry_zero_sum"();
DROP TRIGGER IF EXISTS "trg_journal_entries_double_entry" ON "ledger_schema"."journal_entries";
CREATE CONSTRAINT TRIGGER "trg_journal_entries_double_entry"
AFTER INSERT OR UPDATE OR DELETE ON "ledger_schema"."journal_entries"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_enforce_double_entry"();
DROP TRIGGER IF EXISTS "trg_ledger_transactions_double_entry" ON "ledger_schema"."ledger_transactions";
CREATE CONSTRAINT TRIGGER "trg_ledger_transactions_double_entry"
AFTER INSERT OR UPDATE ON "ledger_schema"."ledger_transactions"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_enforce_double_entry"();

-- -----------------------------------------------------------------------------
-- 9. Read-Only Reporting Views (SR-4.2, SR-4.3, ADR 0003)
-- -----------------------------------------------------------------------------
DROP VIEW IF EXISTS "accounts_schema"."v_financial_summary";

CREATE OR REPLACE VIEW "ledger_schema"."v_financial_summary" AS
SELECT
  (lt."created_at" AT TIME ZONE 'UTC')::date AS "report_date",
  lt."transaction_type",
  lt."status",
  lt."currency",
  COUNT(*)::bigint AS "tx_count",
  COALESCE(SUM(lt."amount"), 0.0000)::numeric(19, 4) AS "total_amount",
  COALESCE(SUM(lt."fee_amount"), 0.0000)::numeric(19, 4) AS "total_fee_amount",
  COUNT(*) FILTER (WHERE lt."aml_flagged")::bigint AS "aml_flagged_count"
FROM "ledger_schema"."ledger_transactions" lt
WHERE lt."reversed_transaction_id" IS NULL
GROUP BY
  (lt."created_at" AT TIME ZONE 'UTC')::date,
  lt."transaction_type",
  lt."status",
  lt."currency";

CREATE OR REPLACE VIEW "audit_schema"."v_security_audit" AS
SELECT
  al."audit_id",
  al."chain_seq",
  al."event_id",
  al."occurred_at",
  al."actor_id",
  al."role",
  al."account_id",
  al."action",
  al."resource_type",
  al."resource_id",
  al."amount",
  al."outcome",
  al."reason_code",
  al."request_id",
  al."prev_hash",
  al."entry_hash",
  (al."action" = 'auth.lockout') AS "is_lockout",
  (al."action" IN ('auth.password_reset', 'auth.mfa_recovery')) AS "is_recovery_reset",
  (al."action" = 'aml.flagged') AS "is_aml_flag",
  (al."action" IN ('auth.unauthorized_access', 'auth.forbidden_resource', 'auth.forbidden_role')) AS "is_unauthorized_access"
FROM "audit_schema"."audit_logs" al;

DROP VIEW IF EXISTS "risk_schema"."v_risk_exposure";

CREATE VIEW "risk_schema"."v_risk_exposure" AS
SELECT
  tp."risk_profile_id",
  tp."user_id",
  tp."trust_score",
  tp."risk_tier",
  tp."kyc_score",
  tp."credit_score",
  tp."tenure_score",
  tp."penalty_flags",
  tp."probability_of_default",
  tp."loss_given_default",
  tp."consecutive_negative_cycles",
  tp."overdraft_suspended",
  tp."last_evaluated_cycle",
  tp."evaluated_at",
  COALESCE(acct_agg."account_count", 0)::bigint AS "account_count",
  COALESCE(acct_agg."active_account_count", 0)::bigint AS "active_account_count",
  COALESCE(acct_agg."total_balance", 0.0000)::numeric(19, 4) AS "total_balance",
  COALESCE(acct_agg."total_overdraft_limit", 0.0000)::numeric(19, 4) AS "total_overdraft_limit",
  latest_snap."billing_cycle",
  COALESCE(latest_snap."total_exposure_at_default", 0.0000)::numeric(19, 4) AS "total_exposure_at_default",
  COALESCE(latest_snap."total_expected_loss", 0.0000)::numeric(19, 4) AS "total_expected_loss",
  COALESCE(latest_snap."total_gross_profit", 0.0000)::numeric(19, 4) AS "total_gross_profit",
  COALESCE(latest_snap."total_net_risk_adjusted_profit", 0.0000)::numeric(19, 4) AS "total_net_risk_adjusted_profit"
FROM "risk_schema"."trust_profiles" tp
LEFT JOIN (
  SELECT
    acc."user_id",
    COUNT(*)::bigint AS "account_count",
    COUNT(*) FILTER (WHERE acc."status" = 'ACTIVE')::bigint AS "active_account_count",
    COALESCE(SUM(acc."balance"), 0.0000)::numeric(19, 4) AS "total_balance",
    COALESCE(SUM(acc."overdraft_limit") FILTER (WHERE acc."status" = 'ACTIVE'), 0.0000)::numeric(19, 4) AS "total_overdraft_limit"
  FROM "accounts_schema"."accounts" acc
  GROUP BY acc."user_id"
) acct_agg
  ON acct_agg."user_id" = tp."user_id"
LEFT JOIN LATERAL (
  SELECT
    es."billing_cycle",
    COALESCE(SUM(es."exposure_at_default"), 0.0000)::numeric(19, 4) AS "total_exposure_at_default",
    COALESCE(SUM(es."expected_loss"), 0.0000)::numeric(19, 4) AS "total_expected_loss",
    COALESCE(SUM(es."gross_profit"), 0.0000)::numeric(19, 4) AS "total_gross_profit",
    COALESCE(SUM(es."net_risk_adjusted_profit"), 0.0000)::numeric(19, 4) AS "total_net_risk_adjusted_profit"
  FROM "risk_schema"."el_nrp_snapshots" es
  WHERE es."risk_profile_id" = tp."risk_profile_id"
  GROUP BY es."billing_cycle"
  ORDER BY es."billing_cycle" DESC
  LIMIT 1
) latest_snap ON TRUE;

-- -----------------------------------------------------------------------------
-- 10. Physical Database Roles, Ownership & Least-Privilege Grants (ADR 0003)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sigma_migrator') THEN
    CREATE ROLE sigma_migrator NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sigma_app') THEN
    CREATE ROLE sigma_app NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sigma_reporting') THEN
    CREATE ROLE sigma_reporting NOLOGIN;
  END IF;
END
$$;

ALTER SCHEMA "auth_schema" OWNER TO sigma_migrator;
ALTER SCHEMA "risk_schema" OWNER TO sigma_migrator;
ALTER SCHEMA "accounts_schema" OWNER TO sigma_migrator;
ALTER SCHEMA "ledger_schema" OWNER TO sigma_migrator;
ALTER SCHEMA "audit_schema" OWNER TO sigma_migrator;

ALTER TYPE "auth_schema"."role_enum" OWNER TO sigma_migrator;
ALTER TYPE "auth_schema"."user_auth_status_enum" OWNER TO sigma_migrator;
ALTER TYPE "risk_schema"."risk_tier_enum" OWNER TO sigma_migrator;
ALTER TYPE "accounts_schema"."account_type_enum" OWNER TO sigma_migrator;
ALTER TYPE "accounts_schema"."account_status_enum" OWNER TO sigma_migrator;
ALTER TYPE "ledger_schema"."transaction_type_enum" OWNER TO sigma_migrator;
ALTER TYPE "ledger_schema"."transaction_status_enum" OWNER TO sigma_migrator;
ALTER TYPE "ledger_schema"."journal_entry_side_enum" OWNER TO sigma_migrator;
ALTER TYPE "ledger_schema"."gl_account_class_enum" OWNER TO sigma_migrator;
ALTER TYPE "audit_schema"."audit_outcome_enum" OWNER TO sigma_migrator;
ALTER TYPE "audit_schema"."outbox_status_enum" OWNER TO sigma_migrator;

ALTER TABLE "auth_schema"."users" OWNER TO sigma_migrator;
ALTER TABLE "auth_schema"."sessions" OWNER TO sigma_migrator;
ALTER TABLE "auth_schema"."mfa_factors" OWNER TO sigma_migrator;
ALTER TABLE "auth_schema"."password_history" OWNER TO sigma_migrator;
ALTER TABLE "auth_schema"."recovery_tokens" OWNER TO sigma_migrator;
ALTER TABLE "auth_schema"."mfa_backup_codes" OWNER TO sigma_migrator;
ALTER TABLE "risk_schema"."trust_profiles" OWNER TO sigma_migrator;
ALTER TABLE "risk_schema"."risk_evaluations" OWNER TO sigma_migrator;
ALTER TABLE "risk_schema"."el_nrp_snapshots" OWNER TO sigma_migrator;
ALTER TABLE "accounts_schema"."accounts" OWNER TO sigma_migrator;
ALTER TABLE "accounts_schema"."account_daily_balances" OWNER TO sigma_migrator;
ALTER TABLE "ledger_schema"."idempotency_keys" OWNER TO sigma_migrator;
ALTER TABLE "ledger_schema"."merchants" OWNER TO sigma_migrator;
ALTER TABLE "ledger_schema"."ledger_transactions" OWNER TO sigma_migrator;
ALTER TABLE "ledger_schema"."journal_entries" OWNER TO sigma_migrator;
ALTER TABLE "ledger_schema"."payment_holds" OWNER TO sigma_migrator;
ALTER TABLE "ledger_schema"."gl_accounts" OWNER TO sigma_migrator;
ALTER TABLE "audit_schema"."outbox_events" OWNER TO sigma_migrator;
ALTER TABLE "audit_schema"."audit_logs" OWNER TO sigma_migrator;
ALTER TABLE "audit_schema"."login_logs" OWNER TO sigma_migrator;

ALTER VIEW "ledger_schema"."v_financial_summary" OWNER TO sigma_migrator;
ALTER VIEW "audit_schema"."v_security_audit" OWNER TO sigma_migrator;
ALTER VIEW "risk_schema"."v_risk_exposure" OWNER TO sigma_migrator;
ALTER FUNCTION "ledger_schema"."fn_reject_immutable_column_update"() OWNER TO sigma_migrator;
ALTER FUNCTION "audit_schema"."fn_reject_immutable_column_update"() OWNER TO sigma_migrator;
ALTER FUNCTION "risk_schema"."fn_reject_append_only_update"() OWNER TO sigma_migrator;
ALTER FUNCTION "accounts_schema"."fn_account_floor"("accounts_schema"."account_type_enum", "accounts_schema"."account_status_enum", numeric, numeric) OWNER TO sigma_migrator;
ALTER FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"() OWNER TO sigma_migrator;
ALTER FUNCTION "accounts_schema"."fn_verify_payment_hold_settlement"() OWNER TO sigma_migrator;
ALTER FUNCTION "accounts_schema"."fn_enforce_account_opening_floor"() OWNER TO sigma_migrator;
ALTER FUNCTION "accounts_schema"."fn_enforce_account_reconciled"() OWNER TO sigma_migrator;
ALTER FUNCTION "ledger_schema"."fn_enforce_payment_hold_status_transition"() OWNER TO sigma_migrator;
ALTER FUNCTION "ledger_schema"."fn_enforce_ledger_tx_status_transition"() OWNER TO sigma_migrator;
ALTER FUNCTION "ledger_schema"."fn_assert_account_reconciled"(uuid) OWNER TO sigma_migrator;
ALTER FUNCTION "ledger_schema"."fn_assert_double_entry"(uuid) OWNER TO sigma_migrator;
ALTER FUNCTION "ledger_schema"."fn_enforce_double_entry"() OWNER TO sigma_migrator;

REVOKE ALL ON SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" FROM PUBLIC;

GRANT USAGE ON SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" TO sigma_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "audit_schema" TO sigma_app;
GRANT EXECUTE ON FUNCTION
  "accounts_schema"."fn_account_floor"("accounts_schema"."account_type_enum", "accounts_schema"."account_status_enum", numeric, numeric),
  "accounts_schema"."fn_enforce_account_debit_floor"(),
  "accounts_schema"."fn_verify_payment_hold_settlement"(),
  "accounts_schema"."fn_enforce_account_opening_floor"(),
  "accounts_schema"."fn_enforce_account_reconciled"(),
  "ledger_schema"."fn_enforce_payment_hold_status_transition"(),
  "ledger_schema"."fn_enforce_ledger_tx_status_transition"(),
  "ledger_schema"."fn_assert_account_reconciled"(uuid),
  "ledger_schema"."fn_assert_double_entry"(uuid),
  "ledger_schema"."fn_enforce_double_entry"()
TO sigma_app;

GRANT SELECT, INSERT ON
  "auth_schema"."users",
  "auth_schema"."sessions",
  "auth_schema"."mfa_factors",
  "auth_schema"."recovery_tokens",
  "auth_schema"."mfa_backup_codes",
  "risk_schema"."trust_profiles",
  "risk_schema"."el_nrp_snapshots",
  "accounts_schema"."accounts",
  "accounts_schema"."account_daily_balances",
  "ledger_schema"."merchants",
  "ledger_schema"."ledger_transactions",
  "ledger_schema"."payment_holds",
  "audit_schema"."outbox_events"
TO sigma_app;

GRANT SELECT, INSERT, DELETE ON "ledger_schema"."idempotency_keys" TO sigma_app;

-- Column-level UPDATE (#74, #103): sigma_app may UPDATE only the columns a documented
-- state transition changes. merchants, idempotency_keys, and el_nrp_snapshots get no UPDATE.
-- The REVOKE first makes re-runs converge on databases built before #74.
REVOKE UPDATE ON
  "auth_schema"."users",
  "auth_schema"."sessions",
  "auth_schema"."mfa_factors",
  "auth_schema"."recovery_tokens",
  "auth_schema"."mfa_backup_codes",
  "risk_schema"."trust_profiles",
  "risk_schema"."el_nrp_snapshots",
  "accounts_schema"."accounts",
  "accounts_schema"."account_daily_balances",
  "ledger_schema"."merchants",
  "ledger_schema"."ledger_transactions",
  "ledger_schema"."payment_holds",
  "ledger_schema"."idempotency_keys",
  "audit_schema"."outbox_events"
FROM sigma_app;

-- SR-1.2 lockout counters, SR-1.3 password reset, SR-1.4 MFA/KYC recovery and
-- cooldown, optimistic version. Email, name, phone, and role stay immutable:
-- no SRS flow edits them.
GRANT UPDATE (
  "password_hash",
  "auth_status",
  "mfa_enabled",
  "kyc_verified",
  "kyc_id_encrypted",
  "failed_login_count",
  "first_failed_login_at",
  "locked_until",
  "recovery_cooldown_until",
  "failed_recovery_count",
  "version",
  "updated_at"
) ON "auth_schema"."users" TO sigma_app;

-- SR-1.1 activity tracking and revocation; jti, issue time, and the absolute
-- expiry are fixed when the session is created.
GRANT UPDATE ("last_active_at", "revoked_at") ON "auth_schema"."sessions" TO sigma_app;

-- SR-1.4: a factor is verified or deactivated; a new secret is a new row.
GRANT UPDATE ("is_active", "verified_at") ON "auth_schema"."mfa_factors" TO sigma_app;

-- SR-1.3: failed attempts (max 3) and single use.
GRANT UPDATE ("failed_attempts", "used_at") ON "auth_schema"."recovery_tokens" TO sigma_app;

-- SR-1.4: single use.
GRANT UPDATE ("used_at") ON "auth_schema"."mfa_backup_codes" TO sigma_app;

-- SR-2.1 re-scoring and SR-2.4 two-cycle suspension; the profile's identity
-- and owner are fixed.
GRANT UPDATE (
  "trust_score",
  "risk_tier",
  "kyc_score",
  "credit_score",
  "tenure_score",
  "penalty_flags",
  "probability_of_default",
  "loss_given_default",
  "consecutive_negative_cycles",
  "overdraft_suspended",
  "last_evaluated_cycle",
  "version",
  "evaluated_at",
  "updated_at"
) ON "risk_schema"."trust_profiles" TO sigma_app;

-- SR-3.x balance mutations, SR-2.4 L_max suspension, SR-4.4 freeze/unfreeze
-- with reason code, optimistic version. Number, owner, type, currency, floor,
-- and interest rate are fixed at opening.
GRANT UPDATE (
  "balance",
  "overdraft_limit",
  "status",
  "freeze_reason_code",
  "version",
  "updated_at"
) ON "accounts_schema"."accounts" TO sigma_app;

-- SR-2.3: the day's minimum and closing balance move with intraday activity.
GRANT UPDATE ("min_daily_balance", "closing_balance", "recorded_at")
  ON "accounts_schema"."account_daily_balances" TO sigma_app;

-- SR-3.5 / ADR 0012: PENDING_SETTLEMENT -> COMPLETED / FAILED and COMPLETED -> REVERSED.
GRANT UPDATE ("status", "settled_at") ON "ledger_schema"."ledger_transactions" TO sigma_app;

-- SR-3.5: the hold settles or is released, recording the gateway reference.
GRANT UPDATE ("status", "gateway_reference", "settled_at")
  ON "ledger_schema"."payment_holds" TO sigma_app;

-- ADR 0005: the worker updates status and retry bookkeeping only; the payload
-- it hashes into the audit chain is immutable.
GRANT UPDATE ("status", "retry_count", "next_retry_at", "processed_at")
  ON "audit_schema"."outbox_events" TO sigma_app;

-- Reference data: the API reads the chart of accounts; only migrations change it.
GRANT SELECT ON "ledger_schema"."gl_accounts" TO sigma_app;

GRANT SELECT, INSERT ON
  "auth_schema"."password_history",
  "risk_schema"."risk_evaluations",
  "ledger_schema"."journal_entries",
  "audit_schema"."audit_logs",
  "audit_schema"."login_logs"
TO sigma_app;

REVOKE UPDATE, DELETE, TRUNCATE ON
  "ledger_schema"."journal_entries",
  "audit_schema"."audit_logs",
  "audit_schema"."login_logs",
  "auth_schema"."password_history",
  "risk_schema"."risk_evaluations",
  "risk_schema"."el_nrp_snapshots"
FROM sigma_app, PUBLIC;

REVOKE USAGE ON SCHEMA "accounts_schema" FROM sigma_reporting;
GRANT USAGE ON SCHEMA "ledger_schema", "audit_schema", "risk_schema" TO sigma_reporting;
GRANT SELECT ON
  "ledger_schema"."v_financial_summary",
  "audit_schema"."v_security_audit",
  "risk_schema"."v_risk_exposure"
TO sigma_reporting;

-- -----------------------------------------------------------------------------
-- 11. Default Privileges for Objects Created by Later Migrations (ADR 0003)
-- -----------------------------------------------------------------------------
-- Only read access is defaulted; INSERT, column-level UPDATE, and DELETE MUST be
-- granted explicitly by the migration that creates a table (a default INSERT
-- would make new simple views auto-updatable by sigma_app).
ALTER DEFAULT PRIVILEGES FOR ROLE sigma_migrator REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

ALTER DEFAULT PRIVILEGES FOR ROLE sigma_migrator
  IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema"
  GRANT SELECT ON TABLES TO sigma_app;

ALTER DEFAULT PRIVILEGES FOR ROLE sigma_migrator
  IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema"
  GRANT USAGE, SELECT ON SEQUENCES TO sigma_app;

COMMIT;
