-- #103 (C1, C2, H5, M7): harden payment-hold debit-floor exemption, enable DR-2
-- compensating reversals (ADR 0012 Option A), make risk_schema.el_nrp_snapshots
-- strictly append-only (ADR 0003), and scope v_risk_exposure.total_overdraft_limit
-- to ACTIVE accounts.

-- 1. C1: Bind the payment-hold forced-post exemption to an explicit, single-use
--    transaction-local setting (`sigma.settling_payment_hold_id`) and verify at
--    COMMIT that the referenced hold and payment transaction transitioned to COMPLETED.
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
--> statement-breakpoint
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
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_accounts_verify_hold_settlement" ON "accounts_schema"."accounts";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "trg_accounts_verify_hold_settlement"
AFTER UPDATE OF "balance" ON "accounts_schema"."accounts"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "accounts_schema"."fn_verify_payment_hold_settlement"();
--> statement-breakpoint
-- Monotonic status transitions on payment_holds: prevents resetting a finalized
-- hold back to PENDING_SETTLEMENT to re-trigger the forced-post exemption.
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
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_payment_holds_status_transition" ON "ledger_schema"."payment_holds";
--> statement-breakpoint
CREATE TRIGGER "trg_payment_holds_status_transition"
BEFORE UPDATE OF "status" ON "ledger_schema"."payment_holds"
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_enforce_payment_hold_status_transition"();
--> statement-breakpoint

-- 2. C2 (ADR 0012 Option A): protect reversed_transaction_id as immutable, enforce
--    monotonic status transitions on ledger_transactions, and validate inverted
--    double-entry legs on compensating reversal rows.
DROP TRIGGER IF EXISTS "trg_ledger_transactions_immutable_columns" ON "ledger_schema"."ledger_transactions";
--> statement-breakpoint
CREATE TRIGGER "trg_ledger_transactions_immutable_columns"
BEFORE UPDATE ON "ledger_schema"."ledger_transactions"
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_reject_immutable_column_update"(
  'transaction_id', 'source_account_id', 'destination_account_id', 'merchant_id',
  'reversed_transaction_id', 'transaction_type', 'amount', 'fee_amount', 'currency',
  'reference_note', 'aml_flagged', 'idempotency_key', 'created_at'
);
--> statement-breakpoint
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
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_ledger_tx_status_transition" ON "ledger_schema"."ledger_transactions";
--> statement-breakpoint
CREATE TRIGGER "trg_ledger_tx_status_transition"
BEFORE UPDATE OF "status" ON "ledger_schema"."ledger_transactions"
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_enforce_ledger_tx_status_transition"();
--> statement-breakpoint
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
--> statement-breakpoint

-- 3. H5 (ADR 0003): risk_schema.el_nrp_snapshots is strictly append-only.
REVOKE UPDATE ON "risk_schema"."el_nrp_snapshots" FROM sigma_app;
--> statement-breakpoint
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
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_el_nrp_snapshots_append_only" ON "risk_schema"."el_nrp_snapshots";
--> statement-breakpoint
CREATE TRIGGER "trg_el_nrp_snapshots_append_only"
BEFORE UPDATE ON "risk_schema"."el_nrp_snapshots"
FOR EACH ROW
EXECUTE FUNCTION "risk_schema"."fn_reject_append_only_update"();
--> statement-breakpoint

-- 4. C2 & M7: keep v_financial_summary free of reversal double-counting and scope
--    v_risk_exposure.total_overdraft_limit strictly to ACTIVE accounts.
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
--> statement-breakpoint

-- 5. Ownership and least-privilege grants (ADR 0003).
ALTER FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"() OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER FUNCTION "accounts_schema"."fn_verify_payment_hold_settlement"() OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER FUNCTION "ledger_schema"."fn_enforce_payment_hold_status_transition"() OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER FUNCTION "ledger_schema"."fn_enforce_ledger_tx_status_transition"() OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER FUNCTION "ledger_schema"."fn_assert_double_entry"(uuid) OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER FUNCTION "risk_schema"."fn_reject_append_only_update"() OWNER TO sigma_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  "accounts_schema"."fn_enforce_account_debit_floor"(),
  "accounts_schema"."fn_verify_payment_hold_settlement"(),
  "ledger_schema"."fn_enforce_payment_hold_status_transition"(),
  "ledger_schema"."fn_enforce_ledger_tx_status_transition"(),
  "ledger_schema"."fn_assert_double_entry"(uuid),
  "risk_schema"."fn_reject_append_only_update"()
FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  "accounts_schema"."fn_enforce_account_debit_floor"(),
  "accounts_schema"."fn_verify_payment_hold_settlement"(),
  "ledger_schema"."fn_enforce_payment_hold_status_transition"(),
  "ledger_schema"."fn_enforce_ledger_tx_status_transition"(),
  "ledger_schema"."fn_assert_double_entry"(uuid)
TO sigma_app;
--> statement-breakpoint
ALTER VIEW "ledger_schema"."v_financial_summary" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER VIEW "risk_schema"."v_risk_exposure" OWNER TO sigma_migrator;
--> statement-breakpoint
REVOKE ALL ON "ledger_schema"."v_financial_summary" FROM PUBLIC, sigma_app;
--> statement-breakpoint
REVOKE ALL ON "risk_schema"."v_risk_exposure" FROM PUBLIC, sigma_app;
--> statement-breakpoint
GRANT SELECT ON
  "ledger_schema"."v_financial_summary",
  "risk_schema"."v_risk_exposure"
TO sigma_reporting;