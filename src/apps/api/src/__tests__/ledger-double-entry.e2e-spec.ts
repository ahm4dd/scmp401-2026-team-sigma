import { randomUUID } from 'node:crypto'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connectTestDatabase } from './support/database.js'

import type { Client } from 'pg'

// ADR 0012: SQLSTATE 23514 plus the constraint name the accounts
// infrastructure (#35) maps to an ERR_* code. Ledger and reconciliation
// failures are application bugs and map to 500 ERR_TX_ROLLBACK.
const DOUBLE_ENTRY_VIOLATION = { code: '23514', constraint: 'trg_ledger_transactions_double_entry' }
const RECONCILIATION_VIOLATION = {
  code: '23514',
  constraint: 'trg_accounts_balance_matches_journal',
}
const OPENING_FLOOR_VIOLATION = { code: '23514', constraint: 'trg_accounts_opening_floor' }

type GlCode = 'CASH_CLEARING' | 'MERCHANT_SETTLEMENT' | 'FEE_INCOME' | 'INTEREST_EXPENSE'
type TransactionType = 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER' | 'PAYMENT' | 'INTEREST'
type TransactionStatus = 'PENDING_SETTLEMENT' | 'COMPLETED' | 'FAILED' | 'REVERSED'

interface Header {
  readonly type: TransactionType
  readonly status?: TransactionStatus
  readonly sourceAccountId?: string
  readonly destinationAccountId?: string
  readonly merchantId?: string
  readonly reversedTransactionId?: string
  readonly amount: string
  readonly fee?: string
}

type Leg =
  | { readonly side: 'DEBIT' | 'CREDIT'; readonly amount: string; readonly accountId: string }
  | { readonly side: 'DEBIT' | 'CREDIT'; readonly amount: string; readonly gl: GlCode }

async function insertHeader(client: Client, header: Header): Promise<string> {
  const transactionId = randomUUID()
  await client.query(
    `INSERT INTO ledger_schema.ledger_transactions
       (transaction_id, source_account_id, destination_account_id, merchant_id,
        reversed_transaction_id, transaction_type, status, amount, fee_amount)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      transactionId,
      header.sourceAccountId ?? null,
      header.destinationAccountId ?? null,
      header.merchantId ?? null,
      header.reversedTransactionId ?? null,
      header.type,
      header.status ?? 'COMPLETED',
      header.amount,
      header.fee ?? '0.0000',
    ],
  )
  return transactionId
}

/**
 * Inserts journal legs. A customer leg also moves the account balance (credit
 * raises it, debit lowers it) unless `moveBalances` is false, and records the
 * resulting balance in balance_after. Arithmetic stays in PostgreSQL numeric.
 */
async function insertLegs(
  client: Client,
  transactionId: string,
  legs: readonly Leg[],
  moveBalances = true,
): Promise<void> {
  for (const leg of legs) {
    if ('gl' in leg) {
      await client.query(
        `INSERT INTO ledger_schema.journal_entries (transaction_id, gl_account_id, side, amount)
         SELECT $1, gl_account_id, $3, $4 FROM ledger_schema.gl_accounts WHERE gl_code = $2`,
        [transactionId, leg.gl, leg.side, leg.amount],
      )
      continue
    }
    const balance = moveBalances
      ? await client.query<{ balance: string }>(
          `UPDATE accounts_schema.accounts
             SET balance = balance + CASE WHEN $2 = 'CREDIT' THEN $3::numeric ELSE -$3::numeric END,
                 version = version + 1
           WHERE account_id = $1
           RETURNING balance`,
          [leg.accountId, leg.side, leg.amount],
        )
      : await client.query<{ balance: string }>(
          'SELECT balance FROM accounts_schema.accounts WHERE account_id = $1',
          [leg.accountId],
        )
    await client.query(
      `INSERT INTO ledger_schema.journal_entries
         (transaction_id, account_id, side, amount, balance_after)
       VALUES ($1, $2, $3, $4, $5)`,
      [transactionId, leg.accountId, leg.side, leg.amount, balance.rows[0]?.balance ?? null],
    )
  }
}

async function post(client: Client, header: Header, legs: readonly Leg[]): Promise<string> {
  const transactionId = await insertHeader(client, header)
  await insertLegs(client, transactionId, legs)
  return transactionId
}

async function insertUser(client: Client): Promise<string> {
  const userId = randomUUID()
  await client.query(
    `INSERT INTO auth_schema.users
       (user_id, email, full_name, phone_number, password_hash, role)
     VALUES ($1, $2, 'E2E Ledger Owner', $3, '$2a$12$FqHFWMC0VLeAMF3aW8cehuDDn7RqtU1iiCpsGGsXXo9FEhijH/5B2', 'CUSTOMER')`,
    [
      userId,
      `e2e-${userId.slice(0, 12)}@sigma.local`,
      'v1:5da57dd52cf57263ff7a1287:22bbdbecd64d4342b94ea2ba87e54311:438e6b60d7e0e18e39ecfc',
    ],
  )
  return userId
}

async function openAccount(client: Client, type: 'CURRENT' | 'SAVINGS'): Promise<string> {
  const userId = await insertUser(client)
  const accountId = randomUUID()
  await client.query(
    `INSERT INTO accounts_schema.accounts
       (account_id, account_number, user_id, account_type, overdraft_limit, min_balance_floor, interest_rate)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      accountId,
      `E2E-${accountId.slice(0, 18)}`,
      userId,
      type,
      type === 'CURRENT' ? '500.0000' : '0.0000',
      type === 'SAVINGS' ? '100.0000' : '0.0000',
      type === 'SAVINGS' ? '0.0250' : '0.0000',
    ],
  )
  return accountId
}

