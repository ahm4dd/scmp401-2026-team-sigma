# 0012 — Double-Entry Ledger Enforcement and Internal GL Accounts

- **Status:** Accepted
- **Date:** 2026-12-11
- **Deciders:** System Architects, Database & Back-End Lead
- **Requirements:** DR-2, SR-2.3, SR-3.1, SR-3.2, SR-3.4, SR-3.5, UC-02 4a, Rule 03

## Context

DR-2 requires zero-sum double-entry conservation (`Σ debits = Σ credits = amount (+ fee)`) and balance derivability from the journal (`accounts.balance = Σ credits − Σ debits`). The initial migration (`0001`) could not enforce this across all transaction types (#70):

1. **No internal chart of accounts.** Every row in `accounts_schema.accounts` is a customer `CURRENT` or `SAVINGS` account with a required `user_id`. Deposits, withdrawals, payments, and Savings interest had no internal counterpart account, so `PAYMENT` could not satisfy its own `credits > 0` check and `DEPOSIT`/`WITHDRAWAL`/`INTEREST` were single-entry.
2. **Zero-leg and mismatched transactions committed.** The trigger fired only `AFTER INSERT ON journal_entries`, so a `COMPLETED` transaction with zero legs committed, and legs were not tied to `ledger_transactions.amount + fee_amount`, `source_account_id`, or `destination_account_id` (allowing same-account debit/credit pairs or arbitrary amounts).
3. **No referential integrity between `ledger_schema` and `accounts_schema`.** Both schemas belong to the `accounts` context (ADR 0003), yet `journal_entries.account_id`, `ledger_transactions.{source,destination}_account_id`, and `payment_holds.source_account_id` had no physical foreign keys.
4. **Seeded opening balances lacked journal history.** Alice (`$1,250.0000`) and Bob (`$500.0000`) had balances inserted directly without opening `DEPOSIT` postings, breaking reconciliation from day one.

## Options Considered

1. **Add an `INTERNAL` value to `accounts_schema.account_type_enum` with nullable `user_id`.** Keeps one accounts table, but mixes internal bank books with customer accounts (leaking into customer queries, reporting joins, overdraft/floor triggers, and creating hot-row lock contention on a stored GL balance). Rejected.
2. **Dedicated `ledger_schema.gl_accounts` reference table with commit-time deferred triggers.** Isolates internal accounts in `ledger_schema`, stores no mutable GL balance (avoiding hot-row lock contention; a GL balance is its journal sum), enforces DR-2 and reconciliation at `COMMIT` across every transaction type, and adds physical FKs within the shared `accounts` context. Accepted.

## Decision

Option 2.

### Internal chart of accounts (`ledger_schema.gl_accounts`)

- `ledger_schema.gl_accounts` holds migration-managed reference rows classified by `gl_account_class_enum` (`ASSET`, `LIABILITY`, `INCOME`, `EXPENSE`):
  - `CASH_CLEARING` (`ASSET`) — counterpart for `DEPOSIT` (`DEBIT`) and `WITHDRAWAL` (`CREDIT`).
  - `MERCHANT_SETTLEMENT` (`LIABILITY`) — principal counterpart (`CREDIT`) for settled `PAYMENT` transactions.
  - `FEE_INCOME` (`INCOME`) — fee counterpart (`CREDIT`) for settled `PAYMENT` transactions when `fee_amount > 0`.
  - `INTEREST_EXPENSE` (`EXPENSE`) — counterpart (`DEBIT`) for monthly Savings `INTEREST` postings.
- `gl_accounts` MUST NOT appear in customer-facing APIs and stores no `balance` column (GL balances are derived by summing `journal_entries`).
- Per ADR 0003, `sigma_migrator` owns `gl_accounts`; `sigma_app` receives `SELECT` only (`INSERT`, `UPDATE`, `DELETE`, `TRUNCATE` are not granted).

### Journal leg shape and physical FKs

- `ledger_schema.journal_entries` carries nullable `account_id` (physical FK → `accounts_schema.accounts`) and nullable `gl_account_id` (physical FK → `ledger_schema.gl_accounts`), with `CHECK (num_nonnulls(account_id, gl_account_id) = 1)` and `CHECK ((account_id IS NULL) = (balance_after IS NULL))`.
- `ledger_transactions.{source_account_id, destination_account_id}` and `payment_holds.source_account_id` have physical `ON DELETE RESTRICT` FKs to `accounts_schema.accounts`. Both schemas share the `accounts` owning context; `accounts_schema.accounts.user_id → auth_schema.users.user_id` (`fk_accounts_user_id`) is an explicit cross-schema referential-integrity exception documented in [ADR 0003](./0003-database-roles-and-schema-isolation.md) (`#90` / F16), while all other cross-context references (`risk_schema`, `audit_schema`, and `ledger_schema` → `auth_schema`) remain logical UUIDs.
- `ledger_transactions` enforces per-type account shape (`chk_ledger_transactions_shape_by_type`), restricts `PENDING_SETTLEMENT` to `PAYMENT` (`chk_ledger_transactions_pending_only_payment`), and links compensating reversal transactions via immutable `reversed_transaction_id` (`fk_ledger_tx_reversed_tx_id`, `chk_ledger_tx_reversed_not_self`, `chk_ledger_tx_reversed_requires_status`, and partial unique index `uq_ledger_tx_reversed_tx_id` preventing double reversal, `#103` / C2).

### Bank-liability sign convention and commit-time triggers

- Customer accounts are bank liabilities: `CREDIT` raises a customer balance and `DEBIT` lowers it (`accounts.balance = Σ credits − Σ debits`).
- Five triggers enforce ledger integrity, monotonic status transitions, and floor constraints:
  - `trg_accounts_debit_within_floor` (`BEFORE UPDATE OF balance`, immediate) + `trg_accounts_verify_hold_settlement` (`AFTER UPDATE OF balance`, `DEFERRABLE INITIALLY DEFERRED`): debit-only overdraft (`-L_max`) and Savings floor (`B_min`) backstop with explicit, single-use, commit-verified SR-3.5 payment-hold settlement exemption (ADR 0007, `#103`).
  - `trg_accounts_opening_floor` (`AFTER INSERT ON accounts`, `DEFERRABLE INITIALLY DEFERRED`): requires newly opened accounts to finish their opening transaction at or above their floor (UC-02 4a: Savings opening deposit `>= $100.00`). Accounts open at `0.0000` and are funded by a balanced opening `DEPOSIT` in the same transaction.
  - `trg_accounts_balance_matches_journal` (`AFTER INSERT OR UPDATE OF balance ON accounts`, `DEFERRABLE INITIALLY DEFERRED`): asserts `accounts.balance = Σ credits − Σ debits`.
  - `trg_ledger_tx_status_transition` and `trg_payment_holds_status_transition` (`BEFORE UPDATE OF status`, immediate): enforce monotonic status transitions (`PENDING_SETTLEMENT → COMPLETED | FAILED`, `COMPLETED → REVERSED` on original non-reversal rows only).
  - `trg_ledger_transactions_double_entry` (`AFTER INSERT OR UPDATE ON ledger_transactions`, `DEFERRABLE INITIALLY DEFERRED`) and `trg_journal_entries_double_entry` (`AFTER INSERT OR UPDATE OR DELETE ON journal_entries`, `DEFERRABLE INITIALLY DEFERRED`):
    - `PENDING_SETTLEMENT` and `FAILED` transactions MUST have zero journal legs.
    - Forward postings (`COMPLETED`, or original `REVERSED` rows with `reversed_transaction_id IS NULL`) MUST have at least two legs, `Σ debits = Σ credits = amount + fee_amount`, customer debits only on `source_account_id` totalling `amount + fee_amount`, customer credits only on `destination_account_id` totalling `amount`, no customer or GL account on both sides, and reconciled customer balances. An original row marked `REVERSED` MUST have a paired compensating reversal row (`reversed_transaction_id = original.transaction_id`) committed in the same transaction.
    - Compensating reversals (`status = 'REVERSED'` with `reversed_transaction_id IS NOT NULL`, `#103` Option A) MUST reference an original `REVERSED` non-reversal row with identical `(transaction_type, source_account_id, destination_account_id, merchant_id, amount, fee_amount, currency)` and post exact inverted legs (`source_account_id` receives `CREDIT` totalling `amount + fee_amount`, `destination_account_id` receives `DEBIT` totalling `amount`, `Σ debits = Σ credits = amount + fee_amount`, no account on both sides, and reconciled customer balances). `ledger_schema.v_financial_summary` filters `WHERE reversed_transaction_id IS NULL` so reversed business transactions are counted once under `REVERSED` without double-counting the compensating row.
- SQLSTATE `23514` (`check_violation`) constraint mapping in `app/database/drizzle-transaction.ts` (`#103`):
  - `trg_accounts_debit_within_floor` → `422 ERR_INSUFFICIENT_FUNDS`
  - `trg_accounts_opening_floor` → `422 ERR_MIN_BALANCE_FLOOR`
  - `trg_ledger_transactions_double_entry` → `500 ERR_TX_ROLLBACK`
  - `trg_accounts_balance_matches_journal` → `500 ERR_TX_ROLLBACK`

### Seeded opening balances

- `docs/database/seed.sql` inserts Alice (`CURRENT`) and Bob (`SAVINGS`) at `0.0000` and posts idempotent `COMPLETED` `DEPOSIT` transactions (`DEBIT CASH_CLEARING` / `CREDIT customer`) for `$1,250.0000` and `$500.0000` so every seeded balance reconciles with its journal sum from day one.

## Consequences

- Positive: DR-2 is mechanically enforced by PostgreSQL for every transaction type (`DEPOSIT`, `WITHDRAWAL`, `TRANSFER`, `PAYMENT`, `INTEREST`); zero-leg, mismatched-amount, same-account, and unreconciled writes cannot commit; GL accounts introduce zero lock contention.
- Negative: Account creation with an opening balance (including Savings accounts) MUST post its opening `DEPOSIT` in the same transaction as the `INSERT INTO accounts`; deferred trigger failures surface at `COMMIT` rather than at the offending statement.
- Follow-up: `#35` (S3-22) maps `trg_accounts_opening_floor` to `ERR_MIN_BALANCE_FLOOR` and uses `gl_accounts` for deposits, withdrawals, payments, and interest; `#36` (S3-23) and `#30` (S3-12) follow the same double-entry posting shapes.
