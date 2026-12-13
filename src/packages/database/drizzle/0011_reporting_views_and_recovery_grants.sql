-- Custom SQL migration file, put your code below! --
-- #90 (F26): grant column-level UPDATE on the per-user UC-08 recovery failure counter.
GRANT UPDATE ("failed_recovery_count") ON "auth_schema"."users" TO sigma_app;
--> statement-breakpoint
-- #90 (F24): move v_financial_summary to ledger_schema (reads only ledger_schema.ledger_transactions).
DROP VIEW IF EXISTS "accounts_schema"."v_financial_summary";
--> statement-breakpoint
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
GROUP BY
  (lt."created_at" AT TIME ZONE 'UTC')::date,
  lt."transaction_type",
  lt."status",
  lt."currency";
--> statement-breakpoint
-- #90 (F24): rebuild v_risk_exposure with exactly one row per customer / trust profile
-- so per-tier COUNT/SUM queries never double-count multi-account customers (SR-2.4, SR-4.3).
DROP VIEW IF EXISTS "risk_schema"."v_risk_exposure";
--> statement-breakpoint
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
    COALESCE(SUM(acc."overdraft_limit"), 0.0000)::numeric(19, 4) AS "total_overdraft_limit"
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
--> statement-breakpoint
-- Reporting views remain readable by sigma_reporting only (ADR 0003).
-- Default privileges from 0002 auto-grant SELECT on new relations to sigma_app;
-- revoke it here so the view privileges stay aligned with v_security_audit.
REVOKE ALL ON "ledger_schema"."v_financial_summary" FROM PUBLIC, sigma_app;
--> statement-breakpoint
REVOKE ALL ON "risk_schema"."v_risk_exposure" FROM PUBLIC, sigma_app;
--> statement-breakpoint
REVOKE USAGE ON SCHEMA "accounts_schema" FROM sigma_reporting;
--> statement-breakpoint
GRANT USAGE ON SCHEMA "ledger_schema" TO sigma_reporting;
--> statement-breakpoint
GRANT SELECT ON
  "ledger_schema"."v_financial_summary",
  "risk_schema"."v_risk_exposure"
TO sigma_reporting;
