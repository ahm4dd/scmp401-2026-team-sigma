-- #70 / ADR 0012: internal chart of accounts, commit-time double-entry
-- enforcement (DR-2) for every transaction type, and balance-to-journal
-- reconciliation.
--
-- Sign convention (bank's books): customer accounts are liabilities, so a
-- CREDIT raises a customer balance and a DEBIT lowers it:
--   accounts.balance = Σ credits − Σ debits over the account's journal legs.
--
-- Error contract for the accounts infrastructure (S3-22, #35), SQLSTATE 23514:
--   trg_accounts_debit_within_floor       -> 422 ERR_INSUFFICIENT_FUNDS
--   trg_accounts_opening_floor            -> 422 ERR_MIN_BALANCE_FLOOR
--   trg_ledger_transactions_double_entry  -> 500 ERR_TX_ROLLBACK
--   trg_accounts_balance_matches_journal  -> 500 ERR_TX_ROLLBACK
-- The last three are DEFERRABLE INITIALLY DEFERRED and surface at COMMIT.

-- 1. Internal chart of accounts (reference data; fixed IDs, looked up by gl_code).
INSERT INTO "ledger_schema"."gl_accounts" ("gl_account_id", "gl_code", "name", "gl_class")
VALUES
  ('0a000000-0000-4000-8000-000000000001', 'CASH_CLEARING', 'Cash and external funds clearing', 'ASSET'),
  ('0a000000-0000-4000-8000-000000000002', 'MERCHANT_SETTLEMENT', 'Payments owed to merchants via the gateway', 'LIABILITY'),
  ('0a000000-0000-4000-8000-000000000003', 'FEE_INCOME', 'Payment fee income', 'INCOME'),
  ('0a000000-0000-4000-8000-000000000004', 'INTEREST_EXPENSE', 'Savings interest expense', 'EXPENSE')
ON CONFLICT ("gl_account_id") DO NOTHING;
--> statement-breakpoint

-- 2. Effective balance floor of a customer account (SR-2.2, SR-2.3).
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
--> statement-breakpoint

-- 3. Debit backstop (#67), now UPDATE-only: opening balances come from journal
--    postings in the opening transaction and are checked at COMMIT (step 4).
CREATE OR REPLACE FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."balance" >= OLD."balance"
    OR NEW."balance" >= "accounts_schema"."fn_account_floor"(
      NEW."account_type", NEW."status", NEW."overdraft_limit", NEW."min_balance_floor"
    ) THEN
    RETURN NEW;
  END IF;

  -- Forced post: settlement of a hold authorized earlier (SR-3.5, ADR 0007).
  IF EXISTS (
    SELECT 1
    FROM "ledger_schema"."payment_holds" ph
    WHERE ph."source_account_id" = NEW."account_id"
      AND ph."status" = 'PENDING_SETTLEMENT'
      AND ph."amount" + ph."fee_amount" = OLD."balance" - NEW."balance"
  ) THEN
    RETURN NEW;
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
DROP TRIGGER IF EXISTS "trg_accounts_debit_within_floor" ON "accounts_schema"."accounts";
--> statement-breakpoint
CREATE TRIGGER "trg_accounts_debit_within_floor"
BEFORE UPDATE OF "balance" ON "accounts_schema"."accounts"
FOR EACH ROW
EXECUTE FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"();
--> statement-breakpoint

-- 4. Opening floor at COMMIT: an account opened in this transaction must end
--    the transaction at or above its floor (UC-02 4a: Savings opening >= B_min).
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
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_accounts_opening_floor" ON "accounts_schema"."accounts";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "trg_accounts_opening_floor"
AFTER INSERT ON "accounts_schema"."accounts"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "accounts_schema"."fn_enforce_account_opening_floor"();
--> statement-breakpoint

-- 5. Reconciliation: a customer balance always equals its journal sum.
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
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "accounts_schema"."fn_enforce_account_reconciled"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM "ledger_schema"."fn_assert_account_reconciled"(NEW."account_id");
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_accounts_balance_matches_journal" ON "accounts_schema"."accounts";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "trg_accounts_balance_matches_journal"
AFTER INSERT OR UPDATE OF "balance" ON "accounts_schema"."accounts"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "accounts_schema"."fn_enforce_account_reconciled"();
--> statement-breakpoint

-- 6. Double entry per ledger transaction, checked at COMMIT (DR-2).
--    PENDING_SETTLEMENT / FAILED: no legs (a hold is a memo; a failure moves no money).
--    COMPLETED / REVERSED:
--      - at least two legs;
--      - Σ debits = Σ credits = amount + fee_amount;
--      - customer DEBIT legs only on source_account_id, totalling amount + fee_amount;
--      - customer CREDIT legs only on destination_account_id, totalling amount;
--      - no account (customer or GL) on both sides;
--      - every customer account on the transaction reconciles with its journal sum.
CREATE OR REPLACE FUNCTION "ledger_schema"."fn_assert_double_entry"(p_transaction_id uuid)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_tx record;
  v_total numeric(19, 4);
  v_leg_count integer;
  v_debits numeric;
  v_credits numeric;
  v_source_debits numeric;
  v_destination_credits numeric;
  v_misplaced_legs integer;
  v_problem text;
BEGIN
  SELECT lt."status", lt."amount", lt."fee_amount", lt."source_account_id", lt."destination_account_id"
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
    COUNT(*) FILTER (
      WHERE je."account_id" IS NOT NULL
        AND (
          (je."side" = 'DEBIT' AND je."account_id" IS DISTINCT FROM v_tx."source_account_id")
          OR (je."side" = 'CREDIT' AND je."account_id" IS DISTINCT FROM v_tx."destination_account_id")
        )
    )
  INTO v_leg_count, v_debits, v_credits, v_source_debits, v_destination_credits, v_misplaced_legs
  FROM "ledger_schema"."journal_entries" je
  WHERE je."transaction_id" = p_transaction_id;

  v_total := v_tx."amount" + v_tx."fee_amount";

  IF v_tx."status" IN ('PENDING_SETTLEMENT', 'FAILED') THEN
    IF v_leg_count > 0 THEN
      v_problem := format('a %s transaction must not post journal legs', v_tx."status");
    END IF;
  ELSIF v_leg_count < 2 THEN
    v_problem := format('%s journal leg(s); at least two are required', v_leg_count);
  ELSIF v_debits <> v_total OR v_credits <> v_total THEN
    v_problem := format('debits=%s credits=%s, expected %s each', v_debits, v_credits, v_total);
  ELSIF v_misplaced_legs > 0 THEN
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
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_journal_entries_zero_sum" ON "ledger_schema"."journal_entries";
--> statement-breakpoint
DROP FUNCTION IF EXISTS "ledger_schema"."fn_enforce_double_entry_zero_sum"();
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_journal_entries_double_entry" ON "ledger_schema"."journal_entries";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "trg_journal_entries_double_entry"
AFTER INSERT OR UPDATE OR DELETE ON "ledger_schema"."journal_entries"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_enforce_double_entry"();
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_ledger_transactions_double_entry" ON "ledger_schema"."ledger_transactions";
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "trg_ledger_transactions_double_entry"
AFTER INSERT OR UPDATE ON "ledger_schema"."ledger_transactions"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION "ledger_schema"."fn_enforce_double_entry"();
--> statement-breakpoint

-- 7. Ownership and least-privilege grants (ADR 0003 pattern from 0001).
ALTER TYPE "ledger_schema"."gl_account_class_enum" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER TABLE "ledger_schema"."gl_accounts" OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER FUNCTION "accounts_schema"."fn_account_floor"("accounts_schema"."account_type_enum", "accounts_schema"."account_status_enum", numeric, numeric) OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER FUNCTION "accounts_schema"."fn_enforce_account_opening_floor"() OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER FUNCTION "accounts_schema"."fn_enforce_account_reconciled"() OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER FUNCTION "ledger_schema"."fn_assert_account_reconciled"(uuid) OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER FUNCTION "ledger_schema"."fn_assert_double_entry"(uuid) OWNER TO sigma_migrator;
--> statement-breakpoint
ALTER FUNCTION "ledger_schema"."fn_enforce_double_entry"() OWNER TO sigma_migrator;
--> statement-breakpoint
REVOKE ALL ON "ledger_schema"."gl_accounts" FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION
  "accounts_schema"."fn_account_floor"("accounts_schema"."account_type_enum", "accounts_schema"."account_status_enum", numeric, numeric),
  "accounts_schema"."fn_enforce_account_opening_floor"(),
  "accounts_schema"."fn_enforce_account_reconciled"(),
  "ledger_schema"."fn_assert_account_reconciled"(uuid),
  "ledger_schema"."fn_assert_double_entry"(uuid),
  "ledger_schema"."fn_enforce_double_entry"()
FROM PUBLIC;
--> statement-breakpoint
-- Reference data: the API reads the chart of accounts; only migrations change it.
GRANT SELECT ON "ledger_schema"."gl_accounts" TO sigma_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  "accounts_schema"."fn_account_floor"("accounts_schema"."account_type_enum", "accounts_schema"."account_status_enum", numeric, numeric),
  "accounts_schema"."fn_enforce_account_opening_floor"(),
  "accounts_schema"."fn_enforce_account_reconciled"(),
  "ledger_schema"."fn_assert_account_reconciled"(uuid),
  "ledger_schema"."fn_assert_double_entry"(uuid),
  "ledger_schema"."fn_enforce_double_entry"()
TO sigma_app;
