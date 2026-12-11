-- ADR 0003 (#74): sigma_app may UPDATE only the columns a documented state
-- transition changes. Identifiers, ownership, amounts, payloads, and record
-- timestamps are immutable for the runtime role; corrections are new
-- compensating rows (Rule 03). BEFORE UPDATE triggers reject changes to the
-- immutable financial and ownership columns for every role, owner included,
-- as defence in depth if a grant ever regresses.
--
-- Revoking table-level UPDATE also revokes every column-level UPDATE on the
-- table, so this block is safe to re-run before the column grants below.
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
--> statement-breakpoint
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
--> statement-breakpoint
-- SR-1.1 activity tracking and revocation; jti, issue time, and the absolute
-- expiry are fixed when the session is created.
GRANT UPDATE ("last_active_at", "revoked_at") ON "auth_schema"."sessions" TO sigma_app;
--> statement-breakpoint
-- SR-1.4: a factor is verified or deactivated; a new secret is a new row.
GRANT UPDATE ("is_active", "verified_at") ON "auth_schema"."mfa_factors" TO sigma_app;
--> statement-breakpoint
-- SR-1.3: failed attempts (max 3) and single use.
GRANT UPDATE ("failed_attempts", "used_at") ON "auth_schema"."recovery_tokens" TO sigma_app;
--> statement-breakpoint
-- SR-1.4: single use.
GRANT UPDATE ("used_at") ON "auth_schema"."mfa_backup_codes" TO sigma_app;
--> statement-breakpoint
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
--> statement-breakpoint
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
--> statement-breakpoint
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
--> statement-breakpoint
-- SR-2.3: the day's minimum and closing balance move with intraday activity.
GRANT UPDATE ("min_daily_balance", "closing_balance", "recorded_at")
  ON "accounts_schema"."account_daily_balances" TO sigma_app;
--> statement-breakpoint
-- SR-3.5: PENDING_SETTLEMENT -> COMPLETED / FAILED / REVERSED and settlement time.
GRANT UPDATE ("status", "settled_at") ON "ledger_schema"."ledger_transactions" TO sigma_app;
--> statement-breakpoint
-- SR-3.5: the hold settles or is released, recording the gateway reference.
GRANT UPDATE ("status", "gateway_reference", "settled_at")
  ON "ledger_schema"."payment_holds" TO sigma_app;
--> statement-breakpoint
-- ADR 0005: the worker updates status and retry bookkeeping only; the payload
-- it hashes into the audit chain is immutable.
GRANT UPDATE ("status", "retry_count", "next_retry_at", "processed_at")
  ON "audit_schema"."outbox_events" TO sigma_app;
--> statement-breakpoint
-- ledger_schema.merchants (reference data, managed by migrations and seeds) and
-- ledger_schema.idempotency_keys (insert once, delete when expired; ADR 0004)
-- get no UPDATE at all.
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
--> statement-breakpoint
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION "ledger_schema"."fn_reject_immutable_column_update"() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "audit_schema"."fn_reject_immutable_column_update"() FROM PUBLIC;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_accounts_immutable_columns" ON "accounts_schema"."accounts";
--> statement-breakpoint
CREATE TRIGGER "trg_accounts_immutable_columns"
BEFORE UPDATE ON "accounts_schema"."accounts"
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_reject_immutable_column_update"(
  'account_id', 'account_number', 'user_id', 'account_type', 'currency', 'created_at'
);
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_ledger_transactions_immutable_columns" ON "ledger_schema"."ledger_transactions";
--> statement-breakpoint
CREATE TRIGGER "trg_ledger_transactions_immutable_columns"
BEFORE UPDATE ON "ledger_schema"."ledger_transactions"
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_reject_immutable_column_update"(
  'transaction_id', 'source_account_id', 'destination_account_id', 'merchant_id',
  'transaction_type', 'amount', 'fee_amount', 'currency', 'reference_note',
  'aml_flagged', 'idempotency_key', 'created_at'
);
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_payment_holds_immutable_columns" ON "ledger_schema"."payment_holds";
--> statement-breakpoint
CREATE TRIGGER "trg_payment_holds_immutable_columns"
BEFORE UPDATE ON "ledger_schema"."payment_holds"
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_reject_immutable_column_update"(
  'payment_id', 'transaction_id', 'source_account_id', 'merchant_id',
  'invoice_reference', 'amount', 'fee_amount', 'created_at'
);
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_outbox_events_immutable_columns" ON "audit_schema"."outbox_events";
--> statement-breakpoint
CREATE TRIGGER "trg_outbox_events_immutable_columns"
BEFORE UPDATE ON "audit_schema"."outbox_events"
FOR EACH ROW
EXECUTE FUNCTION "audit_schema"."fn_reject_immutable_column_update"(
  'outbox_id', 'seq_no', 'event_id', 'aggregate_type', 'aggregate_id', 'event_type',
  'payload', 'created_at'
);
