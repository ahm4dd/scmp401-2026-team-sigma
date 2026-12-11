-- M1: persist point-in-time trust_score, risk_tier, and consecutive_negative_cycles on
-- append-only risk_schema.el_nrp_snapshots so historical cycle replays never mix past
-- EL/NRP numbers with mutable current trust_profiles metadata.
ALTER TABLE "risk_schema"."el_nrp_snapshots" ADD COLUMN "trust_score" integer;--> statement-breakpoint
ALTER TABLE "risk_schema"."el_nrp_snapshots" ADD COLUMN "risk_tier" "risk_schema"."risk_tier_enum";--> statement-breakpoint
ALTER TABLE "risk_schema"."el_nrp_snapshots" ADD COLUMN "consecutive_negative_cycles" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "risk_schema"."el_nrp_snapshots" DISABLE TRIGGER "trg_el_nrp_snapshots_append_only";--> statement-breakpoint
UPDATE "risk_schema"."el_nrp_snapshots" AS es
SET
  "trust_score" = tp."trust_score",
  "risk_tier" = tp."risk_tier",
  "consecutive_negative_cycles" = tp."consecutive_negative_cycles"
FROM "risk_schema"."trust_profiles" AS tp
WHERE tp."risk_profile_id" = es."risk_profile_id";--> statement-breakpoint
ALTER TABLE "risk_schema"."el_nrp_snapshots" ENABLE TRIGGER "trg_el_nrp_snapshots_append_only";--> statement-breakpoint
ALTER TABLE "risk_schema"."el_nrp_snapshots" ALTER COLUMN "trust_score" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "risk_schema"."el_nrp_snapshots" ALTER COLUMN "risk_tier" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "risk_schema"."el_nrp_snapshots" ADD CONSTRAINT "chk_el_nrp_snapshots_trust_score_range" CHECK ("risk_schema"."el_nrp_snapshots"."trust_score" >= 0 AND "risk_schema"."el_nrp_snapshots"."trust_score" <= 100);--> statement-breakpoint
ALTER TABLE "risk_schema"."el_nrp_snapshots" ADD CONSTRAINT "chk_el_nrp_snapshots_negative_cycles_non_negative" CHECK ("risk_schema"."el_nrp_snapshots"."consecutive_negative_cycles" >= 0);