async function deposit(client: Client, accountId: string, amount: string): Promise<string> {
  return post(client, { type: 'DEPOSIT', destinationAccountId: accountId, amount }, [
    { side: 'DEBIT', gl: 'CASH_CLEARING', amount },
    { side: 'CREDIT', accountId, amount },
  ])
}

async function openFundedAccount(
  client: Client,
  type: 'CURRENT' | 'SAVINGS',
  amount: string,
): Promise<string> {
  const accountId = await openAccount(client, type)
  await deposit(client, accountId, amount)
  return accountId
}

async function createMerchant(client: Client, fee: string): Promise<string> {
  const merchantId = randomUUID()
  await client.query(
    `INSERT INTO ledger_schema.merchants (merchant_id, merchant_code, name, category, fee_amount)
     VALUES ($1, $2, 'E2E Merchant', 'UTILITIES', $3)`,
    [merchantId, `E2E-${merchantId.slice(0, 18)}`, fee],
  )
  return merchantId
}

async function readBalance(client: Client, accountId: string): Promise<string | undefined> {
  const result = await client.query<{ balance: string }>(
    'SELECT balance FROM accounts_schema.accounts WHERE account_id = $1',
    [accountId],
  )
  return result.rows[0]?.balance
}

describe('ledger double-entry enforcement (DR-2, SR-3.1, SR-3.2, SR-3.4, SR-3.5)', () => {
  let client: Client

  beforeAll(async () => {
    client = await connectTestDatabase()
  })

  // Each case runs in a transaction that is rolled back (or rolled back by a
  // failing COMMIT). `SET CONSTRAINTS ALL IMMEDIATE` runs the deferred checks
  // now, proving a valid posting would commit without persisting test rows.
  beforeEach(async () => {
    await client.query('BEGIN')
  })

  afterEach(async () => {
    await client.query('ROLLBACK')
  })

  afterAll(async () => {
    await client.end()
  })

  const checkNow = (): Promise<unknown> => client.query('SET CONSTRAINTS ALL IMMEDIATE')

  describe('balanced postings for every transaction type', () => {
    it('posts a deposit as DEBIT cash clearing / CREDIT customer (SR-3.2)', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '250.0000')

      await expect(checkNow()).resolves.toBeDefined()
      expect(await readBalance(client, accountId)).toBe('250.0000')
    })

    it('posts a withdrawal as DEBIT customer / CREDIT cash clearing (SR-3.1)', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '250.0000')

      await post(client, { type: 'WITHDRAWAL', sourceAccountId: accountId, amount: '400.0000' }, [
        { side: 'DEBIT', accountId, amount: '400.0000' },
        { side: 'CREDIT', gl: 'CASH_CLEARING', amount: '400.0000' },
      ])

      await expect(checkNow()).resolves.toBeDefined()
      expect(await readBalance(client, accountId)).toBe('-150.0000')
    })

    it('posts a transfer as DEBIT source / CREDIT destination (SR-3.4)', async () => {
      const sourceId = await openFundedAccount(client, 'CURRENT', '3000.0000')
      const destinationId = await openFundedAccount(client, 'SAVINGS', '100.0000')

      await post(
        client,
        {
          type: 'TRANSFER',
          sourceAccountId: sourceId,
          destinationAccountId: destinationId,
          amount: '2500.0000',
        },
        [
          { side: 'DEBIT', accountId: sourceId, amount: '2500.0000' },
          { side: 'CREDIT', accountId: destinationId, amount: '2500.0000' },
        ],
      )

      await expect(checkNow()).resolves.toBeDefined()
      expect(await readBalance(client, sourceId)).toBe('500.0000')
      expect(await readBalance(client, destinationId)).toBe('2600.0000')
    })

    it('settles a payment against the internal merchant settlement and fee income accounts (SR-3.5)', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '500.0000')
      const merchantId = await createMerchant(client, '1.5000')
      const header = {
        type: 'PAYMENT',
        sourceAccountId: accountId,
        merchantId,
        amount: '100.0000',
        fee: '1.5000',
      } as const

      // Hold: a memo reservation with no journal legs.
      const transactionId = await insertHeader(client, { ...header, status: 'PENDING_SETTLEMENT' })
      await expect(checkNow()).resolves.toBeDefined()
      // SET CONSTRAINTS IMMEDIATE lasts for the transaction; defer again for the settlement.
      await client.query('SET CONSTRAINTS ALL DEFERRED')

      // Settlement: P + Fee leaves the customer, P is owed to the merchant, Fee is income.
      await client.query(
        `UPDATE ledger_schema.ledger_transactions SET status = 'COMPLETED', settled_at = now()
         WHERE transaction_id = $1`,
        [transactionId],
      )
      await insertLegs(client, transactionId, [
        { side: 'DEBIT', accountId, amount: '101.5000' },
        { side: 'CREDIT', gl: 'MERCHANT_SETTLEMENT', amount: '100.0000' },
        { side: 'CREDIT', gl: 'FEE_INCOME', amount: '1.5000' },
      ])

      await expect(checkNow()).resolves.toBeDefined()
      expect(await readBalance(client, accountId)).toBe('398.5000')
    })

    it('releases a declined payment hold with no journal legs (SR-3.5)', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '500.0000')
      const merchantId = await createMerchant(client, '0.0000')
      const transactionId = await insertHeader(client, {
        type: 'PAYMENT',
        status: 'PENDING_SETTLEMENT',
        sourceAccountId: accountId,
        merchantId,
        amount: '100.0000',
      })

      await client.query(
        `UPDATE ledger_schema.ledger_transactions SET status = 'FAILED' WHERE transaction_id = $1`,
        [transactionId],
      )

      await expect(checkNow()).resolves.toBeDefined()
      expect(await readBalance(client, accountId)).toBe('500.0000')
    })

    it('posts monthly interest as DEBIT interest expense / CREDIT savings (SR-2.3)', async () => {
      const accountId = await openFundedAccount(client, 'SAVINGS', '1000.0000')

      await post(client, { type: 'INTEREST', destinationAccountId: accountId, amount: '2.0833' }, [
        { side: 'DEBIT', gl: 'INTEREST_EXPENSE', amount: '2.0833' },
        { side: 'CREDIT', accountId, amount: '2.0833' },
      ])

      await expect(checkNow()).resolves.toBeDefined()
      expect(await readBalance(client, accountId)).toBe('1002.0833')
    })
  })

  describe('compensating reversals (DR-2, ADR 0012 Option A, #103 C2)', () => {
    it('reverses a completed transfer with paired inverted legs and restores both balances', async () => {
      const sourceId = await openFundedAccount(client, 'CURRENT', '1000.0000')
      const destinationId = await openFundedAccount(client, 'CURRENT', '200.0000')
      const originalId = await post(
        client,
        {
          type: 'TRANSFER',
          sourceAccountId: sourceId,
          destinationAccountId: destinationId,
          amount: '250.0000',
        },
        [
          { side: 'DEBIT', accountId: sourceId, amount: '250.0000' },
          { side: 'CREDIT', accountId: destinationId, amount: '250.0000' },
        ],
      )
      await expect(checkNow()).resolves.toBeDefined()
      await client.query('SET CONSTRAINTS ALL DEFERRED')

      await client.query(
        `UPDATE ledger_schema.ledger_transactions SET status = 'REVERSED' WHERE transaction_id = $1`,
        [originalId],
      )
      await post(
        client,
        {
          type: 'TRANSFER',
          status: 'REVERSED',
          sourceAccountId: sourceId,
          destinationAccountId: destinationId,
          reversedTransactionId: originalId,
          amount: '250.0000',
        },
        [
          { side: 'CREDIT', accountId: sourceId, amount: '250.0000' },
          { side: 'DEBIT', accountId: destinationId, amount: '250.0000' },
        ],
      )

      await expect(checkNow()).resolves.toBeDefined()
      expect(await readBalance(client, sourceId)).toBe('1000.0000')
      expect(await readBalance(client, destinationId)).toBe('200.0000')
    })

    it('reverses a completed payment with fee by crediting customer and debiting settlement + fee GLs', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '500.0000')
      const merchantId = await createMerchant(client, '1.5000')
      const originalId = await post(
        client,
        {
          type: 'PAYMENT',
          sourceAccountId: accountId,
          merchantId,
          amount: '100.0000',
          fee: '1.5000',
        },
        [
          { side: 'DEBIT', accountId, amount: '101.5000' },
          { side: 'CREDIT', gl: 'MERCHANT_SETTLEMENT', amount: '100.0000' },
          { side: 'CREDIT', gl: 'FEE_INCOME', amount: '1.5000' },
        ],
      )
      await expect(checkNow()).resolves.toBeDefined()
      await client.query('SET CONSTRAINTS ALL DEFERRED')

      await client.query(
        `UPDATE ledger_schema.ledger_transactions SET status = 'REVERSED' WHERE transaction_id = $1`,
        [originalId],
      )
      await post(
        client,
        {
          type: 'PAYMENT',
          status: 'REVERSED',
          sourceAccountId: accountId,
          merchantId,
          reversedTransactionId: originalId,
          amount: '100.0000',
          fee: '1.5000',
        },
        [
          { side: 'CREDIT', accountId, amount: '101.5000' },
          { side: 'DEBIT', gl: 'MERCHANT_SETTLEMENT', amount: '100.0000' },
          { side: 'DEBIT', gl: 'FEE_INCOME', amount: '1.5000' },
        ],
      )

      await expect(checkNow()).resolves.toBeDefined()
      expect(await readBalance(client, accountId)).toBe('500.0000')
    })

    it('rejects marking an original transaction REVERSED without a paired compensating reversal', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '500.0000')
      const originalId = await deposit(client, accountId, '100.0000')
      await expect(checkNow()).resolves.toBeDefined()
      await client.query('SET CONSTRAINTS ALL DEFERRED')

      await client.query(
        `UPDATE ledger_schema.ledger_transactions SET status = 'REVERSED' WHERE transaction_id = $1`,
        [originalId],
      )

      await expect(checkNow()).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })

    it('rejects a compensating reversal posted with forward (non-inverted) legs', async () => {
      const sourceId = await openFundedAccount(client, 'CURRENT', '500.0000')
      const destinationId = await openFundedAccount(client, 'CURRENT', '500.0000')
      const originalId = await post(
        client,
        {
          type: 'TRANSFER',
          sourceAccountId: sourceId,
          destinationAccountId: destinationId,
          amount: '50.0000',
        },
        [
          { side: 'DEBIT', accountId: sourceId, amount: '50.0000' },
          { side: 'CREDIT', accountId: destinationId, amount: '50.0000' },
        ],
      )
      await expect(checkNow()).resolves.toBeDefined()
      await client.query('SET CONSTRAINTS ALL DEFERRED')

      await client.query(
        `UPDATE ledger_schema.ledger_transactions SET status = 'REVERSED' WHERE transaction_id = $1`,
        [originalId],
      )
      await post(
        client,
        {
          type: 'TRANSFER',
          status: 'REVERSED',
          sourceAccountId: sourceId,
          destinationAccountId: destinationId,
          reversedTransactionId: originalId,
          amount: '50.0000',
        },
        [
          { side: 'DEBIT', accountId: sourceId, amount: '50.0000' },
          { side: 'CREDIT', accountId: destinationId, amount: '50.0000' },
        ],
      )

      await expect(checkNow()).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })

    it('rejects a compensating reversal whose amount mismatches the original transaction', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '500.0000')
      const originalId = await deposit(client, accountId, '100.0000')
      await expect(checkNow()).resolves.toBeDefined()
      await client.query('SET CONSTRAINTS ALL DEFERRED')

      await client.query(
        `UPDATE ledger_schema.ledger_transactions SET status = 'REVERSED' WHERE transaction_id = $1`,
        [originalId],
      )
      await post(
        client,
        {
          type: 'DEPOSIT',
          status: 'REVERSED',
          destinationAccountId: accountId,
          reversedTransactionId: originalId,
          amount: '99.0000',
        },
        [
          { side: 'DEBIT', accountId, amount: '99.0000' },
          { side: 'CREDIT', gl: 'CASH_CLEARING', amount: '99.0000' },
        ],
      )

      await expect(checkNow()).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })

    it('rejects reversing the same transaction twice via uq_ledger_tx_reversed_tx_id', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '500.0000')
      const originalId = await deposit(client, accountId, '100.0000')
      await expect(checkNow()).resolves.toBeDefined()
      await client.query('SET CONSTRAINTS ALL DEFERRED')

      await client.query(
        `UPDATE ledger_schema.ledger_transactions SET status = 'REVERSED' WHERE transaction_id = $1`,
        [originalId],
      )
      await post(
        client,
        {
          type: 'DEPOSIT',
          status: 'REVERSED',
          destinationAccountId: accountId,
          reversedTransactionId: originalId,
          amount: '100.0000',
        },
        [
          { side: 'DEBIT', accountId, amount: '100.0000' },
          { side: 'CREDIT', gl: 'CASH_CLEARING', amount: '100.0000' },
        ],
      )
      await expect(checkNow()).resolves.toBeDefined()

      await expect(
        insertHeader(client, {
          type: 'DEPOSIT',
          status: 'REVERSED',
          destinationAccountId: accountId,
          reversedTransactionId: originalId,
          amount: '100.0000',
        }),
      ).rejects.toMatchObject({ code: '23505', constraint: 'uq_ledger_tx_reversed_tx_id' })
    })

    it('rejects non-monotonic ledger_transactions status transitions (FAILED -> COMPLETED)', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '500.0000')
      const merchantId = await createMerchant(client, '0.0000')
      const txId = await insertHeader(client, {
        type: 'PAYMENT',
        status: 'PENDING_SETTLEMENT',
        sourceAccountId: accountId,
        merchantId,
        amount: '50.0000',
      })
      await client.query(
        `UPDATE ledger_schema.ledger_transactions SET status = 'FAILED' WHERE transaction_id = $1`,
        [txId],
      )

      await expect(
        client.query(
          `UPDATE ledger_schema.ledger_transactions SET status = 'COMPLETED' WHERE transaction_id = $1`,
          [txId],
        ),
      ).rejects.toMatchObject({ code: '23514', constraint: 'trg_ledger_tx_status_transition' })
    })
  })

  describe('rejected at commit (#70 reproductions)', () => {
    it('rejects a completed transfer with zero journal legs', async () => {
      const sourceId = await openFundedAccount(client, 'CURRENT', '100.0000')
      const destinationId = await openFundedAccount(client, 'CURRENT', '100.0000')
      await insertHeader(client, {
        type: 'TRANSFER',
        sourceAccountId: sourceId,
        destinationAccountId: destinationId,
        amount: '5.0000',
      })

      await expect(client.query('COMMIT')).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })

    it('rejects legs that do not match the transaction amount', async () => {
      const sourceId = await openFundedAccount(client, 'CURRENT', '100.0000')
      const destinationId = await openFundedAccount(client, 'CURRENT', '100.0000')

      await post(
        client,
        {
          type: 'TRANSFER',
          sourceAccountId: sourceId,
          destinationAccountId: destinationId,
          amount: '5.0000',
        },
        [
          { side: 'DEBIT', accountId: sourceId, amount: '100.0000' },
          { side: 'CREDIT', accountId: destinationId, amount: '100.0000' },
        ],
      )

      await expect(client.query('COMMIT')).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })

    it('rejects a debit and a credit on the same account', async () => {
      const sourceId = await openFundedAccount(client, 'CURRENT', '100.0000')
      const destinationId = await openFundedAccount(client, 'CURRENT', '100.0000')

      await post(
        client,
        {
          type: 'TRANSFER',
          sourceAccountId: sourceId,
          destinationAccountId: destinationId,
          amount: '5.0000',
        },
        [
          { side: 'DEBIT', accountId: sourceId, amount: '5.0000' },
          { side: 'CREDIT', accountId: sourceId, amount: '5.0000' },
        ],
      )

      await expect(client.query('COMMIT')).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })

    it('rejects a debit and a credit on the same internal account', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '100.0000')

      // Totals balance (15 = 15 = amount + fee); only the two-sided leg is wrong.
      await post(
        client,
        { type: 'DEPOSIT', destinationAccountId: accountId, amount: '10.0000', fee: '5.0000' },
        [
          { side: 'DEBIT', gl: 'CASH_CLEARING', amount: '15.0000' },
          { side: 'CREDIT', gl: 'CASH_CLEARING', amount: '5.0000' },
          { side: 'CREDIT', accountId, amount: '10.0000' },
        ],
      )

      await expect(checkNow()).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })

    it('rejects unbalanced legs (debits $100.00, credits $99.99)', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '100.0000')

      await post(client, { type: 'DEPOSIT', destinationAccountId: accountId, amount: '100.0000' }, [
        { side: 'DEBIT', gl: 'CASH_CLEARING', amount: '100.0000' },
        { side: 'CREDIT', accountId, amount: '99.9900' },
      ])

      await expect(checkNow()).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })

    it('rejects a single-leg transaction', async () => {
      const accountId = await openAccount(client, 'CURRENT')

      await post(client, { type: 'DEPOSIT', destinationAccountId: accountId, amount: '10.0000' }, [
        { side: 'CREDIT', accountId, amount: '10.0000' },
      ])

      await expect(checkNow()).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })

    it('rejects a customer leg on an account that is not party to the transaction', async () => {
      const accountId = await openAccount(client, 'CURRENT')
      const otherId = await openAccount(client, 'CURRENT')

      await post(client, { type: 'DEPOSIT', destinationAccountId: accountId, amount: '10.0000' }, [
        { side: 'DEBIT', gl: 'CASH_CLEARING', amount: '10.0000' },
        { side: 'CREDIT', accountId: otherId, amount: '10.0000' },
      ])

      await expect(checkNow()).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })

    it('rejects journal legs on a pending payment hold', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '500.0000')
      const merchantId = await createMerchant(client, '0.0000')

      await post(
        client,
        {
          type: 'PAYMENT',
          status: 'PENDING_SETTLEMENT',
          sourceAccountId: accountId,
          merchantId,
          amount: '100.0000',
        },
        [
          { side: 'DEBIT', accountId, amount: '100.0000' },
          { side: 'CREDIT', gl: 'MERCHANT_SETTLEMENT', amount: '100.0000' },
        ],
      )

      await expect(checkNow()).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })

    it('rejects a payment whose legs omit the fee', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '500.0000')
      const merchantId = await createMerchant(client, '1.5000')

      await post(
        client,
        {
          type: 'PAYMENT',
          sourceAccountId: accountId,
          merchantId,
          amount: '100.0000',
          fee: '1.5000',
        },
        [
          { side: 'DEBIT', accountId, amount: '100.0000' },
          { side: 'CREDIT', gl: 'MERCHANT_SETTLEMENT', amount: '100.0000' },
        ],
      )

      await expect(checkNow()).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })

    it('rejects a reversed transaction with zero journal legs', async () => {
      const sourceId = await openFundedAccount(client, 'CURRENT', '100.0000')
      const destinationId = await openFundedAccount(client, 'CURRENT', '100.0000')
      await insertHeader(client, {
        type: 'TRANSFER',
        status: 'REVERSED',
        sourceAccountId: sourceId,
        destinationAccountId: destinationId,
        amount: '25.0000',
      })

      await expect(client.query('COMMIT')).rejects.toMatchObject(DOUBLE_ENTRY_VIOLATION)
    })
  })

  describe('balance reconciliation (balance = Σ credits − Σ debits)', () => {
    it('rejects a balance change with no journal legs', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '100.0000')

      await client.query(
        `UPDATE accounts_schema.accounts SET balance = balance + 50 WHERE account_id = $1`,
        [accountId],
      )

      await expect(client.query('COMMIT')).rejects.toMatchObject(RECONCILIATION_VIOLATION)
    })

    it('rejects journal legs that do not move the account balance', async () => {
      const accountId = await openFundedAccount(client, 'CURRENT', '100.0000')
      const transactionId = await insertHeader(client, {
        type: 'DEPOSIT',
        destinationAccountId: accountId,
        amount: '10.0000',
      })

      await insertLegs(
        client,
        transactionId,
        [
          { side: 'DEBIT', gl: 'CASH_CLEARING', amount: '10.0000' },
          { side: 'CREDIT', accountId, amount: '10.0000' },
        ],
        false,
      )

      await expect(checkNow()).rejects.toMatchObject(RECONCILIATION_VIOLATION)
    })

    it('rejects opening an account with a balance that has no journal history', async () => {
      const userId = await insertUser(client)
      const accountId = randomUUID()
      await client.query(
        `INSERT INTO accounts_schema.accounts
           (account_id, account_number, user_id, account_type, balance, overdraft_limit)
         VALUES ($1, $2, $3, 'CURRENT', '1250.0000', '500.0000')`,
        [accountId, `E2E-${accountId.slice(0, 18)}`, userId],
      )

      await expect(checkNow()).rejects.toMatchObject(RECONCILIATION_VIOLATION)
    })
  })

  describe('savings opening deposit floor (UC-02 4a, SR-2.3)', () => {
    it('commits a Savings account opened with exactly $100.00', async () => {
      await openFundedAccount(client, 'SAVINGS', '100.0000')

      await expect(checkNow()).resolves.toBeDefined()
    })

    it('rejects a Savings account opened with $99.99', async () => {
      await openFundedAccount(client, 'SAVINGS', '99.9900')

      await expect(client.query('COMMIT')).rejects.toMatchObject(OPENING_FLOOR_VIOLATION)
    })
  })

  describe('structural constraints', () => {
    it('rejects a journal leg on an account that does not exist', async () => {
      const transactionId = await insertHeader(client, {
        type: 'DEPOSIT',
        destinationAccountId: await openAccount(client, 'CURRENT'),
        amount: '10.0000',
      })

      await expect(
        client.query(
          `INSERT INTO ledger_schema.journal_entries
             (transaction_id, account_id, side, amount, balance_after)
           VALUES ($1, $2, 'CREDIT', '10.0000', '10.0000')`,
          [transactionId, randomUUID()],
        ),
      ).rejects.toMatchObject({ code: '23503' })
    })

    it('rejects a journal leg that names both a customer and an internal account', async () => {
      const accountId = await openAccount(client, 'CURRENT')
      const transactionId = await insertHeader(client, {
        type: 'DEPOSIT',
        destinationAccountId: accountId,
        amount: '10.0000',
      })

      await expect(
        client.query(
          `INSERT INTO ledger_schema.journal_entries
             (transaction_id, account_id, gl_account_id, side, amount, balance_after)
           SELECT $1, $2, gl_account_id, 'CREDIT', '10.0000', '10.0000'
           FROM ledger_schema.gl_accounts WHERE gl_code = 'CASH_CLEARING'`,
          [transactionId, accountId],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'chk_journal_entries_exactly_one_account',
      })
    })

    it('rejects a transaction header whose accounts do not fit its type', async () => {
      const accountId = await openAccount(client, 'CURRENT')

      await expect(
        insertHeader(client, { type: 'TRANSFER', sourceAccountId: accountId, amount: '10.0000' }),
      ).rejects.toMatchObject({
        code: '23514',
        constraint: 'chk_ledger_transactions_shape_by_type',
      })
    })

    it('keeps internal ledger accounts out of the customer accounts table', async () => {
      const result = await client.query<{ gl_code: string; gl_class: string }>(
        'SELECT gl_code, gl_class FROM ledger_schema.gl_accounts ORDER BY gl_code',
      )

      expect(result.rows).toEqual([
        { gl_code: 'CASH_CLEARING', gl_class: 'ASSET' },
        { gl_code: 'FEE_INCOME', gl_class: 'INCOME' },
        { gl_code: 'INTEREST_EXPENSE', gl_class: 'EXPENSE' },
        { gl_code: 'MERCHANT_SETTLEMENT', gl_class: 'LIABILITY' },
      ])
    })

    it('grants sigma_app SELECT only on gl_accounts and revokes PUBLIC access (ADR 0003)', async () => {
      const result = await client.query<{
        app_select: boolean
        app_insert: boolean
        app_update: boolean
        app_delete: boolean
        app_truncate: boolean
        public_select: boolean
        owner: string
      }>(
        `SELECT
           has_table_privilege('sigma_app', 'ledger_schema.gl_accounts', 'SELECT') AS app_select,
           has_table_privilege('sigma_app', 'ledger_schema.gl_accounts', 'INSERT') AS app_insert,
           has_table_privilege('sigma_app', 'ledger_schema.gl_accounts', 'UPDATE') AS app_update,
           has_table_privilege('sigma_app', 'ledger_schema.gl_accounts', 'DELETE') AS app_delete,
           has_table_privilege('sigma_app', 'ledger_schema.gl_accounts', 'TRUNCATE') AS app_truncate,
           has_table_privilege('public', 'ledger_schema.gl_accounts', 'SELECT') AS public_select,
           tableowner AS owner
         FROM pg_tables
         WHERE schemaname = 'ledger_schema' AND tablename = 'gl_accounts'`,
      )

      expect(result.rows).toEqual([
        {
          app_select: true,
          app_insert: false,
          app_update: false,
          app_delete: false,
          app_truncate: false,
          public_select: false,
          owner: 'sigma_migrator',
        },
      ])
    })
  })
})
