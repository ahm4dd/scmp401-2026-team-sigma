-- ADR 0003: Physical Roles, Least-Privilege Grants, Append-Only Enforcement,
-- DR-2 Deferred Double-Entry Zero-Sum Trigger, and Admin Reporting Views.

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
--> statement-breakpoint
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
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_journal_entries_zero_sum" ON "ledger_schema"."journal_entries";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "trg_journal_entries_zero_sum"
AFTER INSERT ON "ledger_schema"."journal_entries"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_enforce_double_entry_zero_sum"();
--> statement-breakpoint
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
--> statement-breakpoint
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
--> statement-breakpoint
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
--> statement-breakpoint
ALTER SCHEMA "auth_schema" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER SCHEMA "risk_schema" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER SCHEMA "accounts_schema" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER SCHEMA "ledger_schema" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER SCHEMA "audit_schema" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TYPE "auth_schema"."role_enum" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TYPE "auth_schema"."user_auth_status_enum" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TYPE "risk_schema"."risk_tier_enum" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TYPE "accounts_schema"."account_type_enum" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TYPE "accounts_schema"."account_status_enum" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TYPE "ledger_schema"."transaction_type_enum" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TYPE "ledger_schema"."transaction_status_enum" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TYPE "ledger_schema"."journal_entry_side_enum" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TYPE "audit_schema"."audit_outcome_enum" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TYPE "audit_schema"."outbox_status_enum" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "auth_schema"."users" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "auth_schema"."sessions" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "auth_schema"."mfa_factors" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "auth_schema"."password_history" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "auth_schema"."recovery_tokens" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "auth_schema"."mfa_backup_codes" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "risk_schema"."trust_profiles" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "risk_schema"."risk_evaluations" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "risk_schema"."el_nrp_snapshots" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "accounts_schema"."accounts" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "accounts_schema"."account_daily_balances" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "ledger_schema"."idempotency_keys" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "ledger_schema"."merchants" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "ledger_schema"."ledger_transactions" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "ledger_schema"."journal_entries" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "ledger_schema"."payment_holds" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "audit_schema"."outbox_events" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "audit_schema"."audit_logs" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "audit_schema"."login_logs" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "accounts_schema"."v_financial_summary" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "audit_schema"."v_security_audit" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "risk_schema"."v_risk_exposure" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER FUNCTION "ledger_schema"."fn_enforce_double_entry_zero_sum"() OWNER TO sigma_migrator;
--> statement-breakpoint
REVOKE ALL ON SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ALL TABLES IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ALL SEQUENCES IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" FROM PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA "auth_schema", "risk_schema", "accounts_schema", "ledger_schema", "audit_schema" TO sigma_app;
--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "audit_schema" TO sigma_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "ledger_schema"."fn_enforce_double_entry_zero_sum"() TO sigma_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON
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
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON "ledger_schema"."idempotency_keys" TO sigma_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON
  "auth_schema"."password_history",
  "risk_schema"."risk_evaluations",
  "ledger_schema"."journal_entries",
  "audit_schema"."audit_logs",
  "audit_schema"."login_logs"
TO sigma_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON
  "ledger_schema"."journal_entries",
  "audit_schema"."audit_logs",
  "audit_schema"."login_logs",
  "auth_schema"."password_history",
  "risk_schema"."risk_evaluations"
FROM sigma_app, PUBLIC;
--> statement-breakpoint
GRANT USAGE ON SCHEMA "accounts_schema", "audit_schema", "risk_schema" TO sigma_reporting;
--> statement-breakpoint
GRANT SELECT ON
  "accounts_schema"."v_financial_summary",
  "audit_schema"."v_security_audit",
  "risk_schema"."v_risk_exposure"
TO sigma_reporting;
