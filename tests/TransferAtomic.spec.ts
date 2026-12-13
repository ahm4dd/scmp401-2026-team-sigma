import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { STEP_UP_MFA_PORT_TOKEN } from '@/modules/auth/application/ports/step-up-mfa.port.js'
import { TRANSFERS_OUTBOX_EVENT_TYPE } from '@/modules/transfers/application/services/transfers-outbox.mapper.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { bootApp } from './support/app-harness.js'
import {
  expectLedgerConserved,
  expectNoSideEffects,
  expectOutboxCount,
  expectProblem,
  ledgerTransactionsFor,
  readBalance,
  responseBody,
  single,
  snapshotAccount,
  stringField,
} from './support/assertions.js'
import {
  createCustomerSession,
  openAccount,
  setAccountFrozen,
  TRUST_COMPONENTS,
} from './support/fixtures.js'
import { authedPost, mintStepUpToken } from './support/session.js'

import type { RtmHarness } from './support/app-harness.js'
import type { Session } from './support/session.js'
import type { StepUpMfaPort } from '@/modules/auth/application/ports/step-up-mfa.port.js'

// Each step-up proof waits for a fresh 30 s TOTP step (one use per step, #145).
vi.setConfig({ testTimeout: 120_000 })

describe('transfer (UR-6, SR-3.4, DR-1, DR-2, UC-06)', () => {
  let harness: RtmHarness
  let alice: Session
  let bob: Session
  const touched: string[] = []

  beforeAll(async () => {
    harness = await bootApp({ suite: 'transfer' })
    alice = await createCustomerSession(harness, {
      tag: 's9_alice',
      mfa: true,
      trust: TRUST_COMPONENTS.LOW,
    })
    bob = await createCustomerSession(harness, { tag: 's9_bob', trust: TRUST_COMPONENTS.HIGH })
  })

  afterAll(async () => {
    await expectLedgerConserved(harness.pool, touched)
    await harness.close()
  })

  function stepUp(): StepUpMfaPort {
    return harness.app.get<StepUpMfaPort>(STEP_UP_MFA_PORT_TOKEN, { strict: false })
  }

  /** Alice-shaped source (1250.0000 plus `topUp`) and a Bob-shaped Savings destination (500.0000). */
  async function pair(topUp?: string) {
    const source = await openAccount(harness, alice, 'CURRENT', '1250.00')
    if (topUp !== undefined) {
      await authedPost(harness, alice, `/api/v1/accounts/${source.accountId}/deposits`, {
        amount: topUp,
      }).expect(201)
    }
    const destination = await openAccount(harness, bob, 'SAVINGS', '500.00')
    touched.push(source.accountId, destination.accountId)
    return { from: source.accountId, to: destination.accountId }
  }

  function transfer(
    body: Record<string, unknown>,
    options: { idempotencyKey?: string | null; stepUpToken?: string } = {},
  ) {
    return authedPost(harness, alice, '/api/v1/transfers', body, options)
  }

  describe('S9 double-entry transfer and step-up MFA at 2,500.00 (SR-3.4, DR-2)', () => {
    it('S9 SR-3.4 moves 100.00 atomically: 201 COMPLETED, balances 1150.0000 / 600.0000, DEBIT source / CREDIT destination legs, one transfer.completed', async () => {
      const { from, to } = await pair()
      const before = await snapshotAccount(harness.pool, from, alice.user.userId)

      const res = await transfer({
        fromAccountId: from,
        toAccountId: to,
        amount: '100.00',
        referenceNote: 'Rent share',
      })

      expect(res.status).toBe(201)
      const body = responseBody(res)
      expect(body).toMatchObject({
        fromAccountId: from,
        toAccountId: to,
        transactionType: 'TRANSFER',
        status: 'COMPLETED',
        amount: '100.0000',
        balanceAfter: '1150.0000',
        amlFlagged: false,
        referenceNote: 'Rent share',
      })
      expect(await readBalance(harness.pool, from)).toBe('1150.0000')
      expect(await readBalance(harness.pool, to)).toBe('600.0000')
      const posted = single(
        (await ledgerTransactionsFor(harness.pool, from)).filter(
          (tx) => tx.transactionType === 'TRANSFER',
        ),
        'transfer ledger transaction',
      )
      expect(posted.legs).toHaveLength(2)
      expect(posted.legs).toEqual(
        expect.arrayContaining([
          { side: 'DEBIT', amount: '100.0000', target: from },
          { side: 'CREDIT', amount: '100.0000', target: to },
        ]),
      )
      const after = await snapshotAccount(harness.pool, from, alice.user.userId)
      expect(after.version).toBe(before.version + 1)
      expect(after.idempotencyRows).toBe(before.idempotencyRows + 1)
      await expectOutboxCount(
        harness.pool,
        {
          eventType: TRANSFERS_OUTBOX_EVENT_TYPE.TRANSFER_COMPLETED,
          aggregateId: stringField(body, 'transferId'),
          outcome: 'SUCCESS',
        },
        1,
      )
      await expectLedgerConserved(harness.pool, [from, to])
    })

    it('S9 SR-3.4 lets exactly 2500.00 through without a step-up token', async () => {
      const { from, to } = await pair('3000.00')

      const res = await transfer({ fromAccountId: from, toAccountId: to, amount: '2500.00' })

      expect(res.status).toBe(201)
      expect(responseBody(res)['status']).toBe('COMPLETED')
    })

    it('S9 SR-3.4 demands step-up MFA for 2500.01 (403 ERR_STEP_UP_MFA_REQUIRED, nothing moves), then accepts it with a bound token that is single use', async () => {
      const { from, to } = await pair('3000.00')
      const before = await snapshotAccount(harness.pool, from, alice.user.userId)
      const payload = { fromAccountId: from, toAccountId: to, amount: '2500.01' }

      const without = await transfer(payload)
      expectProblem(without, 403, ErrorCode.ERR_STEP_UP_MFA_REQUIRED)
      await expectNoSideEffects(harness.pool, from, alice.user.userId, before)

      const token = await mintStepUpToken(harness, alice, payload)
      const withToken = await transfer(payload, { stepUpToken: token })
      expect(withToken.status).toBe(201)
      expect(responseBody(withToken)['amount']).toBe('2500.0100')
      expect(await readBalance(harness.pool, from)).toBe('1749.9900')

      // The daily-limit pre-flight runs before the proof is consumed, and the second 2500.01
      // would take today's outbound total to 5000.02, so the HTTP replay is deterministically 422.
      const reused = await transfer(payload, { stepUpToken: token })
      expectProblem(reused, 422, ErrorCode.ERR_DAILY_LIMIT_EXCEEDED)
      expect(await readBalance(harness.pool, from)).toBe('1749.9900')

      // Single use is proven on the port: the proof the successful transfer consumed is spent.
      await expect(
        stepUp().verifyAndConsume({
          userId: alice.user.userId,
          role: Role.CUSTOMER,
          payload: { action: 'TRANSFER', ...payload },
          token,
          requestId: `req_${randomUUID()}`,
        }),
      ).rejects.toMatchObject({
        name: 'DomainError',
        code: ErrorCode.ERR_STEP_UP_MFA_REQUIRED,
      })
    })

    it('S9 SR-3.4 refuses over HTTP a proof that was already consumed once: 403 ERR_STEP_UP_MFA_REQUIRED and nothing moves', async () => {
      const { from, to } = await pair('3000.00')
      const payload = { fromAccountId: from, toAccountId: to, amount: '2500.01' }
      const token = await mintStepUpToken(harness, alice, payload)
      await stepUp().verifyAndConsume({
        userId: alice.user.userId,
        role: Role.CUSTOMER,
        payload: { action: 'TRANSFER', ...payload },
        token,
        requestId: `req_${randomUUID()}`,
      })
      const before = await snapshotAccount(harness.pool, from, alice.user.userId)

      const res = await transfer(payload, { stepUpToken: token })

      expectProblem(res, 403, ErrorCode.ERR_STEP_UP_MFA_REQUIRED)
      await expectNoSideEffects(harness.pool, from, alice.user.userId, before)
    })

    it('S9 SR-3.4 rejects a step-up token bound to a different amount or destination', async () => {
      const { from, to } = await pair('6000.00')
      const other = await openAccount(harness, bob, 'SAVINGS', '500.00')
      touched.push(other.accountId)
      const bound = { fromAccountId: from, toAccountId: to, amount: '2500.01' }
      const before = await snapshotAccount(harness.pool, from, alice.user.userId)

      const otherAmount = await transfer(
        { ...bound, amount: '2600.00' },
        { stepUpToken: await mintStepUpToken(harness, alice, bound) },
      )
      const otherDestination = await transfer(
        { ...bound, toAccountId: other.accountId },
        { stepUpToken: await mintStepUpToken(harness, alice, bound) },
      )

      expectProblem(otherAmount, 403, ErrorCode.ERR_STEP_UP_MFA_REQUIRED)
      expectProblem(otherDestination, 403, ErrorCode.ERR_STEP_UP_MFA_REQUIRED)
      await expectNoSideEffects(harness.pool, from, alice.user.userId, before)
    })
  })

  describe('S9 destination and self-transfer rules (SR-3.4, UC-06)', () => {
    it('S9 SR-3.4 rejects a transfer to the same account with 422 ERR_SELF_TRANSFER_NOT_ALLOWED and no side effects', async () => {
      const { from } = await pair()
      const before = await snapshotAccount(harness.pool, from, alice.user.userId)

      const res = await transfer({ fromAccountId: from, toAccountId: from, amount: '10.00' })

      expectProblem(res, 422, ErrorCode.ERR_SELF_TRANSFER_NOT_ALLOWED)
      await expectNoSideEffects(harness.pool, from, alice.user.userId, before)
    })

    it('S9 SR-3.4 answers an unknown, FROZEN or CLOSED destination with the same 422 ERR_INVALID_DESTINATION_ACCOUNT and the same detail', async () => {
      const { from, to } = await pair()
      const frozen = await openAccount(harness, bob, 'SAVINGS', '500.00')
      await setAccountFrozen(harness, frozen.accountId)
      const closed = await openAccount(harness, bob, 'SAVINGS', '500.00')
      await harness.pool.query(
        `UPDATE accounts_schema.accounts SET status = 'CLOSED', version = version + 1 WHERE account_id = $1`,
        [closed.accountId],
      )
      touched.push(frozen.accountId, closed.accountId)
      const before = await snapshotAccount(harness.pool, from, alice.user.userId)

      const responses = await Promise.all(
        [randomUUID(), frozen.accountId, closed.accountId].map((toAccountId) =>
          transfer({ fromAccountId: from, toAccountId, amount: '10.00' }),
        ),
      )

      const details = responses.map(
        (res) => expectProblem(res, 422, ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT)['detail'],
      )
      expect(new Set(details).size).toBe(1)
      await expectNoSideEffects(harness.pool, from, alice.user.userId, before)
      expect(await readBalance(harness.pool, to)).toBe('500.0000')
    })

    it('S9 SR-3.3 refuses a transfer out of another customer account with 403 ERR_FORBIDDEN_RESOURCE', async () => {
      const { from, to } = await pair()

      const res = await authedPost(harness, bob, '/api/v1/transfers', {
        fromAccountId: from,
        toAccountId: to,
        amount: '10.00',
      })

      expectProblem(res, 403, ErrorCode.ERR_FORBIDDEN_RESOURCE)
      expect(await readBalance(harness.pool, from)).toBe('1250.0000')
    })
  })

  describe('S9 daily transfer cap of 5,000.00 (SR-3.4)', () => {
    it('S9 SR-3.4 allows 5000.00 in one UTC day (2500.00 twice) and rejects a further 0.01 with 422 ERR_DAILY_LIMIT_EXCEEDED', async () => {
      const { from, to } = await pair('9000.00')

      await transfer({ fromAccountId: from, toAccountId: to, amount: '2500.00' }).expect(201)
      await transfer({ fromAccountId: from, toAccountId: to, amount: '2500.00' }).expect(201)
      const before = await snapshotAccount(harness.pool, from, alice.user.userId)
      const over = await transfer({ fromAccountId: from, toAccountId: to, amount: '0.01' })

      expectProblem(over, 422, ErrorCode.ERR_DAILY_LIMIT_EXCEEDED)
      await expectNoSideEffects(harness.pool, from, alice.user.userId, before)
      expect(await readBalance(harness.pool, from)).toBe('5250.0000')
    })

    it('S9 SR-3.4 rejects a single 5000.01 transfer (even with a valid step-up token) with 422 ERR_DAILY_LIMIT_EXCEEDED', async () => {
      const { from, to } = await pair('9000.00')
      const payload = { fromAccountId: from, toAccountId: to, amount: '5000.01' }
      const token = await mintStepUpToken(harness, alice, payload)
      const before = await snapshotAccount(harness.pool, from, alice.user.userId)

      const res = await transfer(payload, { stepUpToken: token })

      expectProblem(res, 422, ErrorCode.ERR_DAILY_LIMIT_EXCEEDED)
      await expectNoSideEffects(harness.pool, from, alice.user.userId, before)
    })

    it('S9 SR-3.4 accepts a single 5000.00 transfer with a step-up token', async () => {
      const { from, to } = await pair('9000.00')
      const payload = { fromAccountId: from, toAccountId: to, amount: '5000.00' }

      const res = await transfer(payload, {
        stepUpToken: await mintStepUpToken(harness, alice, payload),
      })

      expect(res.status).toBe(201)
      expect(await readBalance(harness.pool, to)).toBe('5500.0000')
    })
  })

  describe('S10 idempotency replay and payload mismatch (ADR 0004)', () => {
    it('S10 ADR 0004 replays the stored 201 with Idempotent-Replayed: true, also when the JSON keys are reordered, and debits once', async () => {
      const { from, to } = await pair()
      const key = randomUUID()
      const body = { fromAccountId: from, toAccountId: to, amount: '100.00' }
      const reordered = { amount: '100.00', toAccountId: to, fromAccountId: from }

      const original = await transfer(body, { idempotencyKey: key })
      const replay = await transfer(body, { idempotencyKey: key })
      const replayReordered = await transfer(reordered, { idempotencyKey: key })

      expect(original.status).toBe(201)
      expect(original.headers['idempotent-replayed']).toBeUndefined()
      for (const again of [replay, replayReordered]) {
        expect(again.status).toBe(201)
        expect(again.headers['idempotent-replayed']).toBe('true')
        expect(again.body).toEqual(original.body)
      }
      expect(await readBalance(harness.pool, from)).toBe('1150.0000')
      const transfers = (await ledgerTransactionsFor(harness.pool, from)).filter(
        (tx) => tx.transactionType === 'TRANSFER',
      )
      expect(transfers).toHaveLength(1)
    })

    it('S10 ADR 0004 answers the same key with a different amount or destination as 409 ERR_IDEMPOTENCY_PAYLOAD_MISMATCH with no extra ledger rows', async () => {
      const { from, to } = await pair()
      const other = await openAccount(harness, bob, 'SAVINGS', '500.00')
      touched.push(other.accountId)
      const key = randomUUID()
      await transfer(
        { fromAccountId: from, toAccountId: to, amount: '100.00' },
        { idempotencyKey: key },
      ).expect(201)
      const before = await snapshotAccount(harness.pool, from, alice.user.userId)

      const otherAmount = await transfer(
        { fromAccountId: from, toAccountId: to, amount: '100.01' },
        { idempotencyKey: key },
      )
      const otherDestination = await transfer(
        { fromAccountId: from, toAccountId: other.accountId, amount: '100.00' },
        { idempotencyKey: key },
      )

      expectProblem(otherAmount, 409, ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
      expectProblem(otherDestination, 409, ErrorCode.ERR_IDEMPOTENCY_PAYLOAD_MISMATCH)
      await expectNoSideEffects(harness.pool, from, alice.user.userId, before)
    })

    it.each([
      ['a missing key', null],
      ['a key that is not a UUID', 'not-a-uuid'],
      ['a UUID that is not version 4', '6ba7b810-9dad-11d1-80b4-00c04fd430c8'],
    ])(
      'S10 ADR 0004 rejects %s with 400 ERR_IDEMPOTENCY_KEY_INVALID and no side effects',
      async (_label, idempotencyKey) => {
        const { from, to } = await pair()
        const before = await snapshotAccount(harness.pool, from, alice.user.userId)

        const res = await transfer(
          { fromAccountId: from, toAccountId: to, amount: '10.00' },
          { idempotencyKey },
        )

        expectProblem(res, 400, ErrorCode.ERR_IDEMPOTENCY_KEY_INVALID)
        await expectNoSideEffects(harness.pool, from, alice.user.userId, before)
      },
    )
  })
})
