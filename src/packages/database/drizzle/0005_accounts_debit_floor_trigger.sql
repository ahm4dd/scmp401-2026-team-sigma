-- #67 / ADR 0007: debit-only overdraft (SR-2.2) and Savings floor (SR-2.3)
-- backstop. Replaces the static CHECKs dropped in 0004, which were evaluated on
-- every update and blocked SR-2.4 suspension (L_max -> 0) and tier downgrades
-- on overdrawn accounts.
--
-- Effective floor:
--   CURRENT                  -> -overdraft_limit (-L_max)
--   SAVINGS, not CLOSED      -> min_balance_floor (B_min; L_max = 0 by CHECK)
--   SAVINGS, CLOSED          -> -overdraft_limit = 0 (closing withdrawal)
--
-- Rules:
--   INSERT: the opening balance MUST be >= floor.
--   UPDATE: a balance DECREASE that ends below the floor is rejected. Credits,
--           limit/floor changes, and status changes always pass, so lowering
--           L_max on an overdrawn account only blocks further debits.
--   Exemption: the settlement debit of a payment hold authorized earlier
--           (SR-3.5) is a forced post. It passes when a PENDING_SETTLEMENT hold
--           on the account totals exactly (amount + fee_amount) the decrease.
--           The settlement MUST debit before flipping the hold's status.
--
-- Error contract for the accounts infrastructure (S3-22, #35):
--   SQLSTATE 23514 (check_violation) with constraint
--   'trg_accounts_debit_within_floor' -> 422 ERR_INSUFFICIENT_FUNDS.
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
--> statement-breakpoint
DROP TRIGGER IF EXISTS "trg_accounts_debit_within_floor" ON "accounts_schema"."accounts";
--> statement-breakpoint
CREATE TRIGGER "trg_accounts_debit_within_floor"
BEFORE INSERT OR UPDATE OF "balance" ON "accounts_schema"."accounts"
FOR EACH ROW
EXECUTE FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"();
--> statement-breakpoint
ALTER FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"() OWNER TO sigma_migrator;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "accounts_schema"."fn_enforce_account_debit_floor"() TO sigma_app;
