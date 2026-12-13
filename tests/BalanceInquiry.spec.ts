import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ACCOUNTS_OUTBOX_EVENT_TYPE } from '@/modules/accounts/application/services/accounts-outbox.mapper.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

import { bootApp } from './support/app-harness.js'
import {
  expectLedgerConserved,
  expectOutboxEvent,
  expectProblem,
  listData,
  responseBody,
  single,
  snapshotAccount,
  stringField,
} from './support/assertions.js'
import { createCustomerSession, openAccount, TRUST_COMPONENTS } from './support/fixtures.js'
import { authedGet, expireSession } from './support/session.js'

import type { RtmHarness } from './support/app-harness.js'

describe('balance inquiry (UR-3, SR-3.3, DR-1, UC-04)', () => {
  let harness: RtmHarness

  beforeAll(async () => {
    harness = await bootApp({ suite: 'balance-inquiry' })
  })

  afterAll(async () => {
    await harness.close()
  })

  /** Alice-shaped: Low tier, Current, 1250.0000, L_max 500.0000. Bob-shaped: High tier, Savings, 500.0000. */
  async function aliceAndBob() {
    const alice = await createCustomerSession(harness, {
      tag: 's5_alice',
      trust: TRUST_COMPONENTS.LOW,
    })
    const bob = await createCustomerSession(harness, {
      tag: 's5_bob',
      trust: TRUST_COMPONENTS.HIGH,
    })
    const aliceAccount = await openAccount(harness, alice, 'CURRENT', '1250.00')
    const bobAccount = await openAccount(harness, bob, 'SAVINGS', '500.00')
    return { alice, bob, aliceAccount, bobAccount }
  }

  describe('S5 balance read, ETag and If-None-Match (SR-3.3, DR-1)', () => {
    it('S5 SR-3.3 returns 200 with a strong ETag, Cache-Control no-store and exact 4-dp decimal strings including availableBalance', async () => {
      const { alice, aliceAccount } = await aliceAndBob()

      const res = await authedGet(harness, alice, `/api/v1/accounts/${aliceAccount.accountId}`)

      expect(res.status).toBe(200)
      const body = responseBody(res)
      expect(res.headers['etag']).toBe(`"v${String(body['version'])}"`)
      expect(res.headers['etag']).not.toMatch(/^W\//u)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(body).toMatchObject({
        accountId: aliceAccount.accountId,
        accountType: 'CURRENT',
        balance: '1250.0000',
        overdraftLimit: '500.0000',
        availableBalance: '1750.0000',
        trustTier: 'LOW',
      })
      expect(stringField(body, 'accountNumber')).toMatch(/^SIGMA-/u)
    })

    it('S5 SR-3.3 reports the Savings available balance as balance minus the 100.0000 floor', async () => {
      const { bob, bobAccount } = await aliceAndBob()

      const res = await authedGet(harness, bob, `/api/v1/accounts/${bobAccount.accountId}`)

      expect(res.status).toBe(200)
      expect(responseBody(res)).toMatchObject({
        accountType: 'SAVINGS',
        balance: '500.0000',
        minBalanceFloor: '100.0000',
        overdraftLimit: '0.0000',
        availableBalance: '400.0000',
        trustTier: 'HIGH',
      })
    })

    it('S5 SR-3.3 answers If-None-Match with the current ETag as 304 and an empty body, and a stale ETag as 200', async () => {
      const { alice, aliceAccount } = await aliceAndBob()
      const path = `/api/v1/accounts/${aliceAccount.accountId}`
      const first = await authedGet(harness, alice, path).expect(200)
      const etag = String(first.headers['etag'])

      const notModified = await authedGet(harness, alice, path).set('If-None-Match', etag)
      const stale = await authedGet(harness, alice, path).set('If-None-Match', '"v9999"')

      expect(notModified.status).toBe(304)
      expect(notModified.text).toBe('')
      expect(notModified.headers['etag']).toBe(etag)
      expect(stale.status).toBe(200)
      expect(responseBody(stale)['balance']).toBe('1250.0000')
    })

    it('S5 SR-3.3 lists the opening deposit in a cursor-paginated transaction history', async () => {
      const { alice, aliceAccount } = await aliceAndBob()

      const res = await authedGet(
        harness,
        alice,
        `/api/v1/transactions/history?accountId=${aliceAccount.accountId}`,
      ).expect(200)

      const body = responseBody(res)
      expect(body['object']).toBe('list')
      expect(body['hasMore']).toBe(false)
      expect(body).toHaveProperty('nextCursor')
      const opening = single(listData(res), 'history item')
      expect(opening).toMatchObject({
        toAccountId: aliceAccount.accountId,
        transactionType: 'DEPOSIT',
        status: 'COMPLETED',
        amount: '1250.0000',
        balanceAfter: '1250.0000',
        currency: 'USD',
      })
    })

    it('S5 DR-1 mutates nothing: repeated reads leave the balance, version, journal and outbox untouched', async () => {
      const { alice, aliceAccount } = await aliceAndBob()
      const before = await snapshotAccount(harness.pool, aliceAccount.accountId, alice.user.userId)

      await authedGet(harness, alice, `/api/v1/accounts/${aliceAccount.accountId}`).expect(200)
      await authedGet(harness, alice, '/api/v1/accounts/me').expect(200)
      await authedGet(
        harness,
        alice,
        `/api/v1/transactions/history?accountId=${aliceAccount.accountId}`,
      ).expect(200)

      expect(
        await snapshotAccount(harness.pool, aliceAccount.accountId, alice.user.userId),
      ).toEqual(before)
      await expectLedgerConserved(harness.pool, [aliceAccount.accountId])
    })
  })

  describe('S5 IDOR, unknown account and session expiry (SR-3.3, SR-1.1)', () => {
    it('S5 SR-3.3 answers another customer reading an account with 403 ERR_FORBIDDEN_RESOURCE, no balance in the body, and an auth.forbidden_resource security event', async () => {
      const { bob, aliceAccount } = await aliceAndBob()

      const res = await authedGet(harness, bob, `/api/v1/accounts/${aliceAccount.accountId}`)

      expectProblem(res, 403, ErrorCode.ERR_FORBIDDEN_RESOURCE, { neverEchoes: ['1250'] })
      expect(responseBody(res)).not.toHaveProperty('balance')
      await expectOutboxEvent(harness.pool, {
        eventType: ACCOUNTS_OUTBOX_EVENT_TYPE.FORBIDDEN_RESOURCE,
        accountId: aliceAccount.accountId,
        outcome: 'FAILURE',
      })
    })

    it('S5 SR-3.3 refuses another customer reading the transaction history of an account with 403 ERR_FORBIDDEN_RESOURCE', async () => {
      const { bob, aliceAccount } = await aliceAndBob()

      const res = await authedGet(
        harness,
        bob,
        `/api/v1/transactions/history?accountId=${aliceAccount.accountId}`,
      )

      expectProblem(res, 403, ErrorCode.ERR_FORBIDDEN_RESOURCE, { neverEchoes: ['1250'] })
    })

    it('S5 UC-04 answers an unknown account UUID with 404 ERR_NOT_FOUND', async () => {
      const { alice } = await aliceAndBob()

      const res = await authedGet(harness, alice, `/api/v1/accounts/${randomUUID()}`)

      expectProblem(res, 404, ErrorCode.ERR_NOT_FOUND)
    })

    it('S5 SR-1.1 answers a read with an expired session as 401 ERR_UNAUTHORIZED_ACCESS and no account data', async () => {
      const { alice, aliceAccount } = await aliceAndBob()
      await expireSession(harness, alice)

      const res = await authedGet(harness, alice, `/api/v1/accounts/${aliceAccount.accountId}`)

      expectProblem(res, 401, ErrorCode.ERR_UNAUTHORIZED_ACCESS, { neverEchoes: ['1250'] })
      expect(responseBody(res)).not.toHaveProperty('balance')
    })

    it('S5 SR-3.3 answers an unauthenticated read with 401 ERR_UNAUTHORIZED_ACCESS', async () => {
      const { aliceAccount } = await aliceAndBob()

      const res = await harness.http().get(`/api/v1/accounts/${aliceAccount.accountId}`)

      expectProblem(res, 401, ErrorCode.ERR_UNAUTHORIZED_ACCESS)
    })
  })
})
