CREATE TYPE "ledger_schema"."gl_account_class_enum" AS ENUM('ASSET', 'LIABILITY', 'INCOME', 'EXPENSE');--> statement-breakpoint
CREATE TABLE "ledger_schema"."gl_accounts" (
	"gl_account_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"gl_code" varchar(32) NOT NULL,
	"name" varchar(120) NOT NULL,
	"gl_class" "ledger_schema"."gl_account_class_enum" NOT NULL,
	"currency" char(3) DEFAULT 'USD' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_gl_accounts_gl_code" UNIQUE("gl_code"),
	CONSTRAINT "chk_gl_accounts_gl_code_format" CHECK ("ledger_schema"."gl_accounts"."gl_code" ~ '^[A-Z][A-Z0-9_]*$'),
	CONSTRAINT "chk_gl_accounts_currency_usd" CHECK ("ledger_schema"."gl_accounts"."currency" = 'USD')
);
--> statement-breakpoint
ALTER TABLE "ledger_schema"."journal_entries" ALTER COLUMN "account_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_schema"."journal_entries" ALTER COLUMN "balance_after" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_schema"."journal_entries" ADD COLUMN "gl_account_id" uuid;--> statement-breakpoint
ALTER TABLE "ledger_schema"."journal_entries" ADD CONSTRAINT "journal_entries_account_id_accounts_account_id_fk" FOREIGN KEY ("account_id") REFERENCES "accounts_schema"."accounts"("account_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_schema"."journal_entries" ADD CONSTRAINT "journal_entries_gl_account_id_gl_accounts_gl_account_id_fk" FOREIGN KEY ("gl_account_id") REFERENCES "ledger_schema"."gl_accounts"("gl_account_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_schema"."ledger_transactions" ADD CONSTRAINT "ledger_transactions_source_account_id_accounts_account_id_fk" FOREIGN KEY ("source_account_id") REFERENCES "accounts_schema"."accounts"("account_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_schema"."ledger_transactions" ADD CONSTRAINT "fk_ledger_tx_destination_account" FOREIGN KEY ("destination_account_id") REFERENCES "accounts_schema"."accounts"("account_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_schema"."payment_holds" ADD CONSTRAINT "payment_holds_source_account_id_accounts_account_id_fk" FOREIGN KEY ("source_account_id") REFERENCES "accounts_schema"."accounts"("account_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_journal_entries_gl_account_created" ON "ledger_schema"."journal_entries" USING btree ("gl_account_id","created_at" desc) WHERE "ledger_schema"."journal_entries"."gl_account_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_schema"."journal_entries" ADD CONSTRAINT "chk_journal_entries_exactly_one_account" CHECK (num_nonnulls("ledger_schema"."journal_entries"."account_id", "ledger_schema"."journal_entries"."gl_account_id") = 1);--> statement-breakpoint
ALTER TABLE "ledger_schema"."journal_entries" ADD CONSTRAINT "chk_journal_entries_balance_after_customer_only" CHECK (("ledger_schema"."journal_entries"."account_id" IS NULL) = ("ledger_schema"."journal_entries"."balance_after" IS NULL));--> statement-breakpoint
ALTER TABLE "ledger_schema"."ledger_transactions" ADD CONSTRAINT "chk_ledger_transactions_shape_by_type" CHECK (("ledger_schema"."ledger_transactions"."transaction_type" IN ('DEPOSIT', 'INTEREST') AND "ledger_schema"."ledger_transactions"."source_account_id" IS NULL AND "ledger_schema"."ledger_transactions"."destination_account_id" IS NOT NULL AND "ledger_schema"."ledger_transactions"."merchant_id" IS NULL)
        OR ("ledger_schema"."ledger_transactions"."transaction_type" = 'WITHDRAWAL' AND "ledger_schema"."ledger_transactions"."source_account_id" IS NOT NULL AND "ledger_schema"."ledger_transactions"."destination_account_id" IS NULL AND "ledger_schema"."ledger_transactions"."merchant_id" IS NULL)
        OR ("ledger_schema"."ledger_transactions"."transaction_type" = 'TRANSFER' AND "ledger_schema"."ledger_transactions"."source_account_id" IS NOT NULL AND "ledger_schema"."ledger_transactions"."destination_account_id" IS NOT NULL AND "ledger_schema"."ledger_transactions"."merchant_id" IS NULL)
        OR ("ledger_schema"."ledger_transactions"."transaction_type" = 'PAYMENT' AND "ledger_schema"."ledger_transactions"."source_account_id" IS NOT NULL AND "ledger_schema"."ledger_transactions"."destination_account_id" IS NULL AND "ledger_schema"."ledger_transactions"."merchant_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "ledger_schema"."ledger_transactions" ADD CONSTRAINT "chk_ledger_transactions_pending_only_payment" CHECK ("ledger_schema"."ledger_transactions"."status" <> 'PENDING_SETTLEMENT' OR "ledger_schema"."ledger_transactions"."transaction_type" = 'PAYMENT');