import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { PAYMENTS_OUTBOX_EVENT_TYPE } from '@/modules/payments/application/services/payments-outbox.mapper.js'
import { PaymentsService } from '@/modules/payments/application/services/payments.service.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'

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
import {
  createCustomerSession,
  openAccount,
  openAliceAccount,
  TRUST_COMPONENTS,
} from './support/fixtures.js'
import { GATEWAY_INVOICE_PREFIX, GatewayStub } from './support/gateway-stub.js'
import { authedPost } from './support/session.js'

import type { RtmHarness } from './support/app-harness.js'
import type { Session } from './support/session.js'

const FEE = '1.5000'

interface HoldRow {
  readonly status: string
  readonly amount: string
  readonly fee_amount: string
}

describe('payment gateway (UR-7, SR-3.5, DR-1, DR-2, UC-07)', () => {
  const gateway = new GatewayStub()
  let harness: RtmHarness
  let alice: Session
  let merchantId: string
  let inactiveMerchantId: string

  beforeAll(async () => {
    harness = await bootApp({ suite: 'payment-gateway', gateway })
    alice = await createCustomerSession(harness, { tag: 's11_alice', trust: TRUST_COMPONENTS.LOW })
    merchantId = await createMerchant(true)
    inactiveMerchantId = await createMerchant(false)
  })

  beforeEach(() => {
    gateway.reset()
    harness.app.get(PaymentsService).resetCircuitBreaker()
  })

  afterAll(async () => {
    await harness.close()
  })

  /** Merchants have no public endpoint; the application role holds INSERT on them (ADR 0003). */
  async function createMerchant(active: boolean): Promise<string> {
    const id = randomUUID()
    await harness.pool.query(
      `INSERT INTO ledger_schema.merchants (merchant_id, merchant_code, name, category, fee_amount, is_active)
       VALUES ($1, $2, $3, 'RTM', $4, $5)`,
      [id, `RTM-${id.slice(0, 8)}`.toUpperCase(), `RTM Merchant ${id.slice(0, 6)}`, FEE, active],
    )
    return id
  }

  function pay(
    accountId: string,
    options: {
      invoicePrefix?: string
      merchant?: string
      amount?: string
      key?: string
      as?: Session
    } = {},
  ) {
    return authedPost(
      harness,
      options.as ?? alice,
      '/api/v1/payments',
      {
        fromAccountId: accountId,
        merchantId: options.merchant ?? merchantId,
        invoiceReference: `${options.invoicePrefix ?? ''}INV-${randomUUID().slice(0, 8)}`,
        amount: options.amount ?? '50.00',
      },
      options.key === undefined ? {} : { idempotencyKey: options.key },
    )
  }

  async function aliceAccount(): Promise<string> {
    return (await openAliceAccount(harness, alice)).accountId
  }

  async function holds(accountId: string): Promise<readonly HoldRow[]> {
    const result = await harness.pool.query<HoldRow>(
      `SELECT status::text AS status, amount::text AS amount, fee_amount::text AS fee_amount
         FROM ledger_schema.payment_holds WHERE source_account_id = $1 ORDER BY created_at`,
      [accountId],
    )
    return result.rows
  }

  describe('S11 settled payment with P + fee (SR-3.5, DR-2, ADR 0012)', () => {
    it('S11 SR-3.5 settles 50.00 plus a 1.5000 fee: 201 COMPLETED, total 51.5000, balance 1198.5000, one gateway call, payment.completed', async () => {
      const accountId = await aliceAccount()
      const before = await snapshotAccount(harness.pool, accountId, alice.user.userId)

      const res = await pay(accountId)

      expect(res.status).toBe(201)
      const body = responseBody(res)
      expect(body).toMatchObject({
        fromAccountId: accountId,
        merchantId,
        transactionType: 'PAYMENT',
        status: 'COMPLETED',
        amount: '50.0000',
        feeAmount: FEE,
        totalAmount: '51.5000',
        balanceAfter: '1198.5000',
      })
      expect(gateway.calls).toHaveLength(1)
      expect(gateway.calls[0]).toMatchObject({ merchantId })
      expect(await readBalance(harness.pool, accountId)).toBe('1198.5000')
      const hold = single(await holds(accountId), 'payment hold')
      expect(hold).toEqual({ status: 'COMPLETED', amount: '50.0000', fee_amount: FEE })
      const after = await snapshotAccount(harness.pool, accountId, alice.user.userId)
      expect(after.version).toBeGreaterThan(before.version)
      expect(after.idempotencyRows).toBe(before.idempotencyRows + 1)
      await expectOutboxEvent(harness.pool, {
        eventType: PAYMENTS_OUTBOX_EVENT_TYPE.PAYMENT_COMPLETED,
        accountId,
        outcome: 'SUCCESS',
      })
      await expectLedgerConserved(harness.pool, [accountId])
    })

    it('S11 DR-2 posts three balanced legs: DEBIT account 51.5000 = CREDIT MERCHANT_SETTLEMENT 50.0000 + CREDIT FEE_INCOME 1.5000', async () => {
      const accountId = await aliceAccount()

      await pay(accountId).expect(201)

      const payment = single(
        (await ledgerTransactionsFor(harness.pool, accountId)).filter(
          (tx) => tx.transactionType === 'PAYMENT',
        ),
        'payment ledger transaction',
      )
      expect(payment.status).toBe('COMPLETED')
      expect(payment.legs).toHaveLength(3)
      expect(payment.legs).toEqual(
        expect.arrayContaining([
          { side: 'DEBIT', amount: '51.5000', target: accountId },
          { side: 'CREDIT', amount: '50.0000', target: 'MERCHANT_SETTLEMENT' },
          { side: 'CREDIT', amount: FEE, target: 'FEE_INCOME' },
        ]),
      )
    })

    it('S11 ADR 0004 replays a payment for the same idempotency key without a second gateway call or debit', async () => {
      const accountId = await aliceAccount()
      const key = randomUUID()
      const body = {
        fromAccountId: accountId,
        merchantId,
        invoiceReference: 'INV-REPLAY-1',
        amount: '50.00',
      }

      const first = await authedPost(harness, alice, '/api/v1/payments', body, {
        idempotencyKey: key,
      })
      const replay = await authedPost(harness, alice, '/api/v1/payments', body, {
        idempotencyKey: key,
      })

      expect(first.status).toBe(201)
      expect(replay.status).toBe(201)
      expect(replay.headers['idempotent-replayed']).toBe('true')
      expect(replay.body).toEqual(first.body)
      expect(gateway.calls).toHaveLength(1)
      expect(await readBalance(harness.pool, accountId)).toBe('1198.5000')
    })
  })

  describe('S11 affordability counts P + fee (SR-3.5, SR-2.2, SR-2.3, ADR 0007)', () => {
    it('S11 SR-3.5 settles a payment whose P + fee is exactly 1750.00 on a 1250.0000 / L_max 500 account (balance -500.0000), and refuses 1750.01 with ERR_INSUFFICIENT_FUNDS and no hold, side effect or gateway call', async () => {
      const accountId = await aliceAccount()
      const before = await snapshotAccount(harness.pool, accountId, alice.user.userId)

      // 1748.51 + 1.5000 fee = 1750.0100: one cent beyond balance 1250 + overdraft 500.
      const over = await pay(accountId, { amount: '1748.51' })

      expectProblem(over, 422, ErrorCode.ERR_INSUFFICIENT_FUNDS)
      expect(gateway.calls).toHaveLength(0)
      expect(await holds(accountId)).toHaveLength(0)
      await expectNoSideEffects(harness.pool, accountId, alice.user.userId, before)

      // 1748.50 + 1.5000 fee = 1750.0000: exactly the limit.
      const exact = await pay(accountId, { amount: '1748.50' })

      expect(exact.status).toBe(201)
      expect(responseBody(exact)).toMatchObject({
        totalAmount: '1750.0000',
        balanceAfter: '-500.0000',
      })
      expect(gateway.calls).toHaveLength(1)
      expect(await readBalance(harness.pool, accountId)).toBe('-500.0000')
      await expectLedgerConserved(harness.pool, [accountId])
    })

    it('S11 SR-3.5 holds a Savings payment to the 100.0000 floor on P + fee: 398.50 + 1.5000 = 400.00 settles, 398.51 gets ERR_INSUFFICIENT_FUNDS', async () => {
      const bob = await createCustomerSession(harness, {
        tag: 's11_bob_floor',
        trust: TRUST_COMPONENTS.HIGH,
      })
      const { accountId } = await openAccount(harness, bob, 'SAVINGS', '500.00')
      const before = await snapshotAccount(harness.pool, accountId, bob.user.userId)

      const over = await pay(accountId, { amount: '398.51', as: bob })

      expectProblem(over, 422, ErrorCode.ERR_INSUFFICIENT_FUNDS)
      expect(gateway.calls).toHaveLength(0)
      expect(await holds(accountId)).toHaveLength(0)
      await expectNoSideEffects(harness.pool, accountId, bob.user.userId, before)

      const exact = await pay(accountId, { amount: '398.50', as: bob })

      expect(exact.status).toBe(201)
      expect(await readBalance(harness.pool, accountId)).toBe('100.0000')
      await expectLedgerConserved(harness.pool, [accountId])
    })
  })

  describe('S11 invalid merchant, decline and timeout (SR-3.5, UC-07)', () => {
    it.each([
      ['an unknown merchant', () => randomUUID()],
      ['an inactive merchant', () => inactiveMerchantId],
    ])(
      'S11 SR-3.5 rejects %s with 422 ERR_INVALID_MERCHANT before any hold or gateway call',
      async (_label, pickMerchant) => {
        const accountId = await aliceAccount()
        const before = await snapshotAccount(harness.pool, accountId, alice.user.userId)

        const res = await pay(accountId, { merchant: pickMerchant() })

        expectProblem(res, 422, ErrorCode.ERR_INVALID_MERCHANT)
        expect(gateway.calls).toHaveLength(0)
        expect(await holds(accountId)).toHaveLength(0)
        await expectNoSideEffects(harness.pool, accountId, alice.user.userId, before)
      },
    )

    it('S11 SR-3.5 answers a gateway decline with 422 ERR_PAYMENT_DECLINED, releases the hold, leaves 1250.0000 and audits payment.failed', async () => {
      const accountId = await aliceAccount()

      const res = await pay(accountId, { invoicePrefix: GATEWAY_INVOICE_PREFIX.DECLINE })

      expectProblem(res, 422, ErrorCode.ERR_PAYMENT_DECLINED)
      expect(gateway.calls).toHaveLength(1)
      expect(await readBalance(harness.pool, accountId)).toBe('1250.0000')
      expect((await holds(accountId)).map((hold) => hold.status)).toEqual(['FAILED'])
      await expectOutboxEvent(harness.pool, {
        eventType: PAYMENTS_OUTBOX_EVENT_TYPE.PAYMENT_FAILED,
        accountId,
        outcome: 'FAILURE',
        reasonCode: ErrorCode.ERR_PAYMENT_DECLINED,
      })
      await expectLedgerConserved(harness.pool, [accountId])
    })

    it.each([
      ['a timeout', GATEWAY_INVOICE_PREFIX.TIMEOUT],
      ['an upstream 5xx', GATEWAY_INVOICE_PREFIX.UNAVAILABLE],
    ])(
      'S11 SR-3.5 answers %s with 504 ERR_PAYMENT_GATEWAY_TIMEOUT, atomically releases the hold and leaves the balance intact',
      async (_label, invoicePrefix) => {
        const accountId = await aliceAccount()

        const res = await pay(accountId, { invoicePrefix })

        expectProblem(res, 504, ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT)
        expect(await readBalance(harness.pool, accountId)).toBe('1250.0000')
        expect((await holds(accountId)).map((hold) => hold.status)).toEqual(['FAILED'])
        const failed = (await ledgerTransactionsFor(harness.pool, accountId)).filter(
          (tx) => tx.transactionType === 'PAYMENT',
        )
        expect(single(failed, 'failed payment').legs).toHaveLength(0)
        await expectOutboxEvent(harness.pool, {
          eventType: PAYMENTS_OUTBOX_EVENT_TYPE.PAYMENT_FAILED,
          accountId,
          outcome: 'FAILURE',
          reasonCode: ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT,
        })
        await expectLedgerConserved(harness.pool, [accountId])
      },
    )

    it('S11 SR-3.5 rejects an invalid payment amount with 422 ERR_INVALID_AMOUNT before any hold', async () => {
      const accountId = await aliceAccount()

      const res = await pay(accountId, { amount: '0.00' })

      expectProblem(res, 422, ErrorCode.ERR_INVALID_AMOUNT)
      expect(gateway.calls).toHaveLength(0)
      expect(await holds(accountId)).toHaveLength(0)
    })

    it('S11 SR-3.3 refuses paying from another customer account with 403 ERR_FORBIDDEN_RESOURCE', async () => {
      const accountId = await aliceAccount()
      const mallory = await createCustomerSession(harness, {
        tag: 's11_mallory',
        trust: TRUST_COMPONENTS.LOW,
      })

      const res = await authedPost(harness, mallory, '/api/v1/payments', {
        fromAccountId: accountId,
        merchantId,
        invoiceReference: 'INV-IDOR',
        amount: '10.00',
      })

      expectProblem(res, 403, ErrorCode.ERR_FORBIDDEN_RESOURCE)
      expect(gateway.calls).toHaveLength(0)
      expect(stringField(responseBody(res), 'errorCode')).toBe(ErrorCode.ERR_FORBIDDEN_RESOURCE)
    })
  })
})

