-- =============================================================================
-- Team SIGMA — Secure Web-Based Banking System (SCMP 401)
-- Idempotent Development & Demo Seed Data (S3-11 / #29)
--
-- Personas seeded:
--   1. Low-Risk Alice  (CUSTOMER, Trust Score 88 / LOW, Current $1,250.0000, L_max $500.0000)
--   2. High-Risk Bob   (CUSTOMER, Trust Score 42 / HIGH, Savings $500.0000, B_min $100.0000)
--   3. Admin Auditor   (ADMIN_AUDITOR)
--   4. Bank Staff      (BANK_STAFF)
--   + 3 active registered billers/merchants in ledger_schema.merchants
--   + Opening balances posted as DEPOSIT ledger transactions (DEBIT CASH_CLEARING /
--     CREDIT customer) so balance = Σ credits − Σ debits from day one (DR-2, ADR 0012)
--
-- Security Notes:
--   - All passwords are stored strictly as BCrypt cost-12 ($2b$12$...) hashes (never
--     plaintext; password inputs are capped at 72 UTF-8 bytes to prevent silent BCrypt
--     truncation).
--   - All MFA secrets, KYC IDs, and phone numbers are real AES-256-GCM ciphertexts in
--     `v1:<iv_b64>:<tag_b64>:<ciphertext_b64>` format (F13, F18) encrypted with the
--     local-dev `MFA_ENCRYPTION_KEY` from `.env.example` using unique deterministic
--     dev IVs so this seed stays idempotent and contains zero plaintext secrets.
--   - All backup codes are 64-char lowercase hex HMAC-SHA256(BACKUP_CODE_PEPPER, normalized_code)
--     digests computed with `.env.example`'s `BACKUP_CODE_PEPPER` (never unsalted SHA-256, F13).
--   - Run `pnpm db:seed` (local development only) to apply this file and print the
--     corresponding local-dev login table. Never execute in production.
--   - Idempotent via ON CONFLICT DO NOTHING; safe to execute repeatedly in local/CI DBs.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. auth_schema: Demo Users, Password History, MFA Factors, Backup Codes
-- -----------------------------------------------------------------------------
INSERT INTO "auth_schema"."users" (
  "user_id",
  "email",
  "full_name",
  "phone_number",
  "password_hash",
  "role",
  "auth_status",
  "mfa_enabled",
  "kyc_verified",
  "kyc_id_encrypted",
  "failed_login_count",
  "version"
)
VALUES
  (
    '11111111-1111-4111-8111-111111111111',
    'alice@sigma.local',
    'Alice Carter',
    'v1:tKjKliwIfx6tUR3n:cZ5J9dkLDUuUEu79ZzLkzQ==:nQfLaMYJUi7ufHk=',
    '$2b$12$Sa6AQPslRnRYAVgkQ.6Lau/lAUdbhRDZ4CzTdpiSxjmmWOO66MAqC',
    'CUSTOMER',
    'ACTIVE',
    true,
    true,
    'v1:REKCGFGSC4RqaRx9:+49JrdFPKJ5bYPglsoFSLg==:KQIXJHY7E2RxXFvGVniLQuTO',
    0,
    1
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    'bob@sigma.local',
    'Bob Mercer',
    'v1:2vp1JoIev+bud2fd:C+UPHr4uSRzaUtSWsVyL9w==:otj3j0qbjU56TdU=',
    '$2b$12$4USGlJ4pji7ttHqpElqbJ.DH.C4TNc71p7SqdmZsf9qsvJKzPR1oC',
    'CUSTOMER',
    'ACTIVE',
    true,
    true,
    'v1:RGR34C9SeC6I3Wzo:tITyJ5z6r4uqh0lxoCW6Xg==:he6vUF9YphKo5dGP0Re1oA==',
    0,
    1
  ),
  (
    '33333333-3333-4333-8333-333333333333',
    'auditor@sigma.local',
    'Elena Vance',
    'v1:3vJnZQw+8zBaoNfF:FkS/zEI0Fq+y22yaUg8mEw==:RS832WKWpv2HfFc=',
    '$2b$12$21FNp1rS57yzN8bZY5ZOMuSyW1rRWQC13bAcn9fsGjjbT7mL6uevy',
    'ADMIN_AUDITOR',
    'ACTIVE',
    true,
    true,
    NULL,
    0,
    1
  ),
  (
    '44444444-4444-4444-8444-444444444444',
    'staff@sigma.local',
    'Marcus Holloway',
    'v1:q51po/wB6ROJiR82:43y1PT61m4XMmaXZfHXJdg==:olGFHiTqGDa4ppY=',
    '$2b$12$npJd4W3gnBmqFPs8OlpmWuoumxJeJmil2Zb8f8A/Rev4sK42TDZA6',
    'BANK_STAFF',
    'ACTIVE',
    true,
    true,
    NULL,
    0,
    1
  )
ON CONFLICT ("user_id") DO NOTHING;

INSERT INTO "auth_schema"."password_history" (
  "password_history_id",
  "user_id",
  "password_hash"
)
VALUES
  (
    '11111111-aaaa-4111-8111-111111111101',
    '11111111-1111-4111-8111-111111111111',
    '$2b$12$Sa6AQPslRnRYAVgkQ.6Lau/lAUdbhRDZ4CzTdpiSxjmmWOO66MAqC'
  ),
  (
    '22222222-aaaa-4222-8222-222222222201',
    '22222222-2222-4222-8222-222222222222',
    '$2b$12$4USGlJ4pji7ttHqpElqbJ.DH.C4TNc71p7SqdmZsf9qsvJKzPR1oC'
  ),
  (
    '33333333-aaaa-4333-8333-333333333301',
    '33333333-3333-4333-8333-333333333333',
    '$2b$12$21FNp1rS57yzN8bZY5ZOMuSyW1rRWQC13bAcn9fsGjjbT7mL6uevy'
  ),
  (
    '44444444-aaaa-4444-8444-444444444401',
    '44444444-4444-4444-8444-444444444444',
    '$2b$12$npJd4W3gnBmqFPs8OlpmWuoumxJeJmil2Zb8f8A/Rev4sK42TDZA6'
  )
ON CONFLICT ("password_history_id") DO NOTHING;

INSERT INTO "auth_schema"."mfa_factors" (
  "mfa_factor_id",
  "user_id",
  "factor_type",
  "mfa_secret_encrypted",
  "is_active",
  "verified_at"
)
VALUES
  (
    '11111111-bbbb-4111-8111-111111111101',
    '11111111-1111-4111-8111-111111111111',
    'TOTP',
    'v1:Q29yQUDFfrVr8Ue+:woBdMa6JzvBeArtakNSBkw==:QmBUaJLQ0bQ0Hk0jCnRuJGti/7WceQfbm5EasBgq+ic=',
    true,
    '2026-12-01T00:00:00.000Z'
  ),
  (
    '22222222-bbbb-4222-8222-222222222201',
    '22222222-2222-4222-8222-222222222222',
    'TOTP',
    'v1:58fXUwAKgn+qEdIk:BsH8KMQWtZvcQNM/asLN8g==:GS4tvxlwFstWFDQ2vO2lH0oJn5Hr25+mEQaKRh8Kk4g=',
    true,
    '2026-12-01T00:00:00.000Z'
  ),
  (
    '33333333-bbbb-4333-8333-333333333301',
    '33333333-3333-4333-8333-333333333333',
    'TOTP',
    'v1:uI2zDMHzHKCv1kel:fvLqUMPN3HUXvmZkIBQ25Q==:NqurrxxjXppS6igwsdCLhSrapY5mOumYcx1hCB4AD80=',
    true,
    '2026-12-01T00:00:00.000Z'
  ),
  (
    '44444444-bbbb-4444-8444-444444444401',
    '44444444-4444-4444-8444-444444444444',
    'TOTP',
    'v1:2XSVjHicZDoTiH4n:SdoyQd9qM6Nczf+cizFEMw==:MYdlz1YEfWoIDT1/G64eIe10f7fsfvymX3GocvRlPAk=',
    true,
    '2026-12-01T00:00:00.000Z'
  )
ON CONFLICT ("mfa_factor_id") DO NOTHING;

INSERT INTO "auth_schema"."mfa_backup_codes" (
  "backup_code_id",
  "user_id",
  "backup_code_hash"
)
VALUES
  (
    '11111111-cccc-4111-8111-111111111101',
    '11111111-1111-4111-8111-111111111111',
    'bcac3343d11104104bc4edff605cddbaa10db6553758ac7afae9a12927bc1e25'
  ),
  (
    '11111111-cccc-4111-8111-111111111102',
    '11111111-1111-4111-8111-111111111111',
    '0d8d671fdaaea5cbdb27d5764e40f2c14e2090642e893abc3a178672977072dc'
  ),
  (
    '22222222-cccc-4222-8222-222222222201',
    '22222222-2222-4222-8222-222222222222',
    '3367afb2633ccd5d814eaed19a17afd9d4c39f5a883d537fe8edd900744021b5'
  ),
  (
    '22222222-cccc-4222-8222-222222222202',
    '22222222-2222-4222-8222-222222222222',
    '601645dd2db0456c7c575af28f25dd2a35bad806d9fbfb61d6c3c62726ce211f'
  ),
  (
    '33333333-cccc-4333-8333-333333333301',
    '33333333-3333-4333-8333-333333333333',
    '137f3d99bb97b6104f16865720fb54310e99e8db3994f5ba249f8a71110b4240'
  ),
  (
    '44444444-cccc-4444-8444-444444444401',
    '44444444-4444-4444-8444-444444444444',
    '4208bbceb25cd237245f0fd090aaaa77bb8765ca5dcf14e2a814aefa8baf4ef0'
  )
ON CONFLICT ("backup_code_id") DO NOTHING;

-- -----------------------------------------------------------------------------
-- 2. risk_schema: Trust Profiles, Evaluations, and EL/NRP Snapshots
-- -----------------------------------------------------------------------------
INSERT INTO "risk_schema"."trust_profiles" (
  "risk_profile_id",
  "user_id",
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
  "last_evaluated_cycle"
)
VALUES
  (
    'a1111111-1111-4111-8111-111111111111',
    '11111111-1111-4111-8111-111111111111',
    88,
    'LOW',
    38,
    30,
    20,
    0,
    0.0200,
    0.7500,
    0,
    false,
    1,
    '2026-12-01T00:00:00.000Z',
    '2026-12'
  ),
  (
    'b2222222-2222-4222-8222-222222222222',
    '22222222-2222-4222-8222-222222222222',
    42,
    'HIGH',
    25,
    15,
    12,
    10,
    0.2500,
    0.7500,
    0,
    false,
    1,
    '2026-12-01T00:00:00.000Z',
    '2026-12'
  )
ON CONFLICT ("risk_profile_id") DO NOTHING;

INSERT INTO "risk_schema"."risk_evaluations" (
  "evaluation_id",
  "risk_profile_id",
  "user_id",
  "account_id",
  "trigger_reason",
  "kyc_score",
  "credit_score",
  "tenure_score",
  "penalty_flags",
  "trust_score",
  "risk_tier",
  "assigned_overdraft_limit",
  "evaluated_at"
)
VALUES
  (
    'a1111111-dddd-4111-8111-111111111101',
    'a1111111-1111-4111-8111-111111111111',
    '11111111-1111-4111-8111-111111111111',
    '550e8400-e29b-41d4-a716-446655440000',
    'INITIAL_ACCOUNT_ONBOARDING',
    38,
    30,
    20,
    0,
    88,
    'LOW',
    500.0000,
    '2026-12-01T00:00:00.000Z'
  ),
  (
    'b2222222-dddd-4222-8222-222222222201',
    'b2222222-2222-4222-8222-222222222222',
    '22222222-2222-4222-8222-222222222222',
    '660e8400-e29b-41d4-a716-446655440001',
    'INITIAL_ACCOUNT_ONBOARDING',
    25,
    15,
    12,
    10,
    42,
    'HIGH',
    0.0000,
    '2026-12-01T00:00:00.000Z'
  )
ON CONFLICT ("evaluation_id") DO NOTHING;

INSERT INTO "risk_schema"."el_nrp_snapshots" (
  "snapshot_id",
  "risk_profile_id",
  "user_id",
  "account_id",
  "billing_cycle",
  "probability_of_default",
  "exposure_at_default",
  "loss_given_default",
  "expected_loss",
  "gross_profit",
  "net_risk_adjusted_profit",
  "overdraft_suspended",
  "evaluated_at",
  "trust_score",
  "risk_tier",
  "consecutive_negative_cycles"
)
VALUES
  (
    'a1111111-eeee-4111-8111-111111111101',
    'a1111111-1111-4111-8111-111111111111',
    '11111111-1111-4111-8111-111111111111',
    '550e8400-e29b-41d4-a716-446655440000',
    '2026-12',
    0.0200,
    0.0000,
    0.7500,
    0.0000,
    18.5000,
    18.5000,
    false,
    '2026-12-01T00:00:00.000Z',
    88,
    'LOW',
    0
  ),
  (
    'b2222222-eeee-4222-8222-222222222201',
    'b2222222-2222-4222-8222-222222222222',
    '22222222-2222-4222-8222-222222222222',
    '660e8400-e29b-41d4-a716-446655440001',
    '2026-12',
    0.2500,
    0.0000,
    0.7500,
    0.0000,
    6.2500,
    6.2500,
    false,
    '2026-12-01T00:00:00.000Z',
    42,
    'HIGH',
    0
  )
ON CONFLICT ("account_id", "billing_cycle") DO NOTHING;

-- -----------------------------------------------------------------------------
-- 3. accounts_schema: Alice Current Account & Bob Savings Account
--    Accounts open at 0.0000; section 4b posts their opening deposits.
-- -----------------------------------------------------------------------------
INSERT INTO "accounts_schema"."accounts" (
  "account_id",
  "account_number",
  "user_id",
  "account_type",
  "status",
  "currency",
  "balance",
  "overdraft_limit",
  "min_balance_floor",
  "interest_rate",
  "version"
)
VALUES
  (
    '550e8400-e29b-41d4-a716-446655440000',
    'SIGMA-000001',
    '11111111-1111-4111-8111-111111111111',
    'CURRENT',
    'ACTIVE',
    'USD',
    0.0000,
    500.0000,
    0.0000,
    0.0000,
    1
  ),
  (
    '660e8400-e29b-41d4-a716-446655440001',
    'SIGMA-000002',
    '22222222-2222-4222-8222-222222222222',
    'SAVINGS',
    'ACTIVE',
    'USD',
    0.0000,
    0.0000,
    100.0000,
    0.0250,
    1
  )
ON CONFLICT ("account_id") DO NOTHING;

INSERT INTO "accounts_schema"."account_daily_balances" (
  "daily_balance_id",
  "account_id",
  "balance_date",
  "min_daily_balance",
  "closing_balance"
)
VALUES
  (
    '550e8400-f111-41d4-a716-446655440000',
    '550e8400-e29b-41d4-a716-446655440000',
    DATE '2026-12-01',
    1250.0000,
    1250.0000
  ),
  (
    '660e8400-f222-41d4-a716-446655440001',
    '660e8400-e29b-41d4-a716-446655440001',
    DATE '2026-12-01',
    500.0000,
    500.0000
  )
ON CONFLICT ("account_id", "balance_date") DO NOTHING;

-- -----------------------------------------------------------------------------
-- 4. ledger_schema: Registered Active Billers & Merchants (SR-3.5)
-- -----------------------------------------------------------------------------
INSERT INTO "ledger_schema"."merchants" (
  "merchant_id",
  "merchant_code",
  "name",
  "category",
  "fee_amount",
  "currency",
  "is_active"
)
VALUES
  (
    '990e8400-e29b-41d4-a716-446655440004',
    'UTIL-POWER-01',
    'Metro Electric Utility',
    'UTILITIES',
    0.0000,
    'USD',
    true
  ),
  (
    '990e8400-e29b-41d4-a716-446655440005',
    'TELECOM-FIBER-01',
    'Sigma Fiber Telecom',
    'TELECOM',
    1.5000,
    'USD',
    true
  ),
  (
    '990e8400-e29b-41d4-a716-446655440006',
    'UTIL-WATER-01',
    'City Water Works',
    'UTILITIES',
    0.0000,
    'USD',
    true
  )
ON CONFLICT ("merchant_id") DO NOTHING;

-- -----------------------------------------------------------------------------
-- 4b. ledger_schema: Opening-Balance Deposits (DR-2, ADR 0012)
--     Each opening balance is a COMPLETED DEPOSIT: DEBIT CASH_CLEARING (internal
--     asset) / CREDIT the customer account (bank liability). A deposit is posted
--     only when its fixed transaction_id is new, so re-running never credits
--     twice. The balance is then set to the account's journal sum, which also
--     repairs databases seeded before journal history existed.
--     The opening deposits are covered by the genesis system.seeded audit event
--     in section 5; the seed writes no per-deposit outbox event.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_opening record;
  v_cash_clearing uuid;
  v_journal_balance numeric(19, 4);
BEGIN
  SELECT "gl_account_id"
  INTO STRICT v_cash_clearing
  FROM "ledger_schema"."gl_accounts"
  WHERE "gl_code" = 'CASH_CLEARING';

  FOR v_opening IN
    SELECT *
    FROM (
      VALUES
        (
          '550e8400-d000-41d4-a716-446655440000'::uuid,
          '550e8400-e29b-41d4-a716-446655440000'::uuid,
          1250.0000::numeric(19, 4),
          '550e8400-d001-41d4-a716-446655440000'::uuid,
          '550e8400-d002-41d4-a716-446655440000'::uuid
        ),
        (
          '660e8400-d000-41d4-a716-446655440001'::uuid,
          '660e8400-e29b-41d4-a716-446655440001'::uuid,
          500.0000::numeric(19, 4),
          '660e8400-d001-41d4-a716-446655440001'::uuid,
          '660e8400-d002-41d4-a716-446655440001'::uuid
        )
    ) AS o ("transaction_id", "account_id", "amount", "debit_entry_id", "credit_entry_id")
  LOOP
    INSERT INTO "ledger_schema"."ledger_transactions" (
      "transaction_id",
      "destination_account_id",
      "transaction_type",
      "status",
      "amount",
      "fee_amount",
      "currency",
      "reference_note",
      "aml_flagged",
      "created_at",
      "settled_at"
    )
    VALUES (
      v_opening."transaction_id",
      v_opening."account_id",
      'DEPOSIT',
      'COMPLETED',
      v_opening."amount",
      0.0000,
      'USD',
      'OPENING_BALANCE',
      false,
      '2026-12-01T00:00:00.000Z',
      '2026-12-01T00:00:00.000Z'
    )
    ON CONFLICT ("transaction_id") DO NOTHING;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    SELECT COALESCE(SUM(CASE WHEN je."side" = 'CREDIT' THEN je."amount" ELSE -je."amount" END), 0)
      + v_opening."amount"
    INTO v_journal_balance
    FROM "ledger_schema"."journal_entries" je
    WHERE je."account_id" = v_opening."account_id";

    INSERT INTO "ledger_schema"."journal_entries" (
      "journal_entry_id",
      "transaction_id",
      "gl_account_id",
      "side",
      "amount",
      "balance_after",
      "created_at"
    )
    VALUES (
      v_opening."debit_entry_id",
      v_opening."transaction_id",
      v_cash_clearing,
      'DEBIT',
      v_opening."amount",
      NULL,
      '2026-12-01T00:00:00.000Z'
    );

    INSERT INTO "ledger_schema"."journal_entries" (
      "journal_entry_id",
      "transaction_id",
      "account_id",
      "side",
      "amount",
      "balance_after",
      "created_at"
    )
    VALUES (
      v_opening."credit_entry_id",
      v_opening."transaction_id",
      v_opening."account_id",
      'CREDIT',
      v_opening."amount",
      v_journal_balance,
      '2026-12-01T00:00:00.000Z'
    );

    UPDATE "accounts_schema"."accounts"
    SET
      "balance" = v_journal_balance,
      "version" = CASE WHEN "balance" = v_journal_balance THEN "version" ELSE "version" + 1 END,
      "updated_at" = now()
    WHERE "account_id" = v_opening."account_id";
  END LOOP;
END
$$;

-- -----------------------------------------------------------------------------
-- 5. audit_schema: Genesis Outbox Event & Hash-Chained Audit Entry (ADR 0005)
--    entry_hash = SHA-256(prev_hash || RFC8785({accountId,action,actorId,amount,
--    eventId,occurredAt,outcome,reasonCode,requestId,resourceId,resourceType,role}))
--    Independently verified by `audit-hash-chain.e2e-spec.ts` (F14).
-- -----------------------------------------------------------------------------
INSERT INTO "audit_schema"."outbox_events" (
  "outbox_id",
  "event_id",
  "aggregate_type",
  "aggregate_id",
  "event_type",
  "payload",
  "status",
  "retry_count",
  "created_at",
  "processed_at"
)
VALUES (
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
  'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
  'system',
  '33333333-3333-4333-8333-333333333333',
  'system.seeded',
  '{"reasonCode":"DEMO_BASELINE_INIT","personas":["alice@sigma.local","bob@sigma.local","auditor@sigma.local","staff@sigma.local"]}'::jsonb,
  'PROCESSED',
  0,
  '2026-12-01T00:00:00.000Z',
  '2026-12-01T00:00:00.000Z'
)
ON CONFLICT ("event_id") DO NOTHING;

INSERT INTO "audit_schema"."audit_logs" (
  "audit_id",
  "event_id",
  "actor_id",
  "account_id",
  "occurred_at",
  "role",
  "action",
  "resource_type",
  "resource_id",
  "amount",
  "outcome",
  "reason_code",
  "request_id",
  "prev_hash",
  "entry_hash"
)
VALUES (
  'dddddddd-dddd-4ddd-8ddd-ddddddddddd1',
  'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
  '33333333-3333-4333-8333-333333333333',
  NULL,
  '2026-12-01T00:00:00.000Z',
  'ADMIN_AUDITOR',
  'system.seeded',
  'system',
  NULL,
  NULL,
  'SUCCESS',
  'DEMO_BASELINE_INIT',
  'req_seed_genesis_0001',
  '0000000000000000000000000000000000000000000000000000000000000000',
  'e9a58bf36faa1415b3938661d4897f84f674381b3cc2e47d024b242fb1d58148'
)
ON CONFLICT ("event_id") DO NOTHING;

COMMIT;
