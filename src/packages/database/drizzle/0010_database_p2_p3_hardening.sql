ALTER TABLE "auth_schema"."recovery_tokens" DROP CONSTRAINT "chk_recovery_tokens_failed_attempts";--> statement-breakpoint
ALTER TABLE "audit_schema"."audit_logs" DROP CONSTRAINT "audit_logs_event_id_outbox_events_event_id_fk";
--> statement-breakpoint
ALTER TABLE "ledger_schema"."journal_entries" DROP CONSTRAINT "journal_entries_transaction_id_ledger_transactions_transaction_id_fk";
--> statement-breakpoint
ALTER TABLE "ledger_schema"."payment_holds" DROP CONSTRAINT "payment_holds_transaction_id_ledger_transactions_transaction_id_fk";
--> statement-breakpoint
ALTER TABLE "risk_schema"."el_nrp_snapshots" DROP CONSTRAINT "el_nrp_snapshots_risk_profile_id_trust_profiles_risk_profile_id_fk";
--> statement-breakpoint
ALTER TABLE "risk_schema"."risk_evaluations" DROP CONSTRAINT "risk_evaluations_risk_profile_id_trust_profiles_risk_profile_id_fk";
--> statement-breakpoint
ALTER TABLE "auth_schema"."users" ALTER COLUMN "phone_number" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "auth_schema"."users" ADD COLUMN "failed_recovery_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts_schema"."accounts" ADD CONSTRAINT "fk_accounts_user_id" FOREIGN KEY ("user_id") REFERENCES "auth_schema"."users"("user_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_schema"."journal_entries" ADD CONSTRAINT "fk_journal_entries_transaction_id" FOREIGN KEY ("transaction_id") REFERENCES "ledger_schema"."ledger_transactions"("transaction_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_schema"."payment_holds" ADD CONSTRAINT "fk_payment_holds_transaction_id" FOREIGN KEY ("transaction_id") REFERENCES "ledger_schema"."ledger_transactions"("transaction_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_schema"."el_nrp_snapshots" ADD CONSTRAINT "fk_el_nrp_snapshots_risk_profile_id" FOREIGN KEY ("risk_profile_id") REFERENCES "risk_schema"."trust_profiles"("risk_profile_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "risk_schema"."risk_evaluations" ADD CONSTRAINT "fk_risk_evaluations_risk_profile_id" FOREIGN KEY ("risk_profile_id") REFERENCES "risk_schema"."trust_profiles"("risk_profile_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_schema"."mfa_backup_codes" ADD CONSTRAINT "chk_mfa_backup_codes_hash_hex" CHECK ("auth_schema"."mfa_backup_codes"."backup_code_hash" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "auth_schema"."recovery_tokens" ADD CONSTRAINT "chk_recovery_tokens_failed_attempts_non_negative" CHECK ("auth_schema"."recovery_tokens"."failed_attempts" >= 0);--> statement-breakpoint
ALTER TABLE "auth_schema"."users" ADD CONSTRAINT "chk_users_failed_recovery_count_non_negative" CHECK ("auth_schema"."users"."failed_recovery_count" >= 0);