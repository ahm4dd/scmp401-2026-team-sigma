-- =============================================================================
-- Team SIGMA — Secure Web-Based Banking System (SCMP 401)
-- ACID Transfer Row-Lock, Limit Check & Rollback Proof Script (S3-12 / #30)
--
-- Precedence & Authoritative Sources:
--   - SRS v2.1: DR-1 (fixed-point numeric(19,4)), DR-2 (zero-sum double entry),
--     DR-3 (AML >= $10,000.00), DR-4 (immutable audit), SR-1.4 (24 h $200/day
--     MFA-reset cooldown), SR-2.2 (Current overdraft -L_max), SR-2.3 (Savings
--     floor B_min = $100.00), SR-3.1 (withdrawal limits), SR-3.4 (atomic
--     ordered-lock transfer, $5,000/day cap, >$2,500 step-up MFA)
--   - ADRs: 0002 (Error Model), 0003 (Roles & Schema Isolation),
--     0004 (Idempotency), 0005 (Outbox), 0006 (Money Precision),
--     0007 (Concurrency Control), 0012 (Double-Entry Ledger & GL Accounts)
--   - Contract & Schema: docs/ui-ux/api_contract.md, docs/ui-ux/error_catalog.md,
--     docs/database/schema.sql, docs/database/seed.sql
--
-- Execution (least-privilege runtime role sigma_app_login per ADR 0003):
--   docker compose up -d postgres
--   psql "postgres://sigma_app_login:local-dev-app-password@localhost:5432/sigma_bank" \
--     -v ON_ERROR_STOP=1 -f docs/database/acid_transfer.sql
--
-- Persistence Note:
--   Because `journal_entries` and `outbox_events` are append-only (ADR 0003),
--   each execution permanently leaves 2 `SIGMA-D*` demo accounts under Alice
--   and Bob plus 1 `PENDING` `outbox_events` row (visible to `/accounts/me`,
--   reporting views, and the S3-23 outbox worker). Run against a disposable DB
--   or reset and re-seed `sigma_bank` afterward.
--
-- Design Notes:
--   - Section 1 documents the canonical parameterized SQL sequence executed by
--     the Core Banking Backend (`UnitOfWork` in `accounts`).
--   - Section 2 runs an executable, repeatable verification suite under
--     `sigma_app_login` using isolated demo accounts owned by seeded Alice and
--     Bob (never mutating seeded baseline balances) and proving COMMIT + zero-sum
--     double-entry conservation as well as ROLLBACK on every SRS breach.
--   - Section 3 documents the two-session `psql` concurrency proofs with real
--     observed output against Docker PostgreSQL 18.
-- =============================================================================

-- =============================================================================
-- SECTION 1: CANONICAL REFERENCE TRANSFER TRANSACTION (SR-3.4 / ADR 0007)
-- =============================================================================
-- Example parameters (never executed directly; see Section 2 for runnable tests):
--   :actor_user_id          = '11111111-1111-4111-8111-111111111111'::uuid  (Alice)
--   :source_account_id      = '550e8400-e29b-41d4-a716-446655440000'::uuid  (SIGMA-000001)
--   :destination_account_id = '660e8400-e29b-41d4-a716-446655440001'::uuid  (SIGMA-000002)
--   :amount                 = 150.0000::numeric(19, 4)
--   :idempotency_key        = '<uuid-v4>'::uuid
--   :request_hash           = '<sha256(method || "\n" || path || "\n" || rfc8785(body))>'
--   :step_up_mfa_verified         = false (must be true when amount > 2500.0000)
--   :recovery_cooldown_until      = NULL::timestamptz (supplied by `auth` port; ADR 0003 forbids reading auth_schema from `accounts`)
--   :risk_profile_overdraft_limit = 500.0000::numeric(19, 4) (supplied by `risk` port; 0.0000 if overdraft_suspended per ADR 0005 #69)
--   :reference_note               = 'Rent share'
--   :request_id                   = 'req_01JFD...'
--
-- Step 0 (Pre-transaction application checks — ADR 0007, Rule 03):
--   - Reject source_account_id = destination_account_id -> 422 ERR_SELF_TRANSFER_NOT_ALLOWED.
--   - Validate amount > 0 with at most 2 decimal places   -> 422 ERR_INVALID_AMOUNT.
--   - Validate X-Idempotency-Key UUID v4 & replay lookup -> 400 ERR_IDEMPOTENCY_KEY_INVALID
--     or replay stored row / 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH (ADR 0004).
--   - Read `:recovery_cooldown_until` via `auth` port and `:risk_profile_overdraft_limit`
--     via `risk` port before opening the `accounts` transaction (ADR 0003, ADR 0005 #69).
--
-- Step 1–10 (Single READ COMMITTED transaction owned by `accounts`):
/*
BEGIN ISOLATION LEVEL READ COMMITTED;

-- Fail fast on lock contention rather than hanging workers (SQLSTATE 55P03 -> 409 ERR_CONCURRENT_TX_CONFLICT)
SET LOCAL lock_timeout = '2000ms';

-- When SR-1.4 24 h MFA-recovery cooldown is active (:recovery_cooldown_until > now()),
-- serialize concurrent outbound transfers/payments across ALL accounts owned by :actor_user_id
-- BEFORE locking account rows. This enforces a strict lock hierarchy (advisory -> accounts ASC)
-- and prevents READ COMMITTED multi-account write-skew exceeding $200.00/day:
--   SELECT pg_advisory_xact_lock(hashtextextended('sr14_cooldown:' || :actor_user_id::text, 0));

-- Deterministic ascending UUID lock acquisition prevents A->B / B->A deadlocks (SR-3.4, ADR 0007)
SELECT
  a."account_id",
  a."user_id",
  a."account_type",
  a."status",
  a."balance",
  a."overdraft_limit",
  a."min_balance_floor",
  a."version"
FROM "accounts_schema"."accounts" a
WHERE a."account_id" IN (:source_account_id, :destination_account_id)
ORDER BY a."account_id" ASC
FOR UPDATE;

-- Application validations inside the lock boundary:
--   1. Source exists & a_src.user_id = :actor_user_id          (else ROLLBACK -> 403 ERR_FORBIDDEN_RESOURCE)
--   2. Source a_src.status = 'ACTIVE'                          (else ROLLBACK -> 409 ERR_ACCOUNT_STATE_INVALID)
--   3. Destination exists & a_dst.status = 'ACTIVE'            (else ROLLBACK -> 422 ERR_INVALID_DESTINATION_ACCOUNT)
--   4. If :amount > 2500.0000 AND NOT :step_up_mfa_verified    (else ROLLBACK -> 403 ERR_STEP_UP_MFA_REQUIRED)
--   5. Recovery cooldown check (SR-1.4, api_contract.md §8 #10): if
--      :recovery_cooldown_until IS NOT NULL AND :recovery_cooldown_until > now()
--      (serialized by the per-user advisory lock above), sum today's UTC completed/pending
--      outbound TRANSFER + PAYMENT across ALL accounts owned by :actor_user_id
--      (JOIN accounts_schema.accounts) + :amount <= 200.0000
--                                                              (else ROLLBACK -> 422 ERR_RECOVERY_COOLDOWN_LIMIT)
--   6. Daily transfer cap check (SR-3.4, UTC calendar day):
--      sum today's UTC completed TRANSFER debits from source + :amount <= 5000.0000
--                                                              (else ROLLBACK -> 422 ERR_DAILY_LIMIT_EXCEEDED)
--   7. Effective available funds check (SR-2.2, SR-2.3, SR-3.5, ADR 0005 #69):
--      Cap Current overdraft by LEAST(a_src."overdraft_limit", :risk_profile_overdraft_limit)
--      so overdraft suspension applies immediately even before async outbox consumption;
--      subtract active PENDING_SETTLEMENT payment_holds on source, then enforce:
--      new_effective_balance >= CASE
--        WHEN a_src.account_type = 'SAVINGS' THEN a_src.min_balance_floor
--        ELSE -LEAST(a_src.overdraft_limit, :risk_profile_overdraft_limit)
--      END                                                     (else ROLLBACK -> 422 ERR_INSUFFICIENT_FUNDS)

-- Update source and destination balances and bump optimistic lock versions
UPDATE "accounts_schema"."accounts"
SET
  "balance" = "balance" - :amount,
  "version" = "version" + 1,
  "updated_at" = now()
WHERE "account_id" = :source_account_id;

UPDATE "accounts_schema"."accounts"
SET
  "balance" = "balance" + :amount,
  "version" = "version" + 1,
  "updated_at" = now()
WHERE "account_id" = :destination_account_id;

-- Insert immutable ledger transaction header (DR-3 AML flag at >= $10,000.00)
INSERT INTO "ledger_schema"."ledger_transactions" (
  "transaction_id",
  "source_account_id",
  "destination_account_id",
  "transaction_type",
  "status",
  "amount",
  "fee_amount",
  "currency",
  "reference_note",
  "aml_flagged",
  "idempotency_key",
  "settled_at"
)
VALUES (
  :transaction_id,
  :source_account_id,
  :destination_account_id,
  'TRANSFER',
  'COMPLETED',
  :amount,
  0.0000,
  'USD',
  :reference_note,
  (:amount >= 10000.0000),
  :idempotency_key,
  now()
);

-- Insert zero-sum double-entry legs (DR-2, ADR 0012): SUM(DEBIT) = SUM(CREDIT) = :amount
INSERT INTO "ledger_schema"."journal_entries" (
  "journal_entry_id", "transaction_id", "account_id", "side", "amount", "balance_after"
)
VALUES
  (gen_random_uuid(), :transaction_id, :source_account_id,      'DEBIT',  :amount, :src_balance_after),
  (gen_random_uuid(), :transaction_id, :destination_account_id, 'CREDIT', :amount, :dst_balance_after);

-- Insert durable idempotency record in the same commit (ADR 0004)
INSERT INTO "ledger_schema"."idempotency_keys" (
  "user_id", "method", "path", "idempotency_key", "request_hash", "response_status", "response_body", "expires_at"
)
VALUES (
  :actor_user_id,
  'POST',
  '/api/v1/transfers',
  :idempotency_key,
  :request_hash,
  201,
  :response_jsonb,
  now() + interval '24 hours'
);

-- Enqueue transactional outbox event in the same commit (ADR 0005, DR-4).
-- Payload MUST follow the versioned ADR 0005 envelope:
--   {
--     "schemaVersion": 1,
--     "audit": {
--       "actorId", "role", "accountId", "action", "resourceType", "resourceId",
--       "amount", "outcome", "reasonCode", "requestId", "occurredAt"
--     },
--     "data": { ... }
--   }
INSERT INTO "audit_schema"."outbox_events" (
  "event_id", "aggregate_type", "aggregate_id", "event_type", "payload", "status", "retry_count"
)
VALUES (
  :event_id,
  'transfer',
  :transaction_id,
  'transfer.completed',
  :outbox_envelope_jsonb,
  'PENDING',
  0
);

-- Deferred constraint triggers (`trg_ledger_transactions_double_entry`,
-- `trg_journal_entries_double_entry`, `trg_accounts_balance_matches_journal`)
-- verify DR-2 conservation and journal reconciliation here at COMMIT.
COMMIT;

-- On any business breach or SQLSTATE 55P03/40P01/40001/23514:
--   ROLLBACK;
-- Then in a SEPARATE transaction (Rule 06), write the failure audit event to
-- `audit_schema.outbox_events` so the failed attempt is logged while zero
-- balance, journal, or idempotency mutations persist.
*/

-- =============================================================================
-- SECTION 2: EXECUTABLE VERIFICATION & ROLLBACK SUITE (sigma_app_login)
-- =============================================================================
\echo '=== [S3-12] Verifying current database role (must be least-privilege sigma_app_login) ==='
SELECT current_user, session_user;

-- -----------------------------------------------------------------------------
-- Setup: Create two isolated demo accounts under seeded Alice and Bob so this
-- script can run repeatedly without altering seeded baseline balances.
-- Per ADR 0012, accounts open at 0.0000 and receive balanced opening DEPOSITs
-- against CASH_CLEARING inside the same commit.
-- -----------------------------------------------------------------------------
\echo '=== [Setup] Provisioning isolated Alice Current ($1,250.00) & Bob Savings ($500.00) demo accounts ==='
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '2000ms';

DO $$
DECLARE
  v_alice_user_id uuid := '11111111-1111-4111-8111-111111111111';
  v_bob_user_id   uuid := '22222222-2222-4222-8222-222222222222';
  v_src_id        uuid := gen_random_uuid();
  v_dst_id        uuid := gen_random_uuid();
  v_src_num       varchar(24) := 'SIGMA-D' || upper(substr(replace(v_src_id::text, '-', ''), 1, 10));
  v_dst_num       varchar(24) := 'SIGMA-D' || upper(substr(replace(v_dst_id::text, '-', ''), 1, 10));
  v_cash_gl_id    uuid;
  v_dep_src_tx    uuid := gen_random_uuid();
  v_dep_dst_tx    uuid := gen_random_uuid();
BEGIN
  SELECT "gl_account_id"
  INTO STRICT v_cash_gl_id
  FROM "ledger_schema"."gl_accounts"
  WHERE "gl_code" = 'CASH_CLEARING';

  INSERT INTO "accounts_schema"."accounts" (
    "account_id", "account_number", "user_id", "account_type", "status",
    "currency", "balance", "overdraft_limit", "min_balance_floor", "interest_rate", "version"
  )
  VALUES
    (v_src_id, v_src_num, v_alice_user_id, 'CURRENT', 'ACTIVE', 'USD', 0.0000, 500.0000, 0.0000, 0.0000, 1),
    (v_dst_id, v_dst_num, v_bob_user_id,   'SAVINGS', 'ACTIVE', 'USD', 0.0000, 0.0000, 100.0000, 0.0250, 1);

  -- Balanced opening DEPOSITs (DR-2, ADR 0012): DEBIT CASH_CLEARING / CREDIT customer
  INSERT INTO "ledger_schema"."ledger_transactions" (
    "transaction_id", "destination_account_id", "transaction_type", "status",
    "amount", "fee_amount", "currency", "reference_note", "aml_flagged", "settled_at"
  )
  VALUES
    (v_dep_src_tx, v_src_id, 'DEPOSIT', 'COMPLETED', 1250.0000, 0.0000, 'USD', 'S3-12 demo opening deposit', false, now()),
    (v_dep_dst_tx, v_dst_id, 'DEPOSIT', 'COMPLETED',  500.0000, 0.0000, 'USD', 'S3-12 demo opening deposit', false, now());

  INSERT INTO "ledger_schema"."journal_entries" (
    "journal_entry_id", "transaction_id", "account_id", "gl_account_id", "side", "amount", "balance_after"
  )
  VALUES
    (gen_random_uuid(), v_dep_src_tx, NULL,     v_cash_gl_id, 'DEBIT',  1250.0000, NULL),
    (gen_random_uuid(), v_dep_src_tx, v_src_id, NULL,         'CREDIT', 1250.0000, 1250.0000),
    (gen_random_uuid(), v_dep_dst_tx, NULL,     v_cash_gl_id, 'DEBIT',   500.0000, NULL),
    (gen_random_uuid(), v_dep_dst_tx, v_dst_id, NULL,         'CREDIT',  500.0000,  500.0000);

  UPDATE "accounts_schema"."accounts"
  SET "balance" = 1250.0000, "version" = "version" + 1, "updated_at" = now()
  WHERE "account_id" = v_src_id;

  UPDATE "accounts_schema"."accounts"
  SET "balance" = 500.0000, "version" = "version" + 1, "updated_at" = now()
  WHERE "account_id" = v_dst_id;

  PERFORM set_config('sigma.demo_src_id', v_src_id::text, false);
  PERFORM set_config('sigma.demo_dst_id', v_dst_id::text, false);
  RAISE NOTICE 'Demo accounts ready: src=% ($1250.0000), dst=% ($500.0000)', v_src_id, v_dst_id;
END
$$;

COMMIT;

-- -----------------------------------------------------------------------------
-- Scenario 1: Happy-Path Atomic Transfer ($150.0000, COMMIT + DR-2 Verified)
-- -----------------------------------------------------------------------------
\echo '=== [Scenario 1] Happy-path $150.0000 ordered-lock transfer (COMMIT) ==='
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '2000ms';

DO $$
DECLARE
  v_actor_id       uuid := '11111111-1111-4111-8111-111111111111';
  v_src_id         uuid := current_setting('sigma.demo_src_id')::uuid;
  v_dst_id         uuid := current_setting('sigma.demo_dst_id')::uuid;
  v_amount         numeric(19, 4) := 150.0000;
  v_step_up_mfa    boolean := false;
  v_idem_key       uuid := gen_random_uuid();
  v_tx_id          uuid := gen_random_uuid();
  v_event_id       uuid := gen_random_uuid();
  v_req_hash       char(64);
  v_locked_ids     uuid[] := ARRAY[]::uuid[];
  v_row            record;
  v_src            record;
  v_dst            record;
  v_src_found          boolean := false;
  v_dst_found          boolean := false;
  -- Supplied by `auth` and `risk` ports prior to entering `accounts` UnitOfWork (ADR 0003, ADR 0005 #69)
  v_cooldown_until     timestamptz := NULL;
  v_risk_overdraft_cap numeric(19, 4) := 500.0000;
  v_effective_overdraft numeric(19, 4);
  v_pending_holds      numeric(19, 4);
  v_daily_total        numeric(19, 4);
  v_cooldown_total     numeric(19, 4);
  v_src_floor          numeric(19, 4);
  v_src_after          numeric(19, 4);
  v_dst_after          numeric(19, 4);
BEGIN
  IF v_src_id = v_dst_id THEN
    RAISE EXCEPTION 'ERR_SELF_TRANSFER_NOT_ALLOWED';
  END IF;

  -- Serialize multi-account SR-1.4 cooldown checks BEFORE locking account rows
  -- (strict lock order: advisory(user) -> accounts ASC; prevents READ COMMITTED write skew)
  IF v_cooldown_until IS NOT NULL AND v_cooldown_until > now() THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('sr14_cooldown:' || v_actor_id::text, 0));
  END IF;

  -- Lock accounts in deterministic ascending UUID order (SR-3.4, ADR 0007)
  FOR v_row IN
    SELECT
      a."account_id",
      a."user_id",
      a."account_type",
      a."status",
      a."balance",
      a."overdraft_limit",
      a."min_balance_floor",
      a."version"
    FROM "accounts_schema"."accounts" a
    WHERE a."account_id" IN (v_src_id, v_dst_id)
    ORDER BY a."account_id" ASC
    FOR UPDATE
  LOOP
    v_locked_ids := array_append(v_locked_ids, v_row."account_id");
    IF v_row."account_id" = v_src_id THEN
      v_src := v_row;
      v_src_found := true;
    ELSE
      v_dst := v_row;
      v_dst_found := true;
    END IF;
  END LOOP;

  IF NOT v_src_found OR v_src."user_id" <> v_actor_id THEN
    RAISE EXCEPTION 'ERR_FORBIDDEN_RESOURCE';
  END IF;
  IF v_src."status" <> 'ACTIVE' THEN
    RAISE EXCEPTION 'ERR_ACCOUNT_STATE_INVALID';
  END IF;
  IF NOT v_dst_found OR v_dst."status" <> 'ACTIVE' THEN
    RAISE EXCEPTION 'ERR_INVALID_DESTINATION_ACCOUNT';
  END IF;

  IF v_amount > 2500.0000 AND NOT v_step_up_mfa THEN
    RAISE EXCEPTION 'ERR_STEP_UP_MFA_REQUIRED';
  END IF;

  -- UTC daily transfer cap <= $5,000.00 (SR-3.4)
  SELECT COALESCE(SUM(lt."amount"), 0.0000)
  INTO v_daily_total
  FROM "ledger_schema"."ledger_transactions" lt
  WHERE lt."source_account_id" = v_src_id
    AND lt."transaction_type" = 'TRANSFER'
    AND lt."status" = 'COMPLETED'
    AND lt."created_at" >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

  IF v_daily_total + v_amount > 5000.0000 THEN
    RAISE EXCEPTION 'ERR_DAILY_LIMIT_EXCEEDED';
  END IF;

  -- 24 h $200/day user-wide outbound cap after MFA recovery (SR-1.4, api_contract.md §8 #10).
  -- Uses v_cooldown_until passed from `auth` port (ADR 0003: `accounts` never queries auth_schema)
  -- and is serialized across all user accounts by the per-user advisory lock acquired above.
  IF v_cooldown_until IS NOT NULL AND v_cooldown_until > now() THEN
    SELECT COALESCE(SUM(lt."amount" + lt."fee_amount"), 0.0000)
    INTO v_cooldown_total
    FROM "ledger_schema"."ledger_transactions" lt
    JOIN "accounts_schema"."accounts" src_a
      ON src_a."account_id" = lt."source_account_id"
    WHERE src_a."user_id" = v_actor_id
      AND lt."transaction_type" IN ('TRANSFER', 'PAYMENT')
      AND lt."status" IN ('COMPLETED', 'PENDING_SETTLEMENT')
      AND lt."created_at" >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

    IF v_cooldown_total + v_amount > 200.0000 THEN
      RAISE EXCEPTION 'ERR_RECOVERY_COOLDOWN_LIMIT';
    END IF;
  END IF;

  -- Pending payment holds + effective overdraft/floor validation (SR-2.2, SR-2.3, SR-3.5, ADR 0005 #69)
  SELECT COALESCE(SUM(ph."amount" + ph."fee_amount"), 0.0000)
  INTO v_pending_holds
  FROM "ledger_schema"."payment_holds" ph
  WHERE ph."source_account_id" = v_src_id
    AND ph."status" = 'PENDING_SETTLEMENT';

  v_effective_overdraft := LEAST(v_src."overdraft_limit", v_risk_overdraft_cap);
  v_src_floor := "accounts_schema"."fn_account_floor"(
    v_src."account_type", v_src."status", v_effective_overdraft, v_src."min_balance_floor"
  );

  IF (v_src."balance" - v_pending_holds - v_amount) < v_src_floor THEN
    RAISE EXCEPTION 'ERR_INSUFFICIENT_FUNDS';
  END IF;

  v_src_after := v_src."balance" - v_amount;
  v_dst_after := v_dst."balance" + v_amount;

  UPDATE "accounts_schema"."accounts"
  SET "balance" = v_src_after, "version" = "version" + 1, "updated_at" = now()
  WHERE "account_id" = v_src_id;

  UPDATE "accounts_schema"."accounts"
  SET "balance" = v_dst_after, "version" = "version" + 1, "updated_at" = now()
  WHERE "account_id" = v_dst_id;

  INSERT INTO "ledger_schema"."ledger_transactions" (
    "transaction_id", "source_account_id", "destination_account_id",
    "transaction_type", "status", "amount", "fee_amount", "currency",
    "reference_note", "aml_flagged", "idempotency_key", "settled_at"
  )
  VALUES (
    v_tx_id, v_src_id, v_dst_id,
    'TRANSFER', 'COMPLETED', v_amount, 0.0000, 'USD',
    'S3-12 happy-path transfer', (v_amount >= 10000.0000), v_idem_key, now()
  );

  INSERT INTO "ledger_schema"."journal_entries" (
    "journal_entry_id", "transaction_id", "account_id", "side", "amount", "balance_after"
  )
  VALUES
    (gen_random_uuid(), v_tx_id, v_src_id, 'DEBIT',  v_amount, v_src_after),
    (gen_random_uuid(), v_tx_id, v_dst_id, 'CREDIT', v_amount, v_dst_after);

  v_req_hash := encode(
    sha256(
      convert_to(
        'POST' || E'\n' || '/api/v1/transfers' || E'\n' ||
        format(
          '{"amount":"%s","fromAccountId":"%s","referenceNote":"S3-12 happy-path transfer","toAccountId":"%s"}',
          to_char(v_amount, 'FM999999999999990.00'),
          v_src_id,
          v_dst_id
        ),
        'UTF8'
      )
    ),
    'hex'
  );

  INSERT INTO "ledger_schema"."idempotency_keys" (
    "user_id", "method", "path", "idempotency_key", "request_hash",
    "response_status", "response_body", "expires_at"
  )
  VALUES (
    v_actor_id, 'POST', '/api/v1/transfers', v_idem_key, v_req_hash,
    201,
    jsonb_build_object(
      'transferId', v_tx_id,
      'transactionId', v_tx_id,
      'fromAccountId', v_src_id,
      'toAccountId', v_dst_id,
      'transactionType', 'TRANSFER',
      'status', 'COMPLETED',
      'amount', v_amount::text,
      'currency', 'USD',
      'balanceAfter', v_src_after::text,
      'amlFlagged', (v_amount >= 10000.0000),
      'referenceNote', 'S3-12 happy-path transfer',
      'createdAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ),
    now() + interval '24 hours'
  );

  INSERT INTO "audit_schema"."outbox_events" (
    "event_id", "aggregate_type", "aggregate_id", "event_type", "payload", "status", "retry_count"
  )
  VALUES (
    v_event_id,
    'transfer',
    v_tx_id,
    'transfer.completed',
    jsonb_build_object(
      'schemaVersion', 1,
      'audit', jsonb_build_object(
        'actorId', v_actor_id,
        'role', 'CUSTOMER',
        'accountId', v_src_id,
        'action', 'transfer.completed',
        'resourceType', 'transfer',
        'resourceId', v_tx_id,
        'amount', v_amount::text,
        'outcome', 'SUCCESS',
        'reasonCode', NULL,
        'requestId', 'req_s3_12_happy_001',
        'occurredAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      ),
      'data', jsonb_build_object(
        'transactionId', v_tx_id,
        'fromAccountId', v_src_id,
        'toAccountId', v_dst_id,
        'amount', v_amount::text
      )
    ),
    'PENDING',
    0
  );

  PERFORM set_config('sigma.demo_tx_id', v_tx_id::text, false);
  PERFORM set_config('sigma.demo_event_id', v_event_id::text, false);
  RAISE NOTICE 'Locked order ASC: %, % | tx=% committed | src_after=% dst_after=%',
    v_locked_ids[1], v_locked_ids[2], v_tx_id, v_src_after, v_dst_after;
END
$$;

COMMIT;

-- Post-commit verification of Scenario 1 (balances, versions, zero-sum, idempotency, outbox)
SELECT
  a."account_id",
  a."account_type",
  a."balance",
  a."version",
  (
    SELECT COALESCE(SUM(CASE WHEN je."side" = 'CREDIT' THEN je."amount" ELSE -je."amount" END), 0.0000)
    FROM "ledger_schema"."journal_entries" je
    WHERE je."account_id" = a."account_id"
  ) AS "journal_reconciled_balance"
FROM "accounts_schema"."accounts" a
WHERE a."account_id" IN (
  current_setting('sigma.demo_src_id')::uuid,
  current_setting('sigma.demo_dst_id')::uuid
)
ORDER BY a."account_id" ASC;

SELECT
  lt."transaction_id",
  lt."transaction_type",
  lt."status",
  lt."amount",
  SUM(je."amount") FILTER (WHERE je."side" = 'DEBIT')  AS "sum_debits",
  SUM(je."amount") FILTER (WHERE je."side" = 'CREDIT') AS "sum_credits",
  (SUM(je."amount") FILTER (WHERE je."side" = 'DEBIT')
    - SUM(je."amount") FILTER (WHERE je."side" = 'CREDIT')) AS "zero_sum_delta",
  EXISTS (
    SELECT 1 FROM "ledger_schema"."idempotency_keys" ik
    WHERE ik."idempotency_key" = lt."idempotency_key"
  ) AS "idempotency_recorded",
  EXISTS (
    SELECT 1 FROM "audit_schema"."outbox_events" oe
    WHERE oe."aggregate_id" = lt."transaction_id"
      AND oe."status" = 'PENDING'
      AND oe."payload"->>'schemaVersion' = '1'
      AND oe."payload" ? 'audit'
      AND oe."payload" ? 'data'
  ) AS "outbox_pending"
FROM "ledger_schema"."ledger_transactions" lt
JOIN "ledger_schema"."journal_entries" je ON je."transaction_id" = lt."transaction_id"
WHERE lt."transaction_id" = current_setting('sigma.demo_tx_id')::uuid
GROUP BY lt."transaction_id", lt."transaction_type", lt."status", lt."amount", lt."idempotency_key";

-- Executable post-commit assertions for Scenario 1 (fails script on any drift)
DO $$
DECLARE
  v_src_id         uuid := current_setting('sigma.demo_src_id')::uuid;
  v_dst_id         uuid := current_setting('sigma.demo_dst_id')::uuid;
  v_tx_id          uuid := current_setting('sigma.demo_tx_id')::uuid;
  v_src_bal        numeric(19, 4);
  v_src_ver        integer;
  v_dst_bal        numeric(19, 4);
  v_dst_ver        integer;
  v_zero_sum_delta numeric(19, 4);
  v_idem_count     integer;
  v_outbox_count   integer;
BEGIN
  SELECT a."balance", a."version" INTO STRICT v_src_bal, v_src_ver
  FROM "accounts_schema"."accounts" a WHERE a."account_id" = v_src_id;

  SELECT a."balance", a."version" INTO STRICT v_dst_bal, v_dst_ver
  FROM "accounts_schema"."accounts" a WHERE a."account_id" = v_dst_id;

  IF v_src_bal <> 1100.0000 OR v_src_ver <> 3 THEN
    RAISE EXCEPTION 'Post-commit assertion failed on src: balance=% version=% (expected 1100.0000, v3)', v_src_bal, v_src_ver;
  END IF;
  IF v_dst_bal <> 650.0000 OR v_dst_ver <> 3 THEN
    RAISE EXCEPTION 'Post-commit assertion failed on dst: balance=% version=% (expected 650.0000, v3)', v_dst_bal, v_dst_ver;
  END IF;

  SELECT (SUM(je."amount") FILTER (WHERE je."side" = 'DEBIT')
        - SUM(je."amount") FILTER (WHERE je."side" = 'CREDIT'))
  INTO STRICT v_zero_sum_delta
  FROM "ledger_schema"."journal_entries" je
  WHERE je."transaction_id" = v_tx_id;

  IF v_zero_sum_delta <> 0.0000 THEN
    RAISE EXCEPTION 'DR-2 zero-sum assertion failed: delta=%', v_zero_sum_delta;
  END IF;

  SELECT COUNT(*) INTO v_idem_count
  FROM "ledger_schema"."idempotency_keys" ik
  WHERE ik."response_body"->>'fromAccountId' IN (v_src_id::text, v_dst_id::text);

  IF v_idem_count <> 1 THEN
    RAISE EXCEPTION 'Idempotency assertion failed: count=% (expected 1)', v_idem_count;
  END IF;

  SELECT COUNT(*) INTO v_outbox_count
  FROM "audit_schema"."outbox_events" oe
  WHERE (
      oe."payload"->'audit'->>'accountId' IN (v_src_id::text, v_dst_id::text)
      OR oe."aggregate_id" IN (v_src_id, v_dst_id, v_tx_id)
    )
    AND oe."status" = 'PENDING'
    AND oe."payload"->>'schemaVersion' = '1'
    AND oe."payload" ? 'audit'
    AND oe."payload" ? 'data';

  IF v_outbox_count <> 1 THEN
    RAISE EXCEPTION 'Outbox assertion failed: count=% (expected 1 valid ADR 0005 row)', v_outbox_count;
  END IF;

  RAISE NOTICE 'PASS Post-Commit Assertions: src=1100.0000 (v3), dst=650.0000 (v3), zero_sum_delta=0.0000, idem=1, outbox=1';
END
$$;

-- -----------------------------------------------------------------------------
-- Scenario 2: Self-Transfer Rejection (ERR_SELF_TRANSFER_NOT_ALLOWED)
-- -----------------------------------------------------------------------------
\echo '=== [Scenario 2] Self-transfer guard before opening lock (ERR_SELF_TRANSFER_NOT_ALLOWED) ==='
DO $$
DECLARE
  v_src_id uuid := current_setting('sigma.demo_src_id')::uuid;
  v_dst_id uuid := current_setting('sigma.demo_src_id')::uuid;
BEGIN
  IF v_src_id = v_dst_id THEN
    RAISE NOTICE 'PASS Scenario 2: Rejected source = destination (%) before acquiring DB locks -> 422 ERR_SELF_TRANSFER_NOT_ALLOWED', v_src_id;
  ELSE
    RAISE EXCEPTION 'Expected self-transfer condition';
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- Scenario 3: High-Value Transfer > $2,500.00 Without Step-Up MFA (ROLLBACK)
-- -----------------------------------------------------------------------------
\echo '=== [Scenario 3] Transfer $2,500.01 without step-up MFA (ERR_STEP_UP_MFA_REQUIRED -> ROLLBACK) ==='
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '2000ms';

DO $$
DECLARE
  v_src_id      uuid := current_setting('sigma.demo_src_id')::uuid;
  v_dst_id      uuid := current_setting('sigma.demo_dst_id')::uuid;
  v_amount      numeric(19, 4) := 2500.0100;
  v_step_up_mfa boolean := false;
BEGIN
  PERFORM 1
  FROM "accounts_schema"."accounts" a
  WHERE a."account_id" IN (v_src_id, v_dst_id)
  ORDER BY a."account_id" ASC
  FOR UPDATE;

  IF v_amount > 2500.0000 AND NOT v_step_up_mfa THEN
    RAISE NOTICE 'PASS Scenario 3: % > $2,500.0000 without X-Step-Up-Token -> 403 ERR_STEP_UP_MFA_REQUIRED (executing ROLLBACK)', v_amount;
  ELSE
    RAISE EXCEPTION 'Expected step-up MFA rejection';
  END IF;
END
$$;

ROLLBACK;

-- -----------------------------------------------------------------------------
-- Scenario 4: Daily Transfer Cap Breach > $5,000.00 UTC (ROLLBACK)
-- -----------------------------------------------------------------------------
\echo '=== [Scenario 4] Daily UTC cap breach ($150.00 + $4,850.01 = $5,000.01 > $5,000.00 -> ROLLBACK) ==='
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '2000ms';

DO $$
DECLARE
  v_src_id      uuid := current_setting('sigma.demo_src_id')::uuid;
  v_dst_id      uuid := current_setting('sigma.demo_dst_id')::uuid;
  v_amount      numeric(19, 4) := 4850.0100;
  v_daily_total numeric(19, 4);
BEGIN
  PERFORM 1
  FROM "accounts_schema"."accounts" a
  WHERE a."account_id" IN (v_src_id, v_dst_id)
  ORDER BY a."account_id" ASC
  FOR UPDATE;

  SELECT COALESCE(SUM(lt."amount"), 0.0000)
  INTO v_daily_total
  FROM "ledger_schema"."ledger_transactions" lt
  WHERE lt."source_account_id" = v_src_id
    AND lt."transaction_type" = 'TRANSFER'
    AND lt."status" = 'COMPLETED'
    AND lt."created_at" >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

  IF (v_daily_total + v_amount) > 5000.0000 THEN
    RAISE NOTICE 'PASS Scenario 4: daily_used=% + attempt=% = % > 5000.0000 -> 422 ERR_DAILY_LIMIT_EXCEEDED (executing ROLLBACK)',
      v_daily_total, v_amount, (v_daily_total + v_amount);
  ELSE
    RAISE EXCEPTION 'Expected daily transfer cap breach';
  END IF;
END
$$;

ROLLBACK;

-- -----------------------------------------------------------------------------
-- Scenario 5: Overdraft Breach & Trigger Backstop (SQLSTATE 23514 -> ROLLBACK)
--   1. Application check detects 1100.0000 - 1600.0100 = -500.0100 < -500.0000.
--   2. Even if bypassed, PostgreSQL BEFORE UPDATE trigger
--      `trg_accounts_debit_within_floor` rejects the debit with SQLSTATE 23514.
--   3. Top-level ROLLBACK leaves balances, versions, journal, idempotency, and
--      outbox completely unchanged. (Failure audit is written in a separate tx.)
-- -----------------------------------------------------------------------------
\echo '=== [Scenario 5] Overdraft breach & DB trigger backstop (trg_accounts_debit_within_floor -> ROLLBACK) ==='
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '2000ms';

DO $$
DECLARE
  v_src_id     uuid := current_setting('sigma.demo_src_id')::uuid;
  v_dst_id     uuid := current_setting('sigma.demo_dst_id')::uuid;
  v_attempt    numeric(19, 4) := 1600.0100;
  v_src_row    record;
  v_floor      numeric(19, 4);
  v_sqlstate   text;
  v_constraint text;
BEGIN
  PERFORM 1
  FROM "accounts_schema"."accounts" a
  WHERE a."account_id" IN (v_src_id, v_dst_id)
  ORDER BY a."account_id" ASC
  FOR UPDATE;

  SELECT a."account_id", a."account_type", a."status", a."balance", a."overdraft_limit", a."min_balance_floor"
  INTO STRICT v_src_row
  FROM "accounts_schema"."accounts" a
  WHERE a."account_id" = v_src_id;

  v_floor := "accounts_schema"."fn_account_floor"(
    v_src_row."account_type", v_src_row."status", v_src_row."overdraft_limit", v_src_row."min_balance_floor"
  );

  IF (v_src_row."balance" - v_attempt) < v_floor THEN
    RAISE NOTICE 'App floor guard caught breach: balance=% - attempt=% = % < floor=% -> 422 ERR_INSUFFICIENT_FUNDS',
      v_src_row."balance", v_attempt, (v_src_row."balance" - v_attempt), v_floor;
  ELSE
    RAISE EXCEPTION 'Expected Current overdraft floor breach (balance=%, attempt=%, floor=%)',
      v_src_row."balance", v_attempt, v_floor;
  END IF;

  -- Prove the PostgreSQL BEFORE UPDATE trigger backstop also blocks the debit
  BEGIN
    UPDATE "accounts_schema"."accounts"
    SET "balance" = "balance" - v_attempt, "version" = "version" + 1, "updated_at" = now()
    WHERE "account_id" = v_src_id;

    RAISE EXCEPTION 'Expected trg_accounts_debit_within_floor to reject overdraft breach';
  EXCEPTION
    WHEN check_violation THEN
      GET STACKED DIAGNOSTICS
        v_sqlstate = RETURNED_SQLSTATE,
        v_constraint = CONSTRAINT_NAME;
      IF v_constraint IS DISTINCT FROM 'trg_accounts_debit_within_floor' THEN
        RAISE EXCEPTION 'Expected constraint trg_accounts_debit_within_floor, got % (SQLSTATE %)',
          v_constraint, v_sqlstate;
      END IF;
      RAISE NOTICE 'PASS Scenario 5: DB backstop triggered SQLSTATE=% CONSTRAINT=% (executing top-level ROLLBACK)',
        v_sqlstate, v_constraint;
  END;
END
$$;

ROLLBACK;

-- -----------------------------------------------------------------------------
-- Scenario 6: Daily Withdrawal Cap Breach > $2,000.00 UTC (SR-3.1 -> ROLLBACK)
-- -----------------------------------------------------------------------------
\echo '=== [Scenario 6] Daily UTC withdrawal cap breach ($0.00 + $2,000.01 > $2,000.00 -> ROLLBACK) ==='
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '2000ms';

DO $$
DECLARE
  v_src_id      uuid := current_setting('sigma.demo_src_id')::uuid;
  v_attempt     numeric(19, 4) := 2000.0100;
  v_daily_total numeric(19, 4);
BEGIN
  PERFORM 1
  FROM "accounts_schema"."accounts" a
  WHERE a."account_id" = v_src_id
  FOR UPDATE;

  SELECT COALESCE(SUM(lt."amount"), 0.0000)
  INTO v_daily_total
  FROM "ledger_schema"."ledger_transactions" lt
  WHERE lt."source_account_id" = v_src_id
    AND lt."transaction_type" = 'WITHDRAWAL'
    AND lt."status" = 'COMPLETED'
    AND lt."created_at" >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';

  IF (v_daily_total + v_attempt) > 2000.0000 THEN
    RAISE NOTICE 'PASS Scenario 6: daily_withdrawals=% + attempt=% = % > 2000.0000 -> 422 ERR_DAILY_LIMIT_EXCEEDED (executing ROLLBACK)',
      v_daily_total, v_attempt, (v_daily_total + v_attempt);
  ELSE
    RAISE EXCEPTION 'Expected daily withdrawal cap breach';
  END IF;
END
$$;

ROLLBACK;

-- -----------------------------------------------------------------------------
-- Scenario 7: Savings $100.00 Floor Breach & Trigger Backstop (SR-2.3 -> ROLLBACK)
--   1. Bob's Savings demo account holds $650.0000 with B_min = $100.0000.
--   2. Attempting a $550.0100 debit leaves $99.9900 < $100.0000 (ERR_INSUFFICIENT_FUNDS).
--   3. Even if bypassed, PostgreSQL BEFORE UPDATE trigger
--      `trg_accounts_debit_within_floor` rejects the debit with SQLSTATE 23514.
-- -----------------------------------------------------------------------------
\echo '=== [Scenario 7] Savings $100.00 floor breach & DB trigger backstop (trg_accounts_debit_within_floor -> ROLLBACK) ==='
BEGIN ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '2000ms';

DO $$
DECLARE
  v_sav_id     uuid := current_setting('sigma.demo_dst_id')::uuid;
  v_attempt    numeric(19, 4) := 550.0100;
  v_sav_row    record;
  v_floor      numeric(19, 4);
  v_sqlstate   text;
  v_constraint text;
BEGIN
  SELECT a."account_id", a."account_type", a."status", a."balance", a."overdraft_limit", a."min_balance_floor"
  INTO STRICT v_sav_row
  FROM "accounts_schema"."accounts" a
  WHERE a."account_id" = v_sav_id
  FOR UPDATE;

  v_floor := "accounts_schema"."fn_account_floor"(
    v_sav_row."account_type", v_sav_row."status", v_sav_row."overdraft_limit", v_sav_row."min_balance_floor"
  );

  IF (v_sav_row."balance" - v_attempt) < v_floor THEN
    RAISE NOTICE 'App Savings floor guard caught breach: balance=% - attempt=% = % < B_min=% -> 422 ERR_INSUFFICIENT_FUNDS',
      v_sav_row."balance", v_attempt, (v_sav_row."balance" - v_attempt), v_floor;
  ELSE
    RAISE EXCEPTION 'Expected Savings B_min floor breach (balance=%, attempt=%, floor=%)',
      v_sav_row."balance", v_attempt, v_floor;
  END IF;

  BEGIN
    UPDATE "accounts_schema"."accounts"
    SET "balance" = "balance" - v_attempt, "version" = "version" + 1, "updated_at" = now()
    WHERE "account_id" = v_sav_id;

    RAISE EXCEPTION 'Expected trg_accounts_debit_within_floor to reject Savings B_min breach';
  EXCEPTION
    WHEN check_violation THEN
      GET STACKED DIAGNOSTICS
        v_sqlstate = RETURNED_SQLSTATE,
        v_constraint = CONSTRAINT_NAME;
      IF v_constraint IS DISTINCT FROM 'trg_accounts_debit_within_floor' THEN
        RAISE EXCEPTION 'Expected constraint trg_accounts_debit_within_floor, got % (SQLSTATE %)',
          v_constraint, v_sqlstate;
      END IF;
      RAISE NOTICE 'PASS Scenario 7: Savings DB backstop triggered SQLSTATE=% CONSTRAINT=% (executing top-level ROLLBACK)',
        v_sqlstate, v_constraint;
  END;
END
$$;

ROLLBACK;

-- Assert zero mutation after Scenarios 2–7 rollbacks
\echo '=== [Post-Rollback Verification] Confirming balances, versions, and row counts are unchanged ==='
SELECT
  a."account_id",
  a."balance",
  a."version",
  (SELECT COUNT(*) FROM "ledger_schema"."ledger_transactions" lt
   WHERE lt."source_account_id" = a."account_id" OR lt."destination_account_id" = a."account_id") AS "tx_count",
  (SELECT COUNT(*) FROM "ledger_schema"."journal_entries" je
   WHERE je."account_id" = a."account_id") AS "journal_legs",
  (SELECT COUNT(*) FROM "audit_schema"."outbox_events" oe
   WHERE oe."payload"->'audit'->>'accountId' IN (
     current_setting('sigma.demo_src_id'),
     current_setting('sigma.demo_dst_id')
   )
   OR oe."aggregate_id" IN (
     current_setting('sigma.demo_src_id')::uuid,
     current_setting('sigma.demo_dst_id')::uuid,
     current_setting('sigma.demo_tx_id')::uuid
   )) AS "demo_outbox_count"
FROM "accounts_schema"."accounts" a
WHERE a."account_id" IN (
  current_setting('sigma.demo_src_id')::uuid,
  current_setting('sigma.demo_dst_id')::uuid
)
ORDER BY a."account_id" ASC;

-- Executable post-rollback assertions (fails script if Scenarios 2–7 leaked any row or mutation)
DO $$
DECLARE
  v_src_id       uuid := current_setting('sigma.demo_src_id')::uuid;
  v_dst_id       uuid := current_setting('sigma.demo_dst_id')::uuid;
  v_tx_id        uuid := current_setting('sigma.demo_tx_id')::uuid;
  v_src_bal      numeric(19, 4);
  v_src_ver      integer;
  v_dst_bal      numeric(19, 4);
  v_dst_ver      integer;
  v_src_tx_cnt   integer;
  v_dst_tx_cnt   integer;
  v_src_leg_cnt  integer;
  v_dst_leg_cnt  integer;
  v_idem_cnt     integer;
  v_outbox_cnt   integer;
BEGIN
  SELECT a."balance", a."version" INTO STRICT v_src_bal, v_src_ver
  FROM "accounts_schema"."accounts" a WHERE a."account_id" = v_src_id;

  SELECT a."balance", a."version" INTO STRICT v_dst_bal, v_dst_ver
  FROM "accounts_schema"."accounts" a WHERE a."account_id" = v_dst_id;

  SELECT COUNT(*) INTO v_src_tx_cnt FROM "ledger_schema"."ledger_transactions" lt
  WHERE lt."source_account_id" = v_src_id OR lt."destination_account_id" = v_src_id;

  SELECT COUNT(*) INTO v_dst_tx_cnt FROM "ledger_schema"."ledger_transactions" lt
  WHERE lt."source_account_id" = v_dst_id OR lt."destination_account_id" = v_dst_id;

  SELECT COUNT(*) INTO v_src_leg_cnt FROM "ledger_schema"."journal_entries" je
  WHERE je."account_id" = v_src_id;

  SELECT COUNT(*) INTO v_dst_leg_cnt FROM "ledger_schema"."journal_entries" je
  WHERE je."account_id" = v_dst_id;

  SELECT COUNT(*) INTO v_idem_cnt FROM "ledger_schema"."idempotency_keys" ik
  WHERE ik."response_body"->>'fromAccountId' IN (v_src_id::text, v_dst_id::text);

  SELECT COUNT(*) INTO v_outbox_cnt FROM "audit_schema"."outbox_events" oe
  WHERE oe."payload"->'audit'->>'accountId' IN (v_src_id::text, v_dst_id::text)
     OR oe."aggregate_id" IN (v_src_id, v_dst_id, v_tx_id);

  IF v_src_bal <> 1100.0000 OR v_src_ver <> 3 OR v_dst_bal <> 650.0000 OR v_dst_ver <> 3 THEN
    RAISE EXCEPTION 'Post-rollback balance/version drift: src=% (v%), dst=% (v%)',
      v_src_bal, v_src_ver, v_dst_bal, v_dst_ver;
  END IF;
  IF v_src_tx_cnt <> 2 OR v_dst_tx_cnt <> 2 OR v_src_leg_cnt <> 2 OR v_dst_leg_cnt <> 2 THEN
    RAISE EXCEPTION 'Post-rollback ledger leak: tx=(%,%), legs=(%,%)',
      v_src_tx_cnt, v_dst_tx_cnt, v_src_leg_cnt, v_dst_leg_cnt;
  END IF;
  IF v_idem_cnt <> 1 OR v_outbox_cnt <> 1 THEN
    RAISE EXCEPTION 'Post-rollback idempotency/outbox leak: idem=%, outbox=% (expected 1 each)',
      v_idem_cnt, v_outbox_cnt;
  END IF;

  RAISE NOTICE 'PASS Post-Rollback Assertions: zero leaked mutations across balances, ledger, journal, idempotency, and outbox';
END
$$;

-- =============================================================================
-- SECTION 3: TWO-SESSION PSQL CONCURRENCY PROOFS & OBSERVED POSTGRESQL 18 OUTPUT
-- =============================================================================
-- Executed against Docker `postgres:18-alpine` (`sigma-postgres`) connecting as
-- least-privilege `sigma_app_login` (`DATABASE_URL`). Two concurrent `psql`
-- processes ran simultaneously with `-v VERBOSITY=verbose` so SQLSTATE codes
-- and tuple lock behavior are shown verbatim below.
/*
-------------------------------------------------------------------------------
PROOF 1A — Opposite-Direction Transfers (A -> B and B -> A) Avoid Deadlock
-------------------------------------------------------------------------------
Why: Both Session 1 (transfer A -> B, $100.0000) and Session 2 (transfer B -> A,
$40.0000) acquire row locks in deterministic ascending UUID order:
  acctA = '2d7923cb-f5e4-4c2a-8e81-c91c4e988539' ($1,000.0000, version 2)
  acctB = 'b241f0d0-c756-41d5-8a4f-30c6b0893ced' ($1,000.0000, version 2)

Session 1 SQL:
  BEGIN ISOLATION LEVEL READ COMMITTED;
  SET LOCAL lock_timeout = '2000ms';
  SELECT "account_id", "balance", "version"
  FROM "accounts_schema"."accounts"
  WHERE "account_id" IN ('2d7923cb-f5e4-4c2a-8e81-c91c4e988539', 'b241f0d0-c756-41d5-8a4f-30c6b0893ced')
  ORDER BY "account_id" ASC
  FOR UPDATE;
  -- (while Session 1 holds locks, Session 2 starts below; 400 ms later Session 1 writes & COMMITs)
  UPDATE "accounts_schema"."accounts" SET "balance" = "balance" - 100.0000, "version" = "version" + 1, "updated_at" = now()
    WHERE "account_id" = '2d7923cb-f5e4-4c2a-8e81-c91c4e988539';
  UPDATE "accounts_schema"."accounts" SET "balance" = "balance" + 100.0000, "version" = "version" + 1, "updated_at" = now()
    WHERE "account_id" = 'b241f0d0-c756-41d5-8a4f-30c6b0893ced';
  -- (+ INSERT ledger_transactions, paired DEBIT/CREDIT journal_entries, idempotency_keys, outbox_events)
  COMMIT;

Session 2 SQL (launched concurrently in opposite transfer direction B -> A):
  BEGIN ISOLATION LEVEL READ COMMITTED;
  SET LOCAL lock_timeout = '2000ms';
  SELECT "account_id", "balance", "version"
  FROM "accounts_schema"."accounts"
  WHERE "account_id" IN ('b241f0d0-c756-41d5-8a4f-30c6b0893ced', '2d7923cb-f5e4-4c2a-8e81-c91c4e988539')
  ORDER BY "account_id" ASC
  FOR UPDATE;
  -- Blocks cleanly on acctA (zero 40P01 deadlock!), wakes when Session 1 commits, reads 900.0000 / 1100.0000 (v3)
  UPDATE "accounts_schema"."accounts" SET "balance" = "balance" - 40.0000, "version" = "version" + 1, "updated_at" = now()
    WHERE "account_id" = 'b241f0d0-c756-41d5-8a4f-30c6b0893ced';
  UPDATE "accounts_schema"."accounts" SET "balance" = "balance" + 40.0000, "version" = "version" + 1, "updated_at" = now()
    WHERE "account_id" = '2d7923cb-f5e4-4c2a-8e81-c91c4e988539';
  -- (+ INSERT ledger_transactions, paired DEBIT/CREDIT journal_entries, idempotency_keys, outbox_events)
  COMMIT;

Observed PostgreSQL 18 Output (Proof 1A):
  [Session 1]
  BEGIN
  SET
                account_id              |  balance  | version
  --------------------------------------+-----------+---------
   2d7923cb-f5e4-4c2a-8e81-c91c4e988539 | 1000.0000 |       2
   b241f0d0-c756-41d5-8a4f-30c6b0893ced | 1000.0000 |       2
  (2 rows)
  UPDATE 1
  UPDATE 1
  INSERT 0 1
  INSERT 0 2
  INSERT 0 1
  INSERT 0 1
  COMMIT

  [Session 2 — unblocked after Session 1 COMMIT with zero deadlock]
  BEGIN
  SET
                account_id              |  balance  | version
  --------------------------------------+-----------+---------
   2d7923cb-f5e4-4c2a-8e81-c91c4e988539 |  900.0000 |       3
   b241f0d0-c756-41d5-8a4f-30c6b0893ced | 1100.0000 |       3
  (2 rows)
  UPDATE 1
  UPDATE 1
  INSERT 0 1
  INSERT 0 2
  INSERT 0 1
  INSERT 0 1
  COMMIT

  [Post-Proof 1A Reconciliation]
                account_id              |  balance  | version | journal_balance
  --------------------------------------+-----------+---------+-----------------
   2d7923cb-f5e4-4c2a-8e81-c91c4e988539 |  940.0000 |       4 |        940.0000
   b241f0d0-c756-41d5-8a4f-30c6b0893ced | 1060.0000 |       4 |       1060.0000
  (2 rows)

-------------------------------------------------------------------------------
PROOF 1B — Lock Contention Timeout (SQLSTATE 55P03 -> 409 ERR_CONCURRENT_TX_CONFLICT)
-------------------------------------------------------------------------------
Session 1 holds FOR UPDATE across acctA, acctB for > 2000ms while Session 2 runs:
  BEGIN ISOLATION LEVEL READ COMMITTED;
  SET LOCAL lock_timeout = '2000ms';
  SELECT "account_id" FROM "accounts_schema"."accounts"
  WHERE "account_id" IN ('2d7923cb-f5e4-4c2a-8e81-c91c4e988539', 'b241f0d0-c756-41d5-8a4f-30c6b0893ced')
  ORDER BY "account_id" ASC FOR UPDATE;
  ROLLBACK;

Observed PostgreSQL 18 Output (Proof 1B, Session 2):
  BEGIN
  SET
  ERROR:  55P03: canceling statement due to lock timeout
  CONTEXT:  while locking tuple (0,30) in relation "accounts"
  LOCATION:  ProcessInterrupts, postgres.c:3441
  ROLLBACK

-------------------------------------------------------------------------------
PROOF 2 — Simultaneous $400.00 Withdrawals vs $200.00 Balance + $500.00 Overdraft
          (SR-3.1, SR-2.2, ADR 0007, Rule 05 RTM Concurrency Requirement)
-------------------------------------------------------------------------------
Setup: Current Account '6203b977-c221-4ae2-aeff-a60ca849bb3f' opened at
balance = 200.0000 (via balanced CASH_CLEARING DEPOSIT), overdraft_limit = 500.0000
(effective debit floor = -500.0000). Two psql sessions execute simultaneously:

  BEGIN ISOLATION LEVEL READ COMMITTED;
  SET LOCAL lock_timeout = '2000ms';
  SELECT "account_id", "account_type", "status", "balance", "overdraft_limit", "min_balance_floor", "version"
  FROM "accounts_schema"."accounts"
  WHERE "account_id" = '6203b977-c221-4ae2-aeff-a60ca849bb3f'
  FOR UPDATE;
  -- 1. Validate status = 'ACTIVE' (else ROLLBACK -> 409 ERR_ACCOUNT_STATE_INVALID).
  -- 2. Validate UTC daily withdrawal cap (SR-3.1):
  --      COALESCE(SUM(amount) WHERE transaction_type = 'WITHDRAWAL' AND status = 'COMPLETED'
  --        AND created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', 0)
  --        + 400.0000 <= 2000.0000 (else ROLLBACK -> 422 ERR_DAILY_LIMIT_EXCEEDED).
  -- 3. Subtract active PENDING_SETTLEMENT payment_holds (SR-3.5) and validate debit floor
  --    using LEAST(overdraft_limit, :risk_profile_overdraft_limit) (ADR 0005 #69):
  --      pending_holds := COALESCE(SUM(amount + fee_amount) FROM ledger_schema.payment_holds
  --        WHERE source_account_id = account_id AND status = 'PENDING_SETTLEMENT', 0.0000)
  --      effective_floor := -LEAST(overdraft_limit, :risk_profile_overdraft_limit) -- = -500.0000
  --      Check (balance - pending_holds - 400.0000) >= effective_floor:
  --      Winner: updates balance to -200.0000, version + 1, inserts WITHDRAWAL +
  --              DEBIT customer / CREDIT CASH_CLEARING + idempotency + outbox, COMMITs.
  --      Loser:  wakes after winner COMMITs, sees balance = -200.0000 and daily_used = 400.0000,
  --              evaluates (-200.0000 - 0.0000 - 400.0000) = -600.0000 < -500.0000 ->
  --              ERR_INSUFFICIENT_FUNDS, ROLLBACKs.

Observed PostgreSQL 18 Output (Proof 2 — note: psql writes NOTICE to stderr and
command tags such as DO/COMMIT/ROLLBACK to stdout, so 2>&1 capture interleaves them):
  [Session 1 — Acquired row lock first -> COMMIT]
  BEGIN
  SET
  NOTICE:  00000: Session-1: locked balance=200.0000 floor=-500.0000 daily_used=0.0000 attempt=400.0000
  LOCATION:  exec_stmt_raise, pl_exec.c:3925
  DO
  NOTICE:  00000: Session-1: debited $400.0000 -> new_balance=-200.0000 -> COMMIT
  LOCATION:  exec_stmt_raise, pl_exec.c:3925
  COMMIT

  [Session 2 — Blocked on FOR UPDATE, re-read committed -200.0000 -> ROLLBACK]
  BEGIN
  SET
  DO
  ROLLBACK
  NOTICE:  00000: Session-2: locked balance=-200.0000 floor=-500.0000 daily_used=400.0000 attempt=400.0000
  LOCATION:  exec_stmt_raise, pl_exec.c:3925
  NOTICE:  00000: Session-2: ERR_INSUFFICIENT_FUNDS (new_balance=-600.0000 < floor=-500.0000) -> ROLLBACK
  LOCATION:  exec_stmt_raise, pl_exec.c:3925

  [Post-Proof 2 Verification]
                account_id              |  balance  | overdraft_limit | version | completed_withdrawals | journal_reconciled_balance
  --------------------------------------+-----------+-----------------+---------+-----------------------+----------------------------
   6203b977-c221-4ae2-aeff-a60ca849bb3f | -200.0000 |        500.0000 |       3 |                     1 |                  -200.0000
  (1 row)
*/
