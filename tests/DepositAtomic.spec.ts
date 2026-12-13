import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ACCOUNTS_OUTBOX_EVENT_TYPE } from '@/modules/accounts/application/services/accounts-outbox.mapper.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { bootApp } from './support/app-harness.js'
import {
  expectLedgerConserved,
  expectNoSideEffects,
  expectOutboxEvent,
  expectProblem,
  ledgerTransactionsFor,
  expectOutboxCount,
  readBalance,
  responseBody,
  single,
  snapshotAccount,
  stringField,
} from './support/assertions.js'
import { createCustomerSession, openAliceAccount, TRUST_COMPONENTS } from './support/fixtures.js'
import { authedPost } from './support/session.js'

import type { RtmHarness } from './support/app-harness.js'
import type { Session } from './support/session.js'

describe('deposit (UR-4, SR-3.2, DR-1, DR-3, UC-05)', () => {
  let harness: RtmHarness
  let alice: Session
  const touchedAccounts: string[] = []

  beforeAll(async () => {
    harness = await bootApp({ suite: 'deposit' })
    alice = await createCustomerSession(harness, { tag: 's6_alice', trust: TRUST_COMPONENTS.LOW })
  })

  afterAll(async () => {
    await expectLedgerConserved(harness.pool, touchedAccounts)
    await harness.close()
  })

  function deposit(
    accountId: string,
    body: Record<string, unknown>,
    options: { idempotencyKey?: string | null } = {},
  ) {
    return authedPost(harness, alice, `/api/v1/accounts/${accountId}/deposits`, body, options)
  }

  /** One Alice-shaped clone (Current, 1250.0000) per case, so balances never carry over. */
  async function aliceAccount(): Promise<string> {
    const { accountId } = await openAliceAccount(harness, alice)
    touchedAccounts.push(accountId)
    return accountId
  }

  /** Ledger transactions of one account that are DEPOSITs of exactly this amount. */
  async function depositsOf(accountId: string, amount: string) {
    const all = await ledgerTransactionsFor(harness.pool, accountId)
    return all.filter((tx) => tx.transactionType === 'DEPOSIT').filter((tx) => tx.amount === amount)
  }

  async function aml(accountId: string, outcome: 'SUCCESS' | 'FAILURE', count: number) {
    return expectOutboxEvent(harness.pool, {
      eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
      accountId,
      outcome,
      count,
    })
  }

  describe('S6 happy path and atomic posting (SR-3.2, DR-1, DR-2)', () => {
    it('S6 SR-3.2 credits 250.00 to a 1250.0000 account: 201, balanceAfter 1500.0000, not AML-flagged', async () => {
      const accountId = await aliceAccount()
      const before = await snapshotAccount(harness.pool, accountId, alice.user.userId)

      const res = await deposit(accountId, { amount: '250.00', referenceNote: 'Payroll deposit' })

      expect(res.status).toBe(201)
      expect(responseBody(res)).toMatchObject({
        accountId,
        transactionType: 'DEPOSIT',
        status: 'COMPLETED',
        amount: '250.0000',
        currency: 'USD',
        balanceAfter: '1500.0000',
        amlFlagged: false,
        referenceNote: 'Payroll deposit',
      })
      expect(await readBalance(harness.pool, accountId)).toBe('1500.0000')
      const after = await snapshotAccount(harness.pool, accountId, alice.user.userId)
      expect(after.version).toBe(before.version + 1)
      expect(after.journalRows).toBe(before.journalRows + 1)
      expect(after.ledgerTransactions).toBe(before.ledgerTransactions + 1)
      expect(after.idempotencyRows).toBe(before.idempotencyRows + 1)
      await expectOutboxCount(
        harness.pool,
        {
          eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.DEPOSIT_COMPLETED,
          aggregateId: stringField(responseBody(res), 'transactionId'),
          outcome: 'SUCCESS',
        },
        1,
      )
      await aml(accountId, 'SUCCESS', 0)
    })

    it('S6 DR-2 posts balanced legs DEBIT CASH_CLEARING / CREDIT account and conserves the ledger', async () => {
      const accountId = await aliceAccount()

      await deposit(accountId, { amount: '250.00' }).expect(201)

      const deposits = await depositsOf(accountId, '250.0000')
      const posted = single(deposits, 'deposit ledger transaction')
      expect(posted.status).toBe('COMPLETED')
      expect(posted.legs).toHaveLength(2)
      expect(posted.legs).toEqual(
        expect.arrayContaining([
          { side: 'DEBIT', amount: '250.0000', target: 'CASH_CLEARING' },
          { side: 'CREDIT', amount: '250.0000', target: accountId },
        ]),
      )
      await expectLedgerConserved(harness.pool, [accountId])
    })

    it('S6 ADR 0004 replays the stored 201 with Idempotent-Replayed for the same key and credits only once', async () => {
      const accountId = await aliceAccount()
      const key = randomUUID()

      const original = await deposit(accountId, { amount: '250.00' }, { idempotencyKey: key })
      const replay = await deposit(accountId, { amount: '250.00' }, { idempotencyKey: key })

      expect(original.status).toBe(201)
      expect(original.headers['idempotent-replayed']).toBeUndefined()
      expect(replay.status).toBe(201)
      expect(replay.headers['idempotent-replayed']).toBe('true')
      expect(replay.body).toEqual(original.body)
      expect(await readBalance(harness.pool, accountId)).toBe('1500.0000')
    })
  })

  describe('S6 invalid amounts (SR-3.2, UC-05 1a)', () => {
    it.each(['0.00', '10.123', '-5.00', '1e3'])(
      'S6 SR-3.2 rejects the deposit amount %s with 422 ERR_INVALID_DEPOSIT_AMOUNT and no side effects',
      async (amount) => {
        const accountId = await aliceAccount()
        const before = await snapshotAccount(harness.pool, accountId, alice.user.userId)

        const res = await deposit(accountId, { amount })

        expectProblem(res, 422, ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT, { neverEchoes: ['10.123'] })
        await expectNoSideEffects(harness.pool, accountId, alice.user.userId, before)
      },
    )
  })

  describe('S6 AML threshold at 10,000.00 and the 50,000.00 ceiling (DR-3, SR-3.2)', () => {
    it('S6 DR-3 does not flag 9999.99 as AML', async () => {
      const accountId = await aliceAccount()

      const res = await deposit(accountId, { amount: '9999.99' })

      expect(res.status).toBe(201)
      expect(responseBody(res)).toMatchObject({ amlFlagged: false, balanceAfter: '11249.9900' })
      await aml(accountId, 'SUCCESS', 0)
    })

    it('S6 DR-3 flags exactly 10000.00 as AML in the same commit as the deposit: amlFlagged and a separate aml.flagged event', async () => {
      const accountId = await aliceAccount()

      const res = await deposit(accountId, { amount: '10000.00' })

      expect(res.status).toBe(201)
      expect(responseBody(res)).toMatchObject({ amlFlagged: true, balanceAfter: '11250.0000' })
      const flag = single(await aml(accountId, 'SUCCESS', 1), 'aml.flagged event')
      expect(flag.payload).toMatchObject({ audit: { reasonCode: 'AML_SINGLE_TX_THRESHOLD' } })
      const completed = single(
        await expectOutboxCount(
          harness.pool,
          {
            eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.DEPOSIT_COMPLETED,
            aggregateId: stringField(responseBody(res), 'transactionId'),
            outcome: 'SUCCESS',
          },
          1,
        ),
        'deposit_completed event',
      )
      // Same commit = same inserting transaction id: `xmin` of both outbox rows and of the ledger
      // transaction row is one value (these rows are never updated, so xmin is the inserter).
      const xmins = await harness.pool.query<{ source: string; xmin: string }>(
        `SELECT 'outbox' AS source, xmin::text AS xmin FROM audit_schema.outbox_events
          WHERE event_id = ANY($1::uuid[])
         UNION ALL
         SELECT 'ledger', xmin::text FROM ledger_schema.ledger_transactions WHERE transaction_id = $2`,
        [[flag.event_id, completed.event_id], stringField(responseBody(res), 'transactionId')],
      )
      expect(xmins.rows.map((row) => row.source).toSorted()).toEqual(['ledger', 'outbox', 'outbox'])
      expect(new Set(xmins.rows.map((row) => row.xmin)).size).toBe(1)
      const posted = single(await depositsOf(accountId, '10000.0000'), 'AML-flagged deposit')
      expect(posted.status).toBe('COMPLETED')
    })

    it('S6 SR-3.2 accepts exactly 50000.00 and flags it as AML', async () => {
      const accountId = await aliceAccount()

      const res = await deposit(accountId, { amount: '50000.00' })

      expect(res.status).toBe(201)
      expect(responseBody(res)).toMatchObject({ amlFlagged: true, balanceAfter: '51250.0000' })
      await aml(accountId, 'SUCCESS', 1)
    })

    it('S6 SR-3.2 rejects 50000.01 with 422 ERR_DEPOSIT_CEILING_EXCEEDED, changes nothing, and writes a separate AML staff-verification failure event', async () => {
      const accountId = await aliceAccount()
      const before = await snapshotAccount(harness.pool, accountId, alice.user.userId)

      const res = await deposit(accountId, { amount: '50000.01' })

      expectProblem(res, 422, ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED)
      await expectNoSideEffects(harness.pool, accountId, alice.user.userId, before)
      expect(await readBalance(harness.pool, accountId)).toBe('1250.0000')
      const flag = single(
        await expectOutboxEvent(harness.pool, {
          eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.AML_FLAGGED,
          accountId,
          outcome: 'FAILURE',
          reasonCode: ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED,
        }),
        'ceiling event',
      )
      expect(flag.payload).toMatchObject({
        audit: { amount: '50000.0100' },
        data: { staffVerificationRequired: true, ceiling: '50000.0000' },
      })
      // Only the opening deposit's completion event exists: no second one for the rejected request.
      await expectOutboxEvent(harness.pool, {
        eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.DEPOSIT_COMPLETED,
        accountId,
        outcome: 'SUCCESS',
        count: 1,
      })
    })
  })
})
