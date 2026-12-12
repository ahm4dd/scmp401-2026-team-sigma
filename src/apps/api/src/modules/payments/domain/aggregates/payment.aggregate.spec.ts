import { describe, expect, it } from 'vitest'

import { PaymentAggregate } from '@/modules/payments/domain/aggregates/payment.aggregate.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

const ACTOR_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999'
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222'
const MERCHANT_ID = '33333333-3333-4333-8333-333333333333'
const PAYMENT_ID = '44444444-4444-4444-8444-444444444444'
const TX_ID = '55555555-5555-4555-8555-555555555555'
const EVENT_ID = '66666666-6666-4666-8666-666666666666'
const NOW = new Date('2026-12-12T10:00:00.000Z')

function currentAccount(
  overrides: Partial<Parameters<typeof PaymentAggregate.placeHold>[0]['account']> = {},
) {
  return {
    accountId: ACCOUNT_ID,
    userId: ACTOR_ID,
    accountType: 'CURRENT' as const,
    status: 'ACTIVE' as const,
    balance: Money.fromDb('500.0000'),
    overdraftLimit: Money.fromDb('100.0000'),
    minBalanceFloor: Money.zero(),
    ...overrides,
  }
}

function activeMerchant(fee = '1.5000', active = true) {
  return {
    merchantId: MERCHANT_ID,
    name: 'Sigma Fiber Telecom',
    feeAmount: Money.fromDb(fee),
    active,
  }
}

