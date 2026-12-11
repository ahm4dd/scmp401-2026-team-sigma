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
--   - All passwords are stored strictly as BCrypt cost-12 hashes (never plaintext;
--     password inputs are capped at 72 UTF-8 bytes to prevent silent BCrypt truncation).
--   - All MFA secrets, KYC IDs, and phone numbers are AES-256-GCM encrypted dev fixtures
--     in `v1:<iv>:<tag>:<ciphertext>` format (F13).
--   - All backup codes are 64-char lowercase hex HMAC-SHA256(BACKUP_CODE_PEPPER, normalized_code)
--     digests (never unsalted SHA-256, F13).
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
    'v1:5da57dd52cf57263ff7a1287:22bbdbecd64d4342b94ea2ba87e54311:438e6b60d7e0e18e39ecfc',
    '$2a$12$FqHFWMC0VLeAMF3aW8cehuDDn7RqtU1iiCpsGGsXXo9FEhijH/5B2',
    'CUSTOMER',
    'ACTIVE',
    true,
    true,
    'v1:7b1e4d040399af70b5d1e7be:f85cfbb159e2e7a34f91a373cdcd43f4:2152e9e392d16db644b79c4931c76da529916c',
    0,
    1
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    'bob@sigma.local',
    'Bob Mercer',
    'v1:1d97b8d536021200106b02c3:eb6610648bf9433e9a88b013e01d6e81:07fc51802ab67c300deefe',
    '$2a$12$F8wWEyUZ8lbrVITOpL..buzkWNDH.o6zevkBLmNpLWYLz7dtyVLQa',
    'CUSTOMER',
    'ACTIVE',
    true,
    true,
    'v1:d2c1f51a9de8b664e935a37a:3d0806c2d48297088bd9d2ef4587d7d2:9d0e91f8304e49e9fd9621002e41758b8c',
    0,
    1
  ),
  (
    '33333333-3333-4333-8333-333333333333',
    'auditor@sigma.local',
    'Elena Vance',
    'v1:cfa2bba6ea5649e9c534bc15:b6305d76de4164e7f4b1aeedd7a881eb:5df84ce33dda3e72940f39',
    '$2a$12$n8ZYmUIdKtXPLZeqs9Gr6u2QD/s62BkxMRaVL7Do2iFHOHGVPS5Lm',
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
    'v1:0672aa3b717f646b71fe7c7d:607b30676ee014ffabde72ae5ff3043d:1ae981dcf0c0eb6c6e0714',
    '$2a$12$OWa3baEHfGPGPWVRuAxeV.jdjX/0KgNvIIkYSwGk3nYOGYB5Fprsa',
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
    '$2a$12$FqHFWMC0VLeAMF3aW8cehuDDn7RqtU1iiCpsGGsXXo9FEhijH/5B2'
  ),
  (
    '22222222-aaaa-4222-8222-222222222201',
    '22222222-2222-4222-8222-222222222222',
    '$2a$12$F8wWEyUZ8lbrVITOpL..buzkWNDH.o6zevkBLmNpLWYLz7dtyVLQa'
  ),
  (
    '33333333-aaaa-4333-8333-333333333301',
    '33333333-3333-4333-8333-333333333333',
    '$2a$12$n8ZYmUIdKtXPLZeqs9Gr6u2QD/s62BkxMRaVL7Do2iFHOHGVPS5Lm'
  ),
  (
    '44444444-aaaa-4444-8444-444444444401',
    '44444444-4444-4444-8444-444444444444',
    '$2a$12$OWa3baEHfGPGPWVRuAxeV.jdjX/0KgNvIIkYSwGk3nYOGYB5Fprsa'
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
    'v1:7e8df6b2210e79abf5cd6d87:6110eecb7ebe757f05d77b254901dcda:bc59906aa936c74e5e7165eb2dc4bdb6',
    true,
    '2026-12-01T00:00:00.000Z'
  ),
  (
    '22222222-bbbb-4222-8222-222222222201',
    '22222222-2222-4222-8222-222222222222',
    'TOTP',
    'v1:05147bae8935bf751fda50ad:c0bc2e7da659e1eb242040148ed2377b:438c0ebe2f6e1929641cca3d89510fc0',
    true,
    '2026-12-01T00:00:00.000Z'
  ),
  (
    '33333333-bbbb-4333-8333-333333333301',
    '33333333-3333-4333-8333-333333333333',
    'TOTP',
    'v1:4f40ae9d101d03004fe235e5:204c08c99aa8c7067a69fa992b46ddcc:ba169065234942023ffc2b5648351ac0',
    true,
    '2026-12-01T00:00:00.000Z'
  ),
  (
    '44444444-bbbb-4444-8444-444444444401',
    '44444444-4444-4444-8444-444444444444',
    'TOTP',
    'v1:60a87c68dc6666947e42b3fc:373c2f69164e1c8ed75b86bc65399ecd:901c88d3aeea7694323b5e7f783432ff',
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
    'b9d8bb40bf5484a187545cb441b42d320a61d5f09e87ed1f702a913c7db7d2cf'
  ),
  (
    '11111111-cccc-4111-8111-111111111102',
    '11111111-1111-4111-8111-111111111111',
    '7d67dec545bd1c5cd62a722ada7ec8e324ce7100984de410b78dffa0977b83f6'
  ),
  (
    '22222222-cccc-4222-8222-222222222201',
    '22222222-2222-4222-8222-222222222222',
    '86f6ac424e833db567317352a69669fdfc93998d9bb944e08d77a1cb1d5f7c7c'
  ),
  (
    '22222222-cccc-4222-8222-222222222202',
    '22222222-2222-4222-8222-222222222222',
    '1c5f39c25a63bf33a057b37f9908d310f7def100488b4c9e6f233c8946486a90'
  ),
  (
    '33333333-cccc-4333-8333-333333333301',
    '33333333-3333-4333-8333-333333333333',
    '8898adcbfe8c55f2abb6a4865944f410cd872fa234cc36e13caf474f8b71013f'
  ),
  (
    '44444444-cccc-4444-8444-444444444401',
    '44444444-4444-4444-8444-444444444444',
    '127fea1a4fcbb1ba37c4a037f5f36662c9048bfb9b6a397f182a1893028cd52d'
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
  "evaluated_at"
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
    '2026-12-01T00:00:00.000Z'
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
    '2026-12-01T00:00:00.000Z'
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
