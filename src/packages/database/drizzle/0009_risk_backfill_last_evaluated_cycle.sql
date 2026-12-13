-- Custom SQL migration file, put your code below! --
-- #68 / SR-2.4: seed last_evaluated_cycle from the latest EL/NRP snapshot already recorded for
-- each trust profile, so that re-running an already-snapshotted billing cycle is a no-op instead
-- of colliding with uq_el_nrp_snapshots_account_cycle. Profiles with no snapshot stay NULL
-- ("never evaluated"); their next negative cycle restarts the streak at 1.
UPDATE "risk_schema"."trust_profiles" AS tp
SET "last_evaluated_cycle" = latest."billing_cycle"
FROM (
  SELECT "risk_profile_id", max("billing_cycle") AS "billing_cycle"
  FROM "risk_schema"."el_nrp_snapshots"
  GROUP BY "risk_profile_id"
) AS latest
WHERE latest."risk_profile_id" = tp."risk_profile_id"
  AND tp."last_evaluated_cycle" IS NULL;
--> statement-breakpoint
-- ADR 0003 (#74): new columns receive no UPDATE grant until granted explicitly
-- with the requirement that updates them (SR-2.4 billing-cycle idempotency, #68).
GRANT UPDATE ("last_evaluated_cycle") ON "risk_schema"."trust_profiles" TO sigma_app;
