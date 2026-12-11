-- =============================================================================
-- Team SIGMA — Secure Web-Based Banking System (SCMP 401)
-- PostgreSQL 18 Five-Schema Authoritative DDL Contract (S3-11 / #29)
--
-- Precedence & Sources:
--   - SRS v2.1 (UR-1..9, DR-1..4, SR-1.1..4.4)
--   - ADRs 0003 (Roles & Schema Isolation), 0004 (Idempotency),
--     0005 (Outbox & Audit Hash Chain), 0006 (Money Precision), 0007 (Locking)
--   - Frozen Contract: docs/ui-ux/api_contract.md §6
--   - Physical ERD: docs/database/erd-physical.drawio
--   - Drizzle Migrations: src/packages/database/drizzle/0000..0003
--
-- Design Properties:
--   - Repeatable execution against an existing database (no CREATE DATABASE).
--   - Zero business tables in public schema.
--   - Zero cross-schema physical FOREIGN KEY constraints (logical UUID REFs).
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
  "phone_number" varchar(32) NOT NULL,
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
  CONSTRAINT "uq_users_email" UNIQUE ("email"),
  CONSTRAINT "chk_users_email_lowercase" CHECK ("email" = lower("email")),
  CONSTRAINT "chk_users_failed_login_count_non_negative" CHECK ("failed_login_count" >= 0),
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
  CONSTRAINT "chk_recovery_tokens_failed_attempts" CHECK ("failed_attempts" BETWEEN 0 AND 3),
  CONSTRAINT "chk_recovery_tokens_expires_after_created" CHECK ("expires_at" > "created_at")
);

CREATE INDEX IF NOT EXISTS "idx_recovery_tokens_user_expires"
  ON "auth_schema"."recovery_tokens" USING btree ("user_id", "expires_at");