describe('payment gateway circuit breaker (UR-7, SR-3.5, SRS section 6 safety NFR)', () => {
  const gateway = new GatewayStub()
  let harness: RtmHarness
  let alice: Session
  let merchantId: string

  // The breaker lives in the application instance, so it gets an app of its own.
  beforeAll(async () => {
    harness = await bootApp({ suite: 'payment-breaker', gateway })
    alice = await createCustomerSession(harness, {
      tag: 's11_breaker',
      trust: TRUST_COMPONENTS.LOW,
    })
    merchantId = randomUUID()
    await harness.pool.query(
      `INSERT INTO ledger_schema.merchants (merchant_id, merchant_code, name, category, fee_amount)
       VALUES ($1, $2, 'RTM Breaker Merchant', 'RTM', $3)`,
      [merchantId, `RTM-${merchantId.slice(0, 8)}`.toUpperCase(), FEE],
    )
  })

  afterAll(async () => {
    await harness.close()
  })

  it('S11 SR-3.5 opens after 5 consecutive gateway failures and then fails fast with 504 without calling the gateway or holding funds', async () => {
    const { accountId } = await openAliceAccount(harness, alice)
    const pay = (invoiceReference: string) =>
      authedPost(harness, alice, '/api/v1/payments', {
        fromAccountId: accountId,
        merchantId,
        invoiceReference,
        amount: '10.00',
      })

    const failures = []
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- the failures must be strictly consecutive
      failures.push(await pay(`${GATEWAY_INVOICE_PREFIX.UNAVAILABLE}${attempt}`))
    }
    expect(failures.map((res) => res.status)).toEqual([504, 504, 504, 504, 504])
    expect(gateway.calls).toHaveLength(5)

    const failFast = await pay('INV-HEALTHY-AFTER-OPEN')

    expectProblem(failFast, 504, ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT)
    expect(gateway.calls).toHaveLength(5)
    expect(await readBalance(harness.pool, accountId)).toBe('1250.0000')
    const pending = await harness.pool.query<{ pending: number }>(
      `SELECT count(*)::int AS pending FROM ledger_schema.payment_holds
        WHERE source_account_id = $1 AND status = 'PENDING_SETTLEMENT'`,
      [accountId],
    )
    expect(pending.rows[0]?.pending).toBe(0)
    await expectLedgerConserved(harness.pool, [accountId])
  })
})