describe('payment aggregate domain invariants (UR-7, SR-3.5, DR-1..3)', () => {
  it('computes P + Fee with Money precision and marks >= $10,000.00 as AML flagged', () => {
    const payment = PaymentAggregate.placeHold({
      paymentId: PAYMENT_ID,
      transactionId: TX_ID,
      eventId: EVENT_ID,
      actorUserId: ACTOR_ID,
      account: currentAccount({ balance: Money.fromDb('12000.0000') }),
      merchant: activeMerchant('1.5000'),
      invoiceReference: 'INV-2026-001',
      amount: Money.fromDb('9998.5000'),
      existingPendingHolds: Money.zero(),
      dailyOutboundTotalUtc: Money.zero(),
      inRecoveryCooldown: false,
      occurredAt: NOW,
    })

    expect(payment.amount.toDb()).toBe('9998.5000')
    expect(payment.feeAmount.toDb()).toBe('1.5000')
    expect(payment.totalAmount.toDb()).toBe('10000.0000')
    expect(payment.amlFlagged).toBe(true)
    expect(payment.status).toBe('PENDING_SETTLEMENT')

    payment.settle({
      eventId: '77777777-7777-4777-8777-777777777777',
      gatewayReference: 'gw_ref_001',
      balanceAfter: Money.fromDb('2000.0000'),
      settledAt: NOW,
    })

    expect(payment.status).toBe('COMPLETED')
    expect(payment.balanceAfter?.toDb()).toBe('2000.0000')
    expect(payment.getDomainEvents()).toHaveLength(2)
  })

  it('enforces ownership, ACTIVE status, and active merchant', () => {
    expect(() =>
      PaymentAggregate.placeHold({
        paymentId: PAYMENT_ID,
        transactionId: TX_ID,
        eventId: EVENT_ID,
        actorUserId: OTHER_USER_ID,
        account: currentAccount(),
        merchant: activeMerchant(),
        invoiceReference: 'INV-1',
        amount: Money.fromDb('50.0000'),
        existingPendingHolds: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }))

    expect(() =>
      PaymentAggregate.placeHold({
        paymentId: PAYMENT_ID,
        transactionId: TX_ID,
        eventId: EVENT_ID,
        actorUserId: ACTOR_ID,
        account: currentAccount({ status: 'FROZEN' }),
        merchant: activeMerchant(),
        invoiceReference: 'INV-1',
        amount: Money.fromDb('50.0000'),
        existingPendingHolds: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_ACCOUNT_STATE_INVALID }))

    expect(() =>
      PaymentAggregate.placeHold({
        paymentId: PAYMENT_ID,
        transactionId: TX_ID,
        eventId: EVENT_ID,
        actorUserId: ACTOR_ID,
        account: currentAccount(),
        merchant: activeMerchant('0.0000', false),
        invoiceReference: 'INV-1',
        amount: Money.fromDb('50.0000'),
        existingPendingHolds: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_MERCHANT }))
  })

  it('accounts for pending holds, risk overdraft suspension, Savings floor, and cooldown $200/day cap', () => {
    // 500 balance + 100 overdraft - 50 existing holds = 550 capacity; P+Fee = 550.50 exceeds by 0.50
    expect(() =>
      PaymentAggregate.placeHold({
        paymentId: PAYMENT_ID,
        transactionId: TX_ID,
        eventId: EVENT_ID,
        actorUserId: ACTOR_ID,
        account: currentAccount(),
        merchant: activeMerchant('1.5000'),
        invoiceReference: 'INV-HOLD-CAP',
        amount: Money.fromDb('549.0000'),
        existingPendingHolds: Money.fromDb('50.0000'),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INSUFFICIENT_FUNDS }))

    // Risk suspension caps overdraft at 0.0000 -> 500.50 exceeds 500.00
    expect(() =>
      PaymentAggregate.placeHold({
        paymentId: PAYMENT_ID,
        transactionId: TX_ID,
        eventId: EVENT_ID,
        actorUserId: ACTOR_ID,
        account: currentAccount(),
        merchant: activeMerchant('0.5000'),
        invoiceReference: 'INV-RISK',
        amount: Money.fromDb('500.0000'),
        existingPendingHolds: Money.zero(),
        riskCurrentOverdraftLimit: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INSUFFICIENT_FUNDS }))

    // Savings $100 floor
    expect(() =>
      PaymentAggregate.placeHold({
        paymentId: PAYMENT_ID,
        transactionId: TX_ID,
        eventId: EVENT_ID,
        actorUserId: ACTOR_ID,
        account: currentAccount({
          accountType: 'SAVINGS',
          balance: Money.fromDb('200.0000'),
          overdraftLimit: Money.zero(),
          minBalanceFloor: Money.fromDb('100.0000'),
        }),
        merchant: activeMerchant('0.0000'),
        invoiceReference: 'INV-SAVINGS',
        amount: Money.fromDb('100.0100'),
        existingPendingHolds: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INSUFFICIENT_FUNDS }))

    // Recovery cooldown $200/day combined outbound limit
    expect(() =>
      PaymentAggregate.placeHold({
        paymentId: PAYMENT_ID,
        transactionId: TX_ID,
        eventId: EVENT_ID,
        actorUserId: ACTOR_ID,
        account: currentAccount(),
        merchant: activeMerchant('0.0000'),
        invoiceReference: 'INV-COOLDOWN',
        amount: Money.fromDb('50.0100'),
        existingPendingHolds: Money.zero(),
        dailyOutboundTotalUtc: Money.fromDb('150.0000'),
        inRecoveryCooldown: true,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT }))
  })

  it('prevents double transition once settled or failed', () => {
    const payment = PaymentAggregate.placeHold({
      paymentId: PAYMENT_ID,
      transactionId: TX_ID,
      eventId: EVENT_ID,
      actorUserId: ACTOR_ID,
      account: currentAccount(),
      merchant: activeMerchant('0.0000'),
      invoiceReference: 'INV-ONCE',
      amount: Money.fromDb('25.0000'),
      existingPendingHolds: Money.zero(),
      dailyOutboundTotalUtc: Money.zero(),
      inRecoveryCooldown: false,
      occurredAt: NOW,
    })

    payment.fail({
      eventId: '77777777-7777-4777-8777-777777777778',
      reasonCode: ErrorCode.ERR_PAYMENT_DECLINED,
      failedAt: NOW,
    })

    expect(payment.status).toBe('FAILED')
    expect(() =>
      payment.settle({
        eventId: '77777777-7777-4777-8777-777777777779',
        gatewayReference: 'gw_late',
        balanceAfter: Money.fromDb('475.0000'),
        settledAt: NOW,
      }),
    ).toThrow(RangeError)

    expect(() =>
      payment.fail({
        eventId: '77777777-7777-4777-8777-777777777780',
        reasonCode: ErrorCode.ERR_PAYMENT_DECLINED,
        failedAt: NOW,
      }),
    ).toThrow(RangeError)
  })

  it('validates reconstitute, blank references/amounts, null merchant, and caps overdraft cleanly', () => {
    const reconstituted = PaymentAggregate.reconstitute({
      paymentId: PAYMENT_ID,
      transactionId: TX_ID,
      fromAccountId: ACCOUNT_ID,
      merchantId: MERCHANT_ID,
      merchantName: 'Sigma Fiber Telecom',
      invoiceReference: 'INV-REC-1',
      amount: Money.fromDb('40.0000'),
      feeAmount: Money.fromDb('1.2500'),
      status: 'COMPLETED',
      amlFlagged: false,
      balanceAfter: Money.fromDb('458.7500'),
      gatewayReference: 'gw_rec_1',
      createdAt: NOW,
      settledAt: NOW,
    })

    expect(reconstituted.paymentId).toBe(PAYMENT_ID)
    expect(reconstituted.transactionId).toBe(TX_ID)
    expect(reconstituted.fromAccountId).toBe(ACCOUNT_ID)
    expect(reconstituted.merchantId).toBe(MERCHANT_ID)
    expect(reconstituted.merchantName).toBe('Sigma Fiber Telecom')
    expect(reconstituted.invoiceReference).toBe('INV-REC-1')
    expect(reconstituted.currency).toBe('USD')
    expect(reconstituted.gatewayReference).toBe('gw_rec_1')
    expect(reconstituted.createdAt).toBe(NOW)
    expect(reconstituted.settledAt).toBe(NOW)
    expect(reconstituted.totalAmount.toDb()).toBe('41.2500')

    expect(() =>
      PaymentAggregate.reconstitute({
        paymentId: PAYMENT_ID,
        transactionId: TX_ID,
        fromAccountId: ACCOUNT_ID,
        merchantId: MERCHANT_ID,
        merchantName: 'Sigma Fiber Telecom',
        invoiceReference: 'INV-NEG',
        amount: Money.fromDb('40.0000'),
        feeAmount: Money.fromDb('-1.0000'),
        status: 'FAILED',
        amlFlagged: false,
        balanceAfter: null,
        gatewayReference: null,
        createdAt: NOW,
        settledAt: null,
      }),
    ).toThrow(RangeError)

    expect(() =>
      PaymentAggregate.placeHold({
        paymentId: PAYMENT_ID,
        transactionId: TX_ID,
        eventId: EVENT_ID,
        actorUserId: ACTOR_ID,
        account: currentAccount(),
        merchant: activeMerchant(),
        invoiceReference: 'INV-ZERO',
        amount: Money.zero(),
        existingPendingHolds: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_AMOUNT }))

    expect(() =>
      PaymentAggregate.placeHold({
        paymentId: PAYMENT_ID,
        transactionId: TX_ID,
        eventId: EVENT_ID,
        actorUserId: ACTOR_ID,
        account: currentAccount(),
        merchant: activeMerchant(),
        invoiceReference: '   ',
        amount: Money.fromDb('10.0000'),
        existingPendingHolds: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        occurredAt: NOW,
      }),
    ).toThrow(RangeError)

    expect(() =>
      PaymentAggregate.placeHold({
        paymentId: PAYMENT_ID,
        transactionId: TX_ID,
        eventId: EVENT_ID,
        actorUserId: ACTOR_ID,
        account: currentAccount(),
        merchant: null,
        invoiceReference: 'INV-NOMERCH',
        amount: Money.fromDb('10.0000'),
        existingPendingHolds: Money.zero(),
        dailyOutboundTotalUtc: Money.zero(),
        inRecoveryCooldown: false,
        occurredAt: NOW,
      }),
    ).toThrowError(expect.objectContaining({ code: ErrorCode.ERR_INVALID_MERCHANT }))

    // Blank gatewayReference on settle throws RangeError; riskCurrentOverdraftLimit > account.overdraftLimit clamps to account limit
    const pending = PaymentAggregate.placeHold({
      paymentId: PAYMENT_ID,
      transactionId: TX_ID,
      eventId: EVENT_ID,
      actorUserId: ACTOR_ID,
      account: currentAccount({
        balance: Money.fromDb('500.0000'),
        overdraftLimit: Money.fromDb('100.0000'),
      }),
      merchant: activeMerchant('0.0000'),
      invoiceReference: 'INV-CAP',
      amount: Money.fromDb('600.0000'),
      existingPendingHolds: Money.zero(),
      riskCurrentOverdraftLimit: Money.fromDb('500.0000'),
      dailyOutboundTotalUtc: Money.zero(),
      inRecoveryCooldown: false,
      occurredAt: NOW,
    })

    expect(() =>
      pending.settle({
        eventId: '77777777-7777-4777-8777-777777777781',
        gatewayReference: '   ',
        balanceAfter: Money.fromDb('-100.0000'),
        settledAt: NOW,
      }),
    ).toThrow(RangeError)
  })
})