CREATE TABLE IF NOT EXISTS "auth_schema"."mfa_backup_codes" (
  "backup_code_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "backup_code_hash" char(64) NOT NULL,
  "used_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "mfa_backup_codes_user_id_users_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth_schema"."users" ("user_id") ON DELETE RESTRICT ON UPDATE NO ACTION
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
  CONSTRAINT "uq_trust_profiles_user_id" UNIQUE ("user_id"),
  CONSTRAINT "chk_trust_profiles_trust_score_range" CHECK ("trust_score" BETWEEN 0 AND 100),
  CONSTRAINT "chk_trust_profiles_kyc_score_range" CHECK ("kyc_score" BETWEEN 0 AND 40),
  CONSTRAINT "chk_trust_profiles_credit_score_range" CHECK ("credit_score" BETWEEN 0 AND 35),
  CONSTRAINT "chk_trust_profiles_tenure_score_range" CHECK ("tenure_score" BETWEEN 0 AND 25),
  CONSTRAINT "chk_trust_profiles_penalty_flags_non_negative" CHECK ("penalty_flags" >= 0),
  CONSTRAINT "chk_trust_profiles_pd_valid" CHECK ("probability_of_default" IN (0.0200, 0.1000, 0.2500, 0.5000)),
  CONSTRAINT "chk_trust_profiles_lgd_fixed" CHECK ("loss_given_default" = 0.7500),
  CONSTRAINT "chk_trust_profiles_negative_cycles_non_negative" CHECK ("consecutive_negative_cycles" >= 0),
  CONSTRAINT "chk_trust_profiles_version_positive" CHECK ("version" >= 1)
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
  CONSTRAINT "risk_evaluations_risk_profile_id_trust_profiles_risk_profile_id_fk" FOREIGN KEY ("risk_profile_id") REFERENCES "risk_schema"."trust_profiles" ("risk_profile_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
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
  CONSTRAINT "uq_el_nrp_snapshots_account_cycle" UNIQUE ("account_id", "billing_cycle"),
  CONSTRAINT "el_nrp_snapshots_risk_profile_id_trust_profiles_risk_profile_id_fk" FOREIGN KEY ("risk_profile_id") REFERENCES "risk_schema"."trust_profiles" ("risk_profile_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_el_nrp_snapshots_billing_cycle_format" CHECK ("billing_cycle" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT "chk_el_nrp_snapshots_ead_non_negative" CHECK ("exposure_at_default" >= 0),
  CONSTRAINT "chk_el_nrp_snapshots_el_non_negative" CHECK ("expected_loss" >= 0),
  CONSTRAINT "chk_el_nrp_snapshots_pd_valid" CHECK ("probability_of_default" IN (0.0200, 0.1000, 0.2500, 0.5000)),
  CONSTRAINT "chk_el_nrp_snapshots_lgd_fixed" CHECK ("loss_given_default" = 0.7500)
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
-- converges it on the debit-only trigger in section 8b.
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
  CONSTRAINT "ledger_transactions_merchant_id_merchants_merchant_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "ledger_schema"."merchants" ("merchant_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_ledger_transactions_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "chk_ledger_transactions_fee_non_negative" CHECK ("fee_amount" >= 0),
  CONSTRAINT "chk_ledger_transactions_currency_usd" CHECK ("currency" = 'USD'),
  CONSTRAINT "chk_ledger_transactions_distinct_accounts" CHECK ("source_account_id" IS NULL OR "destination_account_id" IS NULL OR "source_account_id" <> "destination_account_id")
);

CREATE INDEX IF NOT EXISTS "idx_ledger_tx_source_type_created"
  ON "ledger_schema"."ledger_transactions" USING btree ("source_account_id", "transaction_type", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_ledger_tx_destination_created"
  ON "ledger_schema"."ledger_transactions" USING btree ("destination_account_id", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "idx_ledger_tx_aml_flagged"
  ON "ledger_schema"."ledger_transactions" USING btree ("created_at" DESC)
  WHERE ("aml_flagged" = true);

CREATE TABLE IF NOT EXISTS "ledger_schema"."journal_entries" (
  "journal_entry_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "transaction_id" uuid NOT NULL,
  "account_id" uuid NOT NULL,
  "side" "ledger_schema"."journal_entry_side_enum" NOT NULL,
  "amount" numeric(19, 4) NOT NULL,
  "balance_after" numeric(19, 4) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "journal_entries_transaction_id_ledger_transactions_transaction_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "ledger_schema"."ledger_transactions" ("transaction_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_journal_entries_amount_positive" CHECK ("amount" > 0)
);

CREATE INDEX IF NOT EXISTS "idx_journal_entries_transaction_id"
  ON "ledger_schema"."journal_entries" USING btree ("transaction_id");

CREATE INDEX IF NOT EXISTS "idx_journal_entries_account_created"
  ON "ledger_schema"."journal_entries" USING btree ("account_id", "created_at" DESC, "journal_entry_id" DESC);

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
  CONSTRAINT "payment_holds_transaction_id_ledger_transactions_transaction_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "ledger_schema"."ledger_transactions" ("transaction_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "payment_holds_merchant_id_merchants_merchant_id_fk" FOREIGN KEY ("merchant_id") REFERENCES "ledger_schema"."merchants" ("merchant_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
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
  CONSTRAINT "uq_audit_logs_event_id" UNIQUE ("event_id"),
  CONSTRAINT "uq_audit_logs_entry_hash" UNIQUE ("entry_hash"),
  CONSTRAINT "audit_logs_event_id_outbox_events_event_id_fk" FOREIGN KEY ("event_id") REFERENCES "audit_schema"."outbox_events" ("event_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT "chk_audit_logs_prev_hash_hex" CHECK ("prev_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "chk_audit_logs_entry_hash_hex" CHECK ("entry_hash" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "chk_audit_logs_role_valid" CHECK ("role" IS NULL OR "role" IN ('CUSTOMER', 'BANK_STAFF', 'ADMIN_AUDITOR'))
);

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
-- 8. Deferred Double-Entry Zero-Sum Constraint Trigger (DR-2)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "ledger_schema"."fn_enforce_double_entry_zero_sum"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_tx_type "ledger_schema"."transaction_type_enum";
  v_debit_sum numeric(19, 4);
  v_credit_sum numeric(19, 4);
BEGIN
  SELECT lt."transaction_type"
  INTO v_tx_type
  FROM "ledger_schema"."ledger_transactions" lt
  WHERE lt."transaction_id" = NEW."transaction_id";

  IF v_tx_type IN ('TRANSFER', 'PAYMENT') THEN
    SELECT
      COALESCE(SUM(je."amount") FILTER (WHERE je."side" = 'DEBIT'), 0.0000),
      COALESCE(SUM(je."amount") FILTER (WHERE je."side" = 'CREDIT'), 0.0000)
    INTO v_debit_sum, v_credit_sum
    FROM "ledger_schema"."journal_entries" je
    WHERE je."transaction_id" = NEW."transaction_id";

    IF v_debit_sum <= 0 OR v_credit_sum <= 0 OR v_debit_sum <> v_credit_sum THEN
      RAISE EXCEPTION
        'DR-2 double-entry conservation violated for transaction %: debits=%, credits=%',
        NEW."transaction_id",
        v_debit_sum,
        v_credit_sum
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS "trg_journal_entries_zero_sum" ON "ledger_schema"."journal_entries";

CREATE CONSTRAINT TRIGGER "trg_journal_entries_zero_sum"
AFTER INSERT ON "ledger_schema"."journal_entries"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_enforce_double_entry_zero_sum"();

-- -----------------------------------------------------------------------------
-- 8b. Immutable-Column Triggers (ADR 0003, #74)
-- -----------------------------------------------------------------------------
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
  'transaction_type', 'amount', 'fee_amount', 'currency', 'reference_note',
  'aml_flagged', 'idempotency_key', 'created_at'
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

-- -----------------------------------------------------------------------------
-- 8c. Debit-Only Overdraft & Savings Floor Backstop (SR-2.2, SR-2.3, SR-2.4,
--     ADR 0007). Limits gate debits only: lowering L_max on an overdrawn
--     account succeeds and blocks further debits. 23514 with constraint
--     'trg_accounts_debit_within_floor' maps to 422 ERR_INSUFFICIENT_FUNDS.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_floor numeric(19, 4);
BEGIN
  IF NEW."account_type" = 'SAVINGS' AND NEW."status" <> 'CLOSED' THEN
    v_floor := NEW."min_balance_floor";
  ELSE
    v_floor := -NEW."overdraft_limit";
  END IF;

  IF NEW."balance" >= v_floor THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."balance" >= OLD."balance" THEN
      RETURN NEW;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM "ledger_schema"."payment_holds" ph
      WHERE ph."source_account_id" = NEW."account_id"
        AND ph."status" = 'PENDING_SETTLEMENT'
        AND ph."amount" + ph."fee_amount" = OLD."balance" - NEW."balance"
    ) THEN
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
BEFORE INSERT OR UPDATE OF "balance" ON "accounts_schema"."accounts"
FOR EACH ROW
EXECUTE FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"();

-- -----------------------------------------------------------------------------
-- 9. Read-Only Reporting Views (SR-4.2, SR-4.3, ADR 0003)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE VIEW "accounts_schema"."v_financial_summary" AS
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

CREATE OR REPLACE VIEW "risk_schema"."v_risk_exposure" AS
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
  COALESCE(latest_snap."exposure_at_default", 0.0000)::numeric(19, 4) AS "exposure_at_default",
  tp."loss_given_default",
  COALESCE(latest_snap."expected_loss", 0.0000)::numeric(19, 4) AS "expected_loss",
  COALESCE(latest_snap."gross_profit", 0.0000)::numeric(19, 4) AS "gross_profit",
  COALESCE(latest_snap."net_risk_adjusted_profit", 0.0000)::numeric(19, 4) AS "net_risk_adjusted_profit",
  tp."consecutive_negative_cycles",
  tp."overdraft_suspended",
  tp."evaluated_at",
  latest_snap."billing_cycle",
  acc."account_id",
  acc."account_number",
  acc."account_type",
  acc."status" AS "account_status",
  acc."balance",
  acc."overdraft_limit"
FROM "risk_schema"."trust_profiles" tp
LEFT JOIN "accounts_schema"."accounts" acc
  ON acc."user_id" = tp."user_id"
LEFT JOIN LATERAL (
  SELECT
    es."billing_cycle",
    es."exposure_at_default",
    es."expected_loss",
    es."gross_profit",
    es."net_risk_adjusted_profit"
  FROM "risk_schema"."el_nrp_snapshots" es
  WHERE es."account_id" = acc."account_id"
  ORDER BY es."billing_cycle" DESC, es."evaluated_at" DESC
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
ALTER TABLE "audit_schema"."outbox_events" OWNER TO sigma_migrator;
ALTER TABLE "audit_schema"."audit_logs" OWNER TO sigma_migrator;
ALTER TABLE "audit_schema"."login_logs" OWNER TO sigma_migrator;

ALTER VIEW "accounts_schema"."v_financial_summary" OWNER TO sigma_migrator;
ALTER VIEW "audit_schema"."v_security_audit" OWNER TO sigma_migrator;
ALTER VIEW "risk_schema"."v_risk_exposure" OWNER TO sigma_migrator;
ALTER FUNCTION "ledger_schema"."fn_enforce_double_entry_zero_sum"() OWNER TO sigma_migrator;
ALTER FUNCTION "ledger_schema"."fn_reject_immutable_column_update"() OWNER TO sigma_migrator;
ALTER FUNCTION "audit_schema"."fn_reject_immutable_column_update"() OWNER TO sigma_migrator;
ALTER FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"() OWNER TO sigma_migrator;

REVOKE ALL ON SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" FROM PUBLIC;

GRANT USAGE ON SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" TO sigma_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "audit_schema" TO sigma_app;
GRANT EXECUTE ON FUNCTION "ledger_schema"."fn_enforce_double_entry_zero_sum"() TO sigma_app;
GRANT EXECUTE ON FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"() TO sigma_app;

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

-- Column-level UPDATE (#74): sigma_app may UPDATE only the columns a documented
-- state transition changes. merchants and idempotency_keys get no UPDATE.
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
  "version",
  "evaluated_at",
  "updated_at"
) ON "risk_schema"."trust_profiles" TO sigma_app;

-- SR-2.4: re-evaluating a cycle upserts its figures; the account, profile,
-- owner, and cycle key are fixed.
GRANT UPDATE (
  "probability_of_default",
  "exposure_at_default",
  "loss_given_default",
  "expected_loss",
  "gross_profit",
  "net_risk_adjusted_profit",
  "overdraft_suspended",
  "evaluated_at"
) ON "risk_schema"."el_nrp_snapshots" TO sigma_app;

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

-- SR-3.5: PENDING_SETTLEMENT -> COMPLETED / FAILED / REVERSED and settlement time.
GRANT UPDATE ("status", "settled_at") ON "ledger_schema"."ledger_transactions" TO sigma_app;

-- SR-3.5: the hold settles or is released, recording the gateway reference.
GRANT UPDATE ("status", "gateway_reference", "settled_at")
  ON "ledger_schema"."payment_holds" TO sigma_app;

-- ADR 0005: the worker updates status and retry bookkeeping only; the payload
-- it hashes into the audit chain is immutable.
GRANT UPDATE ("status", "retry_count", "next_retry_at", "processed_at")
  ON "audit_schema"."outbox_events" TO sigma_app;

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
  "risk_schema"."risk_evaluations"
FROM sigma_app, PUBLIC;

GRANT USAGE ON SCHEMA "accounts_schema", "audit_schema", "risk_schema" TO sigma_reporting;
GRANT SELECT ON
  "accounts_schema"."v_financial_summary",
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
