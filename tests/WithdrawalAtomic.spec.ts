/**
 * RTM suite 5: WithdrawalAtomic (UR-5, SR-3.1, SR-2.2, SR-2.3, DR-1, UC-03).
 * Scenarios S7 (boundaries) and S8 (the mandatory Promise.all race proof), personas.md section 4.
 *
 * Daily-cap tests assume one UTC day per run; a run crossing 00:00 UTC mid-test is a negligible
 * risk that is accepted rather than slept around (no timers in these suites).
 */
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ACCOUNT_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/account.repository.port.js'
import { LEDGER_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/ledger.repository.port.js'
import {
  ACCOUNTS_OUTBOX_EVENT_TYPE,
  toAccountsOutboxMessages,
} from '@/modules/accounts/application/services/accounts-outbox.mapper.js'
import { GlAccountCode } from '@/modules/accounts/domain/accounts.constants.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import { bootApp } from './support/app-harness.js'
import {
  expectLedgerConserved,
  expectNoSideEffects,
  expectOutboxEvent,
  expectProblem,
  ledgerTransactionsFor,
  readBalance,
  responseBody,
  single,
  snapshotAccount,
  stringField,
} from './support/assertions.js'
import { holdAccountRowLock, waitForQueue } from './support/db-locks.js'
import {
  createCustomerSession,
  openAccount,
  openAliceAccount,
  openBobAccount,
  setAccountFrozen,
  TRUST_COMPONENTS,
} from './support/fixtures.js'
import { authedPost } from './support/session.js'

import type { RtmHarness } from './support/app-harness.js'
import type { AccountSnapshot } from './support/assertions.js'
import type { Session } from './support/session.js'
import type { AccountRepositoryPort } from '@/modules/accounts/application/ports/account.repository.port.js'
import type { LedgerRepositoryPort } from '@/modules/accounts/application/ports/ledger.repository.port.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { Response } from 'supertest'

const RACE_ITERATIONS = [1, 2, 3, 4, 5] as const
const LOCK_TIMEOUT_MS = Number(process.env['DB_LOCK_TIMEOUT_MS'] ?? '2000')
/** Well under DB_LOCK_TIMEOUT_MS, so a queued request can never time out before the blocker is released. */
const QUEUE_DEADLINE_MS = LOCK_TIMEOUT_MS / 2

describe('withdrawal (UR-5, SR-3.1, SR-2.2, SR-2.3, DR-1, UC-03)', () => {
  let harness: RtmHarness
  let low: Session
  let medium: Session
  let bob: Session
  let stranger: Session
  const touchedAccounts: string[] = []

  function withdraw(
    session: Session,
    accountId: string,
    amount: unknown,
    options: { idempotencyKey?: string | null } = {},
  ) {
    return authedPost(
      harness,
      session,
      `/api/v1/accounts/${accountId}/withdrawals`,
      { amount },
      options,
    )
  }

  async function aliceAccount(): Promise<string> {
    const { accountId } = await openAliceAccount(harness, low)
    touchedAccounts.push(accountId)
    return accountId
  }

  async function fundedAccount(): Promise<string> {
    // Alice-shaped clone topped up so that capacity (not the overdraft) is not the binding limit.
    const accountId = await aliceAccount()
    await authedPost(harness, low, `/api/v1/accounts/${accountId}/deposits`, {
      amount: '2000.00',
    }).expect(201)
    expect(await readBalance(harness.pool, accountId)).toBe('3250.0000')
    return accountId
  }

  beforeAll(async () => {
    harness = await bootApp({ suite: 'withdrawal' })
    low = await createCustomerSession(harness, { tag: 'wd-low', trust: TRUST_COMPONENTS.LOW })
    medium = await createCustomerSession(harness, {
      tag: 'wd-medium',
      trust: TRUST_COMPONENTS.MEDIUM,
    })
    bob = await createCustomerSession(harness, { tag: 'wd-bob', trust: TRUST_COMPONENTS.HIGH })
    stranger = await createCustomerSession(harness, {
      tag: 'wd-stranger',
      trust: TRUST_COMPONENTS.LOW,
    })
  })

  afterAll(async () => {
    // Every mutating describe ends with the ledger-wide conservation check (DR-2, ADR 0012).
    if (touchedAccounts.length > 0) {
      await expectLedgerConserved(harness.pool, touchedAccounts)
    }
    await harness.close()
  })

  describe('S7 current account overdraft boundary (SR-2.2, L_max = 500.0000)', () => {
    it('S7 SR-2.2 accepts a 1750.00 withdrawal from 1250.0000 down to exactly -500.0000 and posts balanced legs', async () => {
      const accountId = await aliceAccount()
      const before = await snapshotAccount(harness.pool, accountId, low.user.userId)

      const res = await withdraw(low, accountId, '1750.00').expect(201)

      const body = responseBody(res)
      expect(body['transactionType']).toBe('WITHDRAWAL')
      expect(body['status']).toBe('COMPLETED')
      expect(body['amount']).toBe('1750.0000')
      expect(body['balanceAfter']).toBe('-500.0000')
      expect(await readBalance(harness.pool, accountId)).toBe('-500.0000')

      const after = await snapshotAccount(harness.pool, accountId, low.user.userId)
      expect(after.version).toBe(before.version + 1)
      expect(after.idempotencyRows).toBe(before.idempotencyRows + 1)
      expect(after.ledgerTransactions).toBe(before.ledgerTransactions + 1)

      const withdrawals = (await ledgerTransactionsFor(harness.pool, accountId)).filter(
        (tx) => tx.transactionType === 'WITHDRAWAL',
      )
      expect(withdrawals).toHaveLength(1)
      expect(withdrawals[0]).toMatchObject({ status: 'COMPLETED', amount: '1750.0000' })
      expect(withdrawals[0]?.legs).toEqual(
        expect.arrayContaining([
          { side: 'DEBIT', amount: '1750.0000', target: accountId },
          { side: 'CREDIT', amount: '1750.0000', target: 'CASH_CLEARING' },
        ]),
      )
      expect(withdrawals[0]?.legs).toHaveLength(2)
      await expectOutboxEvent(harness.pool, {
        eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_COMPLETED,
        accountId,
        outcome: 'SUCCESS',
      })
      await expectLedgerConserved(harness.pool, [accountId])
    })

    it('S7 SR-2.2 rejects a 1750.01 withdrawal past the 500.00 overdraft with ERR_INSUFFICIENT_FUNDS and no side effects', async () => {
      const accountId = await aliceAccount()
      const before = await snapshotAccount(harness.pool, accountId, low.user.userId)

      const res = await withdraw(low, accountId, '1750.01')

      expectProblem(res, 422, ErrorCode.ERR_INSUFFICIENT_FUNDS)
      await expectNoSideEffects(harness.pool, accountId, low.user.userId, before)
      expect(await readBalance(harness.pool, accountId)).toBe('1250.0000')
      // The failure audit event is written in a separate transaction after the rollback.
      await expectOutboxEvent(harness.pool, {
        eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_FAILED,
        accountId,
        outcome: 'FAILURE',
        reasonCode: ErrorCode.ERR_INSUFFICIENT_FUNDS,
      })
      await expectLedgerConserved(harness.pool, [accountId])
    })
  })

  describe('S7 medium tier overdraft boundary (SR-2.1, SR-2.2, L_max = 200.0000)', () => {
    it('S7 SR-2.2 lets a Medium-tier account reach exactly -200.0000 with a 200.00 withdrawal', async () => {
      const { accountId, body } = await openAccount(harness, medium, 'CURRENT')
      touchedAccounts.push(accountId)
      expect(body['overdraftLimit']).toBe('200.0000')

      const res = await withdraw(medium, accountId, '200.00').expect(201)

      expect(responseBody(res)['balanceAfter']).toBe('-200.0000')
      expect(await readBalance(harness.pool, accountId)).toBe('-200.0000')
    })

    it('S7 SR-2.2 rejects a 200.01 withdrawal from a zero-balance Medium-tier account', async () => {
      const { accountId } = await openAccount(harness, medium, 'CURRENT')
      touchedAccounts.push(accountId)
      const before = await snapshotAccount(harness.pool, accountId, medium.user.userId)

      const res = await withdraw(medium, accountId, '200.01')

      expectProblem(res, 422, ErrorCode.ERR_INSUFFICIENT_FUNDS)
      await expectNoSideEffects(harness.pool, accountId, medium.user.userId, before)
    })
  })

  describe('S7 savings floor (SR-2.2, B_min = 100.0000, L_max = 0.0000)', () => {
    it('S7 SR-2.2 accepts a 400.00 savings withdrawal that leaves exactly the 100.0000 floor', async () => {
      const { accountId } = await openBobAccount(harness, bob)
      touchedAccounts.push(accountId)

      const res = await withdraw(bob, accountId, '400.00').expect(201)

      expect(responseBody(res)['balanceAfter']).toBe('100.0000')
      expect(await readBalance(harness.pool, accountId)).toBe('100.0000')
      await expectLedgerConserved(harness.pool, [accountId])
    })

    it('S7 SR-2.2 rejects a 400.01 savings withdrawal below the 100.0000 floor with ERR_INSUFFICIENT_FUNDS', async () => {
      const { accountId } = await openBobAccount(harness, bob)
      touchedAccounts.push(accountId)
      const before = await snapshotAccount(harness.pool, accountId, bob.user.userId)

      const res = await withdraw(bob, accountId, '400.01')

      expectProblem(res, 422, ErrorCode.ERR_INSUFFICIENT_FUNDS)
      await expectNoSideEffects(harness.pool, accountId, bob.user.userId, before)
      expect(await readBalance(harness.pool, accountId)).toBe('500.0000')
    })
  })

  describe('S7 daily withdrawal cap (SR-3.1, 2000.00 per UTC day)', () => {
    it('S7 SR-3.1 allows cumulative withdrawals of exactly 2000.00 in one UTC day, then rejects 0.01 more', async () => {
      const accountId = await fundedAccount()
      await withdraw(low, accountId, '1500.00').expect(201)
      await withdraw(low, accountId, '500.00').expect(201)
      const before = await snapshotAccount(harness.pool, accountId, low.user.userId)

      const res = await withdraw(low, accountId, '0.01')

      expectProblem(res, 422, ErrorCode.ERR_DAILY_LIMIT_EXCEEDED)
      await expectNoSideEffects(harness.pool, accountId, low.user.userId, before)
      expect(await readBalance(harness.pool, accountId)).toBe('1250.0000')
      await expectOutboxEvent(harness.pool, {
        eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_FAILED,
        accountId,
        outcome: 'FAILURE',
        reasonCode: ErrorCode.ERR_DAILY_LIMIT_EXCEEDED,
      })
    })

    it('S7 SR-3.1 rejects a single 2000.01 withdrawal with ERR_DAILY_LIMIT_EXCEEDED and no side effects', async () => {
      const accountId = await fundedAccount()
      const before = await snapshotAccount(harness.pool, accountId, low.user.userId)

      const res = await withdraw(low, accountId, '2000.01')

      expectProblem(res, 422, ErrorCode.ERR_DAILY_LIMIT_EXCEEDED)
      await expectNoSideEffects(harness.pool, accountId, low.user.userId, before)
    })

    it('S7 SR-3.1 accepts a single 2000.00 withdrawal on a fresh account', async () => {
      const accountId = await fundedAccount()

      const res = await withdraw(low, accountId, '2000.00').expect(201)

      expect(responseBody(res)['balanceAfter']).toBe('1250.0000')
      await expectLedgerConserved(harness.pool, [accountId])
    })
  })

  describe('S7 amount validation (SR-3.1, DR-1)', () => {
    it.each(['0.00', '-5.00', '1.999', '10.123', 'abc', '', ' 5.00', '1e3', '.50'])(
      'S7 SR-3.1 rejects the amount %j with ERR_INVALID_AMOUNT and no side effects',
      async (amount) => {
        const accountId = await aliceAccount()
        const before = await snapshotAccount(harness.pool, accountId, low.user.userId)

        const res = await withdraw(low, accountId, amount)

        expectProblem(res, 422, ErrorCode.ERR_INVALID_AMOUNT, {
          neverEchoes: [amount].filter((raw) => raw.length >= 3),
        })
        await expectNoSideEffects(harness.pool, accountId, low.user.userId, before)
      },
    )

    it.each([400, null, undefined])(
      'S7 SR-3.1 rejects the non-string amount %j with ERR_VALIDATION_FAILED pointing at /amount',
      async (amount) => {
        const accountId = await aliceAccount()
        const before = await snapshotAccount(harness.pool, accountId, low.user.userId)

        const res = await withdraw(low, accountId, amount)

        const body = expectProblem(res, 422, ErrorCode.ERR_VALIDATION_FAILED)
        expect(JSON.stringify(body['errors'])).toContain('/amount')
        await expectNoSideEffects(harness.pool, accountId, low.user.userId, before)
      },
    )
  })

  describe('S7 account state, ownership and idempotency inputs (SR-3.1, SR-3.3, SR-4.4)', () => {
    it('S7 SR-4.4 rejects a withdrawal from a FROZEN account with ERR_ACCOUNT_STATE_INVALID and audits the failure', async () => {
      const accountId = await aliceAccount()
      await setAccountFrozen(harness, accountId)
      const before = await snapshotAccount(harness.pool, accountId, low.user.userId)

      const res = await withdraw(low, accountId, '10.00')

      expectProblem(res, 409, ErrorCode.ERR_ACCOUNT_STATE_INVALID)
      await expectNoSideEffects(harness.pool, accountId, low.user.userId, before)
      await expectOutboxEvent(harness.pool, {
        eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_FAILED,
        accountId,
        outcome: 'FAILURE',
        reasonCode: ErrorCode.ERR_ACCOUNT_STATE_INVALID,
      })
    })

    it("S7 SR-3.3 rejects a withdrawal from another customer's account with ERR_FORBIDDEN_RESOURCE and a security audit event", async () => {
      const accountId = await aliceAccount()
      const before = await snapshotAccount(harness.pool, accountId, low.user.userId)

      const res = await withdraw(stranger, accountId, '10.00')

      expectProblem(res, 403, ErrorCode.ERR_FORBIDDEN_RESOURCE)
      await expectNoSideEffects(harness.pool, accountId, low.user.userId, before)
      await expectOutboxEvent(harness.pool, {
        eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.FORBIDDEN_RESOURCE,
        accountId,
        outcome: 'FAILURE',
        reasonCode: ErrorCode.ERR_FORBIDDEN_RESOURCE,
      })
    })

    it('S7 SR-3 rejects a missing or malformed X-Idempotency-Key with ERR_IDEMPOTENCY_KEY_INVALID before touching the account', async () => {
      const accountId = await aliceAccount()
      const before = await snapshotAccount(harness.pool, accountId, low.user.userId)

      expectProblem(
        await withdraw(low, accountId, '10.00', { idempotencyKey: null }),
        400,
        ErrorCode.ERR_IDEMPOTENCY_KEY_INVALID,
      )
      expectProblem(
        await withdraw(low, accountId, '10.00', { idempotencyKey: 'not-a-uuid' }),
        400,
        ErrorCode.ERR_IDEMPOTENCY_KEY_INVALID,
      )
      await expectNoSideEffects(harness.pool, accountId, low.user.userId, before)
    })

    it('S7 SR-3 replays the stored 201 for the same key and payload and rejects a different payload with 409', async () => {
      const accountId = await aliceAccount()
      const key = randomUUID()
      const first = await withdraw(low, accountId, '100.00', { idempotencyKey: key }).expect(201)
      expect(first.headers['idempotent-replayed']).toBeUndefined()

      const replay = await withdraw(low, accountId, '100.00', { idempotencyKey: key }).expect(201)
      expect(replay.headers['idempotent-replayed']).toBe('true')
      expect(stringField(responseBody(replay), 'transactionId')).toBe(
        stringField(responseBody(first), 'transactionId'),
      )
      expect(await readBalance(harness.pool, accountId)).toBe('1150.0000')

      const mismatch = await withdraw(low, accountId, '100.01', { idempotencyKey: key })
      expectProblem(mismatch, 409, ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
      expect(await readBalance(harness.pool, accountId)).toBe('1150.0000')

      const withdrawals = (await ledgerTransactionsFor(harness.pool, accountId)).filter(
        (tx) => tx.transactionType === 'WITHDRAWAL',
      )
      expect(withdrawals).toHaveLength(1)
      await expectLedgerConserved(harness.pool, [accountId])
    })
  })

  interface RaceAttempt {
    readonly res: Response
    readonly key: string
  }

  async function raceWithdrawal(accountId: string, key: string): Promise<RaceAttempt> {
    return { key, res: await withdraw(low, accountId, '400.00', { idempotencyKey: key }) }
  }

  /** The S8 outcome, identical whether the race was natural or forced through a row lock. */
  async function expectRaceProof(
    accountId: string,
    before: AccountSnapshot,
    attempts: readonly RaceAttempt[],
  ): Promise<void> {
    // Assumes the loser's lock wait stays under lock_timeout (DB_LOCK_TIMEOUT_MS); a 409
    // ERR_CONCURRENT_TX_CONFLICT would mean it waited longer, a 500 that it never re-read the balance.
    expect(attempts.map((attempt) => attempt.res.status).toSorted()).toEqual([201, 422])
    const winner = single(
      attempts.filter((attempt) => attempt.res.status === 201),
      'winning withdrawal',
    )
    const loser = single(
      attempts.filter((attempt) => attempt.res.status === 422),
      'losing withdrawal',
    )
    expect(responseBody(winner.res)['balanceAfter']).toBe('-200.0000')
    expectProblem(loser.res, 422, ErrorCode.ERR_INSUFFICIENT_FUNDS)

    expect(await readBalance(harness.pool, accountId)).toBe('-200.0000')
    const withdrawals = (await ledgerTransactionsFor(harness.pool, accountId)).filter(
      (tx) => tx.transactionType === 'WITHDRAWAL',
    )
    expect(withdrawals).toHaveLength(1)
    expect(withdrawals[0]).toMatchObject({ status: 'COMPLETED', amount: '400.0000' })
    expect(withdrawals[0]?.legs).toHaveLength(2)
    expect(withdrawals[0]?.legs).toEqual(
      expect.arrayContaining([
        { side: 'DEBIT', amount: '400.0000', target: accountId },
        { side: 'CREDIT', amount: '400.0000', target: 'CASH_CLEARING' },
      ]),
    )

    const after = await snapshotAccount(harness.pool, accountId, low.user.userId)
    expect(after.version).toBe(before.version + 1)
    expect(after.journalRows).toBe(before.journalRows + 1)
    expect(after.ledgerTransactions).toBe(before.ledgerTransactions + 1)
    expect(after.idempotencyRows).toBe(before.idempotencyRows + 1)
    expect(after.successOutboxEvents).toBe(before.successOutboxEvents + 1)

    const storedKeys = await harness.pool.query<{ idempotency_key: string }>(
      `SELECT idempotency_key::text AS idempotency_key FROM ledger_schema.idempotency_keys
        WHERE user_id = $1 AND path = $2`,
      [low.user.userId, `/api/v1/accounts/${accountId}/withdrawals`],
    )
    expect(storedKeys.rows).toEqual([{ idempotency_key: winner.key }])

    await expectOutboxEvent(harness.pool, {
      eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_COMPLETED,
      accountId,
      outcome: 'SUCCESS',
    })
    await expectOutboxEvent(harness.pool, {
      eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.WITHDRAWAL_FAILED,
      accountId,
      outcome: 'FAILURE',
      reasonCode: ErrorCode.ERR_INSUFFICIENT_FUNDS,
    })
    await expectLedgerConserved(harness.pool, [accountId])
  }

  describe('S8 concurrent withdrawal race (SR-3.1, DR-1, ADR 0007): the mandatory Promise.all proof', () => {
    it.each(RACE_ITERATIONS)(
      'S8 SR-3.1 two simultaneous 400.00 withdrawals on a 200.0000 balance with a 500.0000 overdraft yield exactly one 201, one 422 ERR_INSUFFICIENT_FUNDS and -200.0000 (iteration %i)',
      async () => {
        // Fresh pre-race account per iteration: Low tier, balance 200.0000, L_max 500.0000.
        const { accountId } = await openAccount(harness, low, 'CURRENT', '200.00')
        touchedAccounts.push(accountId)
        const before = await snapshotAccount(harness.pool, accountId, low.user.userId)
        const attempts = await Promise.all(
          [randomUUID(), randomUUID()].map((key) => raceWithdrawal(accountId, key)),
        )

        await expectRaceProof(accountId, before, attempts)
      },
    )

    it('S8 SR-3.1 with the account row locked by another session until both requests queue behind it, the two 400.00 withdrawals still yield one 201, one 422 and -200.0000', async () => {
      const { accountId } = await openAccount(harness, low, 'CURRENT', '200.00')
      touchedAccounts.push(accountId)
      const before = await snapshotAccount(harness.pool, accountId, low.user.userId)

      // A separate session holds the row lock, so neither request can start its debit before both
      // are provably waiting on it: this removes any chance of the two running one after another.
      const blocker = await holdAccountRowLock(harness.pool, accountId)
      let pending: Promise<RaceAttempt[]> = Promise.resolve([])
      try {
        pending = Promise.all(
          [randomUUID(), randomUUID()].map((key) => raceWithdrawal(accountId, key)),
        )
        const queued = await waitForQueue(blocker, 2, QUEUE_DEADLINE_MS)
        expect(
          queued,
          `both withdrawals must be blocked on the row lock within ${QUEUE_DEADLINE_MS} ms (lock_timeout is ${LOCK_TIMEOUT_MS} ms)`,
        ).toBe(2)
      } finally {
        await blocker.release()
      }

      const attempts = await pending
      expect(attempts).toHaveLength(2)
      await expectRaceProof(accountId, before, attempts)
    })
  })

  // S16 header: no production caller credits Savings interest (no posting service, no month-end
  // trigger; see #118, comment 7672442573). These tests therefore compose the accounts repository,
  // ledger repository and outbox writer ports in one UnitOfWork transaction around the real
  // aggregate method. They prove the formula, the HALF_EVEN tie, the INTEREST legs, the outbox
  // mapping and conservation; they do not prove a posting service or idempotent cycle posting.
  /** The database commit-time triggers (double entry, balance = journal) verify the posting. */
  async function creditInterest(accountId: string, minDailyBalance: string): Promise<string> {
    const accounts = harness.app.get<AccountRepositoryPort>(ACCOUNT_REPOSITORY_PORT_TOKEN, {
      strict: false,
    })
    const ledger = harness.app.get<LedgerRepositoryPort>(LEDGER_REPOSITORY_PORT_TOKEN, {
      strict: false,
    })
    const outbox = harness.app.get<OutboxWriterPort>(OUTBOX_WRITER_PORT_TOKEN, { strict: false })
    const transactionId = randomUUID()
    const now = new Date()
    return harness.accountLedgerPort.executeInTransaction(async (tx) => {
      const account = await accounts.findByIdForUpdate(tx, accountId)
      if (account === null) {
        throw new Error('Account not found.')
      }
      const expectedVersion = account.version
      const interest = account.creditMonthlyInterest({
        minDailyBalance: Money.fromDb(minDailyBalance),
        transactionId,
        eventId: randomUUID(),
        occurredAt: now,
      })
      await accounts.updateBalanceAndVersion(tx, account, expectedVersion)
      await ledger.postTransactionWithJournal(tx, {
        transactionId,
        sourceAccountId: null,
        destinationAccountId: account.id,
        merchantId: null,
        transactionType: 'INTEREST',
        status: 'COMPLETED',
        amount: interest,
        feeAmount: Money.zero(),
        referenceNote: null,
        amlFlagged: false,
        idempotencyKey: null,
        createdAt: now,
        settledAt: now,
        legs: [
          { kind: 'GL', glCode: GlAccountCode.INTEREST_EXPENSE, side: 'DEBIT', amount: interest },
          {
            kind: 'CUSTOMER',
            accountId: account.id,
            side: 'CREDIT',
            amount: interest,
            balanceAfter: account.balance,
          },
        ],
      })
      await outbox.append(
        tx,
        toAccountsOutboxMessages(
          account.getDomainEvents(),
          {
            actorId: null,
            role: Role.ADMIN_AUDITOR,
            requestId: `${globalThis.e2ePrefix}_interest`,
          },
          () => randomUUID(),
        ),
      )
      account.clearDomainEvents()
      return interest.toDb()
    })
  }

  describe('S16 savings interest building blocks (SR-2.3, DR-1, DR-2): no posting service or scheduler exists yet (#118)', () => {
    it('S16 SR-2.3 credits 500.0000 x 0.025 / 12 as 1.0417 (ROUND_HALF_EVEN) with INTEREST_EXPENSE / account legs and account.interest_credited', async () => {
      const session = await createCustomerSession(harness, {
        tag: 's16_interest',
        trust: TRUST_COMPONENTS.HIGH,
      })
      const { accountId } = await openAccount(harness, session, 'SAVINGS', '500.00')

      const interest = await creditInterest(accountId, '500.0000')

      expect(interest).toBe('1.0417')
      expect(await readBalance(harness.pool, accountId)).toBe('501.0417')
      const interestTx = single(
        (await ledgerTransactionsFor(harness.pool, accountId)).filter(
          (tx) => tx.transactionType === 'INTEREST',
        ),
        'INTEREST ledger transaction',
      )
      expect(interestTx).toMatchObject({ status: 'COMPLETED', amount: '1.0417' })
      expect(interestTx.legs).toHaveLength(2)
      expect(interestTx.legs).toEqual(
        expect.arrayContaining([
          { side: 'DEBIT', amount: '1.0417', target: 'INTEREST_EXPENSE' },
          { side: 'CREDIT', amount: '1.0417', target: accountId },
        ]),
      )
      await expectOutboxEvent(harness.pool, {
        eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.INTEREST_CREDITED,
        accountId,
        outcome: 'SUCCESS',
      })
      await expectLedgerConserved(harness.pool, [accountId])
    })

    it('S16 ADR 0006 rounds a half-way interest to even: a 0.1200 minimum daily balance yields 0.00025 -> 0.0002, not 0.0003', async () => {
      const session = await createCustomerSession(harness, {
        tag: 's16_tie',
        trust: TRUST_COMPONENTS.HIGH,
      })
      const { accountId } = await openAccount(harness, session, 'SAVINGS', '500.00')

      const interest = await creditInterest(accountId, '0.1200')

      expect(interest).toBe('0.0002')
      expect(await readBalance(harness.pool, accountId)).toBe('500.0002')
      await expectLedgerConserved(harness.pool, [accountId])
    })
  })
})
