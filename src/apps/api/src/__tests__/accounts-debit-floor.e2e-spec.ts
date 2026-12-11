import { randomUUID } from 'node:crypto'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connectTestDatabase } from './support/database.js'

import type { Client } from 'pg'

// SQLSTATE and constraint name raised by the accounts debit backstop. The
// accounts infrastructure (S3-22, #35) maps exactly this pair to
// 422 ERR_INSUFFICIENT_FUNDS (ADR 0007, Rule 03).
const FLOOR_VIOLATION = { code: '23514', constraint: 'trg_accounts_debit_within_floor' }

interface AccountSeed {
  readonly type: 'CURRENT' | 'SAVINGS'
  readonly balance: string
  readonly overdraftLimit?: string
  readonly minBalanceFloor?: string
}

// Opens an account directly at a balance, without journal history. That breaks
// the balance-to-journal reconciliation checked at COMMIT (ADR 0012), which is
// fine here: these cases test the immediate debit trigger and always roll back.
// The opening floor and reconciliation are covered by ledger-double-entry.
async function openAccount(client: Client, seed: AccountSeed): Promise<string> {
  const userId = randomUUID()
  const accountId = randomUUID()
  await client.query(
    `INSERT INTO auth_schema.users
       (user_id, email, full_name, phone_number, password_hash, role)
     VALUES ($1, $2, 'E2E Account Owner', $3, '$2a$12$FqHFWMC0VLeAMF3aW8cehuDDn7RqtU1iiCpsGGsXXo9FEhijH/5B2', 'CUSTOMER')`,
    [
      userId,
      `e2e-${userId.slice(0, 12)}@sigma.local`,
      'v1:5da57dd52cf57263ff7a1287:22bbdbecd64d4342b94ea2ba87e54311:438e6b60d7e0e18e39ecfc',
    ],
  )
  await client.query(
    `INSERT INTO accounts_schema.accounts
       (account_id, account_number, user_id, account_type, balance, overdraft_limit, min_balance_floor)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      accountId,
      `E2E-${accountId.slice(0, 18)}`,
      userId,
      seed.type,
      seed.balance,
      seed.overdraftLimit ?? '0.0000',
      seed.minBalanceFloor ?? (seed.type === 'SAVINGS' ? '100.0000' : '0.0000'),
    ],
  )
  return accountId
}

async function placeHold(
  client: Client,
  accountId: string,
  amount: string,
  fee: string,
): Promise<{ readonly paymentId: string; readonly transactionId: string }> {
  const merchantId = randomUUID()
  const transactionId = randomUUID()
  const paymentId = randomUUID()
  await client.query(
    `INSERT INTO ledger_schema.merchants (merchant_id, merchant_code, name, category, fee_amount)
     VALUES ($1, $2, 'E2E Merchant', 'UTILITIES', $3)`,
    [merchantId, `E2E-${merchantId.slice(0, 18)}`, fee],
  )
  await client.query(
    `INSERT INTO ledger_schema.ledger_transactions
       (transaction_id, source_account_id, merchant_id, transaction_type, status, amount, fee_amount)
     VALUES ($1, $2, $3, 'PAYMENT', 'PENDING_SETTLEMENT', $4, $5)`,
    [transactionId, accountId, merchantId, amount, fee],
  )
  await client.query(
    `INSERT INTO ledger_schema.payment_holds
       (payment_id, transaction_id, source_account_id, merchant_id, invoice_reference, amount, fee_amount, status)
     VALUES ($1, $2, $3, $4, 'INV-E2E', $5, $6, 'PENDING_SETTLEMENT')`,
    [paymentId, transactionId, accountId, merchantId, amount, fee],
  )
  return { paymentId, transactionId }
}

describe('accounts debit-only overdraft and savings floor backstop (SR-2.2, SR-2.3, SR-2.4, SR-3.1)', () => {
  let client: Client

  beforeAll(async () => {
    client = await connectTestDatabase()
  })

  // Every case runs in one transaction that is rolled back, so no rows persist.
  beforeEach(async () => {
    await client.query('BEGIN')
  })

  afterEach(async () => {
    await client.query('ROLLBACK')
  })

  afterAll(async () => {
    await client.end()
  })

  function setBalance(accountId: string, balance: string): Promise<unknown> {
    return client.query('UPDATE accounts_schema.accounts SET balance = $2 WHERE account_id = $1', [
      accountId,
      balance,
    ])
  }

  function setOverdraftLimit(accountId: string, limit: string): Promise<unknown> {
    return client.query(
      'UPDATE accounts_schema.accounts SET overdraft_limit = $2 WHERE account_id = $1',
      [accountId, limit],
    )
  }

  async function readAccount(
    accountId: string,
  ): Promise<{ balance: string; overdraft_limit: string }> {
    const result = await client.query<{ balance: string; overdraft_limit: string }>(
      'SELECT balance, overdraft_limit FROM accounts_schema.accounts WHERE account_id = $1',
      [accountId],
    )
    const [row] = result.rows
    if (!row) {
      throw new Error(`account ${accountId} not found`)
    }
    return row
  }

  describe('lowering L_max on an overdrawn Current account (#67)', () => {
    it('suspends overdraft (L_max -> 0) on an account overdrawn to -300.0000 (SR-2.4)', async () => {
      const accountId = await openAccount(client, {
        type: 'CURRENT',
        balance: '1250.0000',
        overdraftLimit: '500.0000',
      })
      await setBalance(accountId, '-300.0000')

      await setOverdraftLimit(accountId, '0.0000')

      expect(await readAccount(accountId)).toEqual({
        balance: '-300.0000',
        overdraft_limit: '0.0000',
      })
    })

    it('downgrades LOW -> MEDIUM (L_max 500 -> 200) on an account overdrawn to -300.0000', async () => {
      const accountId = await openAccount(client, {
        type: 'CURRENT',
        balance: '1250.0000',
        overdraftLimit: '500.0000',
      })
      await setBalance(accountId, '-300.0000')

      await setOverdraftLimit(accountId, '200.0000')

      expect(await readAccount(accountId)).toEqual({
        balance: '-300.0000',
        overdraft_limit: '200.0000',
      })
    })

    it('rejects a further debit after suspension but still accepts credits', async () => {
      const accountId = await openAccount(client, {
        type: 'CURRENT',
        balance: '1250.0000',
        overdraftLimit: '500.0000',
      })
      await setBalance(accountId, '-300.0000')
      await setOverdraftLimit(accountId, '0.0000')

      await client.query('SAVEPOINT before_debit')
      await expect(setBalance(accountId, '-300.0100')).rejects.toMatchObject(FLOOR_VIOLATION)
      await client.query('ROLLBACK TO SAVEPOINT before_debit')

      await setBalance(accountId, '-100.0000')
      expect((await readAccount(accountId)).balance).toBe('-100.0000')
    })
  })

  describe('current account overdraft boundary (SR-2.2, L_max = $500.00)', () => {
    it('accepts a debit that uses exactly $500.00 of overdraft', async () => {
      const accountId = await openAccount(client, {
        type: 'CURRENT',
        balance: '0.0000',
        overdraftLimit: '500.0000',
      })

      await setBalance(accountId, '-500.0000')

      expect((await readAccount(accountId)).balance).toBe('-500.0000')
    })

    it('rejects a debit that would use $500.01 of overdraft', async () => {
      const accountId = await openAccount(client, {
        type: 'CURRENT',
        balance: '0.0000',
        overdraftLimit: '500.0000',
      })

      await expect(setBalance(accountId, '-500.0100')).rejects.toMatchObject(FLOOR_VIOLATION)
    })

    it('rejects a debit that crosses -L_max from a positive balance', async () => {
      const accountId = await openAccount(client, {
        type: 'CURRENT',
        balance: '200.0000',
        overdraftLimit: '200.0000',
      })

      await expect(setBalance(accountId, '-200.0100')).rejects.toMatchObject(FLOOR_VIOLATION)
    })
  })

  describe('savings floor B_min = $100.00 (SR-2.3, SR-3.1)', () => {
    it('accepts a debit down to exactly $100.00', async () => {
      const accountId = await openAccount(client, { type: 'SAVINGS', balance: '500.0000' })

      await setBalance(accountId, '100.0000')

      expect((await readAccount(accountId)).balance).toBe('100.0000')
    })

    it('rejects a debit down to $99.99', async () => {
      const accountId = await openAccount(client, { type: 'SAVINGS', balance: '500.0000' })

      await expect(setBalance(accountId, '99.9900')).rejects.toMatchObject(FLOOR_VIOLATION)
    })

    it('lets a policy change raise B_min above the current balance without moving money', async () => {
      // Policy columns (min_balance_floor) are migration/owner-managed (#74), not writable by sigma_app.
      const migrator = await connectTestDatabase('MIGRATOR_DATABASE_URL')
      try {
        await migrator.query('BEGIN')
        const accountId = await openAccount(migrator, { type: 'SAVINGS', balance: '120.0000' })

        await migrator.query(
          `UPDATE accounts_schema.accounts SET min_balance_floor = '150.0000' WHERE account_id = $1`,
          [accountId],
        )

        await migrator.query('SAVEPOINT before_debit')
        await expect(
          migrator.query('UPDATE accounts_schema.accounts SET balance = $2 WHERE account_id = $1', [
            accountId,
            '119.9900',
          ]),
        ).rejects.toMatchObject(FLOOR_VIOLATION)
        await migrator.query('ROLLBACK TO SAVEPOINT before_debit')

        await migrator.query(
          'UPDATE accounts_schema.accounts SET balance = $2 WHERE account_id = $1',
          [accountId, '130.0000'],
        )
        const result = await migrator.query<{ balance: string }>(
          'SELECT balance FROM accounts_schema.accounts WHERE account_id = $1',
          [accountId],
        )
        expect(result.rows[0]?.balance).toBe('130.0000')
      } finally {
        await migrator.query('ROLLBACK')
        await migrator.end()
      }
    })

    it('allows the closing withdrawal to $0.00 only when the account is CLOSED in the same update', async () => {
      const accountId = await openAccount(client, { type: 'SAVINGS', balance: '500.0000' })

      await client.query('SAVEPOINT before_close')
      await expect(
        client.query(
          `UPDATE accounts_schema.accounts SET balance = '-0.0100', status = 'CLOSED' WHERE account_id = $1`,
          [accountId],
        ),
      ).rejects.toMatchObject(FLOOR_VIOLATION)
      await client.query('ROLLBACK TO SAVEPOINT before_close')

      await client.query(
        `UPDATE accounts_schema.accounts SET balance = '0.0000', status = 'CLOSED' WHERE account_id = $1`,
        [accountId],
      )
      expect((await readAccount(accountId)).balance).toBe('0.0000')
    })
  })

  describe('settlement of a pre-authorized payment hold (SR-3.5, #103 C1)', () => {
    it('posts the settlement debit only when bound via SET LOCAL sigma.settling_payment_hold_id and finalized', async () => {
      const accountId = await openAccount(client, {
        type: 'CURRENT',
        balance: '0.0000',
        overdraftLimit: '500.0000',
      })
      await setBalance(accountId, '-100.0000')
      const { paymentId, transactionId } = await placeHold(client, accountId, '300.0000', '1.5000')
      await setOverdraftLimit(accountId, '0.0000')

      // Bind the transaction-local hold id, debit exactly P + Fee, and finalize both hold and tx.
      await client.query(`SELECT set_config('sigma.settling_payment_hold_id', $1, true)`, [
        paymentId,
      ])
      await setBalance(accountId, '-401.5000')
      await client.query(
        `UPDATE ledger_schema.payment_holds SET status = 'COMPLETED', settled_at = now() WHERE payment_id = $1`,
        [paymentId],
      )
      await client.query(
        `UPDATE ledger_schema.ledger_transactions SET status = 'COMPLETED', settled_at = now() WHERE transaction_id = $1`,
        [transactionId],
      )

      await expect(
        client.query(
          'SET CONSTRAINTS "accounts_schema"."trg_accounts_verify_hold_settlement" IMMEDIATE',
        ),
      ).resolves.toBeDefined()
      expect((await readAccount(accountId)).balance).toBe('-401.5000')

      // The hold is consumed: the same amount can no longer bypass the floor.
      await expect(setBalance(accountId, '-703.0000')).rejects.toMatchObject(FLOOR_VIOLATION)
    })

    it('rejects an ordinary debit matching an open hold amount when sigma.settling_payment_hold_id is not set', async () => {
      const accountId = await openAccount(client, {
        type: 'CURRENT',
        balance: '0.0000',
        overdraftLimit: '500.0000',
      })
      await setBalance(accountId, '-100.0000')
      await placeHold(client, accountId, '300.0000', '1.5000')
      await setOverdraftLimit(accountId, '0.0000')

      // Without SET LOCAL sigma.settling_payment_hold_id, an identical-amount debit MUST fail.
      await expect(setBalance(accountId, '-401.5000')).rejects.toMatchObject(FLOOR_VIOLATION)
    })

    it('rejects a second floor-bypassing debit in the same transaction before the hold is marked COMPLETED', async () => {
      const accountId = await openAccount(client, {
        type: 'CURRENT',
        balance: '0.0000',
        overdraftLimit: '500.0000',
      })
      await setBalance(accountId, '-100.0000')
      const { paymentId } = await placeHold(client, accountId, '300.0000', '1.5000')
      await setOverdraftLimit(accountId, '0.0000')

      await client.query(`SELECT set_config('sigma.settling_payment_hold_id', $1, true)`, [
        paymentId,
      ])
      await setBalance(accountId, '-401.5000')

      // Even while the hold is still PENDING_SETTLEMENT, the single-use tx guard blocks a second debit.
      await expect(setBalance(accountId, '-703.0000')).rejects.toMatchObject(FLOOR_VIOLATION)
    })

    it('rejects at commit-time if sigma.settling_payment_hold_id was used without finalizing the hold', async () => {
      const accountId = await openAccount(client, {
        type: 'CURRENT',
        balance: '0.0000',
        overdraftLimit: '500.0000',
      })
      await setBalance(accountId, '-100.0000')
      const { paymentId } = await placeHold(client, accountId, '300.0000', '1.5000')
      await setOverdraftLimit(accountId, '0.0000')

      await client.query(`SELECT set_config('sigma.settling_payment_hold_id', $1, true)`, [
        paymentId,
      ])
      await setBalance(accountId, '-401.5000')

      // Hold and ledger transaction were never transitioned to COMPLETED.
      await expect(
        client.query(
          'SET CONSTRAINTS "accounts_schema"."trg_accounts_verify_hold_settlement" IMMEDIATE',
        ),
      ).rejects.toMatchObject(FLOOR_VIOLATION)
    })

    it('rejects resetting a COMPLETED or FAILED payment hold back to PENDING_SETTLEMENT', async () => {
      const accountId = await openAccount(client, {
        type: 'CURRENT',
        balance: '500.0000',
        overdraftLimit: '500.0000',
      })
      const { paymentId } = await placeHold(client, accountId, '100.0000', '0.0000')
      await client.query(
        `UPDATE ledger_schema.payment_holds SET status = 'FAILED' WHERE payment_id = $1`,
        [paymentId],
      )

      await expect(
        client.query(
          `UPDATE ledger_schema.payment_holds SET status = 'PENDING_SETTLEMENT' WHERE payment_id = $1`,
          [paymentId],
        ),
      ).rejects.toMatchObject({ code: '23514', constraint: 'trg_payment_holds_status_transition' })
    })

    it('does not exempt a debit that differs from the pending hold total', async () => {
      const accountId = await openAccount(client, {
        type: 'CURRENT',
        balance: '0.0000',
        overdraftLimit: '500.0000',
      })
      await setBalance(accountId, '-100.0000')
      const { paymentId } = await placeHold(client, accountId, '300.0000', '1.5000')
      await setOverdraftLimit(accountId, '0.0000')

      await client.query(`SELECT set_config('sigma.settling_payment_hold_id', $1, true)`, [
        paymentId,
      ])
      await expect(setBalance(accountId, '-401.4900')).rejects.toMatchObject(FLOOR_VIOLATION)
    })
  })
})
