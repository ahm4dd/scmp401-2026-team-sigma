import { describe, expect, it, vi } from 'vitest'

import { PaymentGatewayError } from '@/modules/payments/application/ports/payment-gateway.port.js'
import { PaymentsService } from '@/modules/payments/application/services/payments.service.js'
import { PaymentCircuitBreaker } from '@/modules/payments/domain/policies/payment-circuit-breaker.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { AccountPaymentPort } from '@/modules/accounts/application/ports/account-payment.port.js'
import type { RecoveryCooldownPort } from '@/modules/auth/application/ports/recovery-cooldown.port.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type { PaymentGatewayPort } from '@/modules/payments/application/ports/payment-gateway.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

const ACTOR_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_USER = '99999999-9999-4999-8999-999999999999'
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222'
const MERCHANT_ID = '33333333-3333-4333-8333-333333333333'
const IDEMP_KEY = '44444444-4444-4444-8444-444444444444'
const TX = Object.freeze({}) as TransactionContext

function createHarness(
  overrides: {
    readonly accountPaymentPort?: Partial<AccountPaymentPort>
    readonly paymentGateway?: Partial<PaymentGatewayPort>
    readonly circuitBreaker?: PaymentCircuitBreaker
  } = {},
) {
  let idSeq = 0
  const idGenerator = {
    nextId: vi.fn(() => `aaaaaaaa-aaaa-4aaa-8aaa-${String(++idSeq).padStart(12, '0')}`),
  }
  const clock = {
    now: vi.fn(() => new Date('2026-12-12T10:00:00.000Z')),
  }
  const accountPaymentPort = {
    executeInTransaction: vi.fn(async (work) => work(TX)),
    findIdempotencyOutsideTx: vi.fn().mockResolvedValue(null),
    checkIdempotencyAndInFlightInTx: vi.fn().mockResolvedValue(null),
    getEffectiveOverdraftLimit: vi.fn().mockResolvedValue(undefined),
    lockSourceAccountForPayment: vi.fn().mockResolvedValue({
      accountId: ACCOUNT_ID,
      userId: ACTOR_ID,
      accountType: 'CURRENT',
      status: 'ACTIVE',
      balance: Money.fromDb('1000.0000'),
      overdraftLimit: Money.fromDb('100.0000'),
      minBalanceFloor: Money.zero(),
      version: 1,
    }),
    findMerchantById: vi.fn().mockResolvedValue({
      merchantId: MERCHANT_ID,
      merchantCode: 'TELECOM-FIBER-01',
      name: 'Sigma Fiber',
      category: 'TELECOM',
      feeAmount: Money.fromDb('1.5000'),
      currency: 'USD',
      active: true,
    }),
    getPaymentCapacityInputsInTx: vi.fn().mockResolvedValue({
      existingPendingHolds: Money.zero(),
      dailyOutboundTotalUtc: Money.zero(),
    }),
    createPendingPaymentHold: vi.fn().mockResolvedValue(undefined),
    applySettledPayment: vi.fn().mockResolvedValue(undefined),
    releaseFailedPaymentHold: vi.fn().mockResolvedValue(undefined),
    listMerchants: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    findPaymentById: vi.fn().mockResolvedValue(null),
    recordStandaloneAudit: vi.fn().mockResolvedValue(undefined),
    ...overrides.accountPaymentPort,
  } as unknown as AccountPaymentPort

  const paymentGateway = {
    authorizeAndSettle: vi.fn().mockResolvedValue({
      status: 'SETTLED',
      gatewayReference: 'gw_ok_001',
    }),
    ...overrides.paymentGateway,
  } as unknown as PaymentGatewayPort

  const outboxWriter = {
    append: vi.fn().mockResolvedValue(undefined),
  } as unknown as OutboxWriterPort

  const recoveryCooldownPort = {
    getCooldownStatus: vi.fn().mockResolvedValue({
      active: false,
      cooldownUntil: null,
      dailyOutboundCap: '200.0000',
    }),
  } as unknown as RecoveryCooldownPort

  const service = new PaymentsService(
    accountPaymentPort,
    paymentGateway,
    outboxWriter,
    recoveryCooldownPort,
    clock,
    idGenerator,
    overrides.circuitBreaker,
  )

  return { service, accountPaymentPort, paymentGateway, outboxWriter }
}

const VALID_CMD = {
  actorId: ACTOR_ID,
  actorRole: Role.CUSTOMER,
  requestId: 'req_pay_001',
  fromAccountId: ACCOUNT_ID,
  merchantId: MERCHANT_ID,
  invoiceReference: 'INV-881',
  amount: '100.00',
  idempotency: {
    userId: ACTOR_ID,
    method: 'POST',
    path: '/api/v1/payments',
    idempotencyKey: IDEMP_KEY,
    requestHash: 'req_hash_1',
  },
}

describe('payments service 3-phase saga (SR-3.5, SRS §6)', () => {
  it('completes 3-phase SETTLED payment, applies fee & saves outbox + idempotency in TX 2', async () => {
    const { service, accountPaymentPort, outboxWriter } = createHarness()

    const result = await service.createPayment(VALID_CMD)

    expect(result).toEqual({
      replayed: false,
      body: expect.objectContaining({
        status: 'COMPLETED',
        amount: '100.0000',
        feeAmount: '1.5000',
        totalAmount: '101.5000',
        balanceAfter: '898.5000',
      }),
    })
    expect(accountPaymentPort.createPendingPaymentHold).toHaveBeenCalledTimes(1)
    expect(accountPaymentPort.applySettledPayment).toHaveBeenCalledTimes(1)
    expect(outboxWriter.append).toHaveBeenCalledTimes(1)
  })

  it('releases hold atomically on DECLINED without tripping circuit breaker', async () => {
    const breaker = new PaymentCircuitBreaker({ failureThreshold: 5, resetTimeoutMs: 30_000 })
    const { service, accountPaymentPort, outboxWriter } = createHarness({
      circuitBreaker: breaker,
      paymentGateway: {
        authorizeAndSettle: vi.fn().mockResolvedValue({
          status: 'DECLINED',
          declineCode: 'CARD_EXPIRED',
        }),
      },
    })

    await expect(service.createPayment(VALID_CMD)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_PAYMENT_DECLINED }),
    )
    expect(accountPaymentPort.releaseFailedPaymentHold).toHaveBeenCalledTimes(1)
    expect(accountPaymentPort.applySettledPayment).not.toHaveBeenCalled()
    expect(outboxWriter.append).toHaveBeenCalledTimes(1)
    expect(breaker.getSnapshot().consecutiveFailures).toBe(0)
    expect(breaker.getSnapshot().state).toBe('CLOSED')
  })

  it('opens circuit breaker after 5 consecutive timeouts and fast-fails the 6th without calling gateway or placing hold', async () => {
    const breaker = new PaymentCircuitBreaker({ failureThreshold: 5, resetTimeoutMs: 30_000 })
    const authorizeAndSettle = vi.fn().mockRejectedValue(PaymentGatewayError.timeout(5000))
    const { service, accountPaymentPort } = createHarness({
      circuitBreaker: breaker,
      paymentGateway: { authorizeAndSettle },
    })

    for (let i = 0; i < 5; i++) {
      await expect(service.createPayment(VALID_CMD)).rejects.toThrowError(
        expect.objectContaining({ code: ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT }),
      )
    }

    expect(authorizeAndSettle).toHaveBeenCalledTimes(5)
    expect(breaker.getSnapshot().state).toBe('OPEN')

    await expect(service.createPayment(VALID_CMD)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT }),
    )
    // Gateway NOT invoked on 6th call and no new hold created
    expect(authorizeAndSettle).toHaveBeenCalledTimes(5)
    expect(accountPaymentPort.createPendingPaymentHold).toHaveBeenCalledTimes(5)
    expect(accountPaymentPort.recordStandaloneAudit).toHaveBeenCalledTimes(1)
    expect(accountPaymentPort.recordStandaloneAudit).toHaveBeenCalledWith([
      expect.objectContaining({
        aggregateId: expect.any(String),
        audit: expect.objectContaining({
          accountId: null,
          resourceType: null,
          resourceId: null,
          reasonCode: ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT,
        }),
        data: expect.objectContaining({
          paymentId: null,
          fromAccountId: null,
        }),
      }),
    ])
  })

  it('enforces CUSTOMER ownership on GET /payments/:paymentId and audits 403', async () => {
    const { service, accountPaymentPort } = createHarness({
      accountPaymentPort: {
        findPaymentById: vi.fn().mockResolvedValue({
          paymentId: '55555555-5555-4555-8555-555555555555',
          transactionId: '66666666-6666-4666-8666-666666666666',
          fromAccountId: ACCOUNT_ID,
          sourceUserId: OTHER_USER,
          merchantId: MERCHANT_ID,
          merchantName: 'Sigma Fiber',
          invoiceReference: 'INV-1',
          transactionType: 'PAYMENT',
          status: 'COMPLETED',
          amount: Money.fromDb('50.0000'),
          feeAmount: Money.zero(),
          totalAmount: Money.fromDb('50.0000'),
          currency: 'USD',
          balanceAfter: Money.fromDb('450.0000'),
          amlFlagged: false,
          createdAt: new Date('2026-12-12T10:00:00.000Z'),
          settledAt: new Date('2026-12-12T10:00:00.000Z'),
        }),
      },
    })

    await expect(
      service.getPaymentById({
        paymentId: '55555555-5555-4555-8555-555555555555',
        actorId: ACTOR_ID,
        actorRole: Role.CUSTOMER,
        requestId: 'req_get_01',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }))

    expect(accountPaymentPort.recordStandaloneAudit).toHaveBeenCalledTimes(1)

    const staffView = await service.getPaymentById({
      paymentId: '55555555-5555-4555-8555-555555555555',
      actorId: ACTOR_ID,
      actorRole: Role.BANK_STAFF,
      requestId: 'req_get_02',
    })
    expect(staffView.balanceAfter).toBe('450.0000')
  })

  it('lists merchants with hasMore computation, reads/resets circuit breaker, and enforces 404/200 on getPaymentById', async () => {
    const breaker = new PaymentCircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 10_000 })
    breaker.recordInfraFailure(new Date('2026-12-12T10:00:00.000Z'))

    const { service } = createHarness({
      circuitBreaker: breaker,
      accountPaymentPort: {
        listMerchants: vi.fn().mockResolvedValue({
          items: [
            {
              merchantId: MERCHANT_ID,
              merchantCode: 'TELECOM-FIBER-01',
              name: 'Sigma Fiber',
              category: 'TELECOM',
              feeAmount: Money.fromDb('1.5000'),
              currency: 'USD',
              active: true,
            },
          ],
          total: 2,
        }),
        findPaymentById: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            paymentId: '55555555-5555-4555-8555-555555555555',
            transactionId: '66666666-6666-4666-8666-666666666666',
            fromAccountId: ACCOUNT_ID,
            sourceUserId: ACTOR_ID,
            merchantId: MERCHANT_ID,
            merchantName: 'Sigma Fiber',
            invoiceReference: 'INV-1',
            transactionType: 'PAYMENT',
            status: 'FAILED',
            amount: Money.fromDb('50.0000'),
            feeAmount: Money.zero(),
            totalAmount: Money.fromDb('50.0000'),
            currency: 'USD',
            balanceAfter: null,
            amlFlagged: false,
            createdAt: new Date('2026-12-12T10:00:00.000Z'),
            settledAt: null,
          }),
      },
    })

    expect(service.getCircuitBreakerSnapshot().state).toBe('OPEN')
    service.resetCircuitBreaker()
    expect(service.getCircuitBreakerSnapshot().state).toBe('CLOSED')

    const listed = await service.listMerchants({ page: 1, pageSize: 1, activeOnly: true })
    expect(listed.hasMore).toBe(true)
    expect(listed.data[0]?.feeAmount).toBe('1.5000')

    await expect(
      service.getPaymentById({
        paymentId: '55555555-5555-4555-8555-555555555555',
        actorId: ACTOR_ID,
        actorRole: Role.CUSTOMER,
        requestId: 'req_missing',
      }),
    ).rejects.toThrowError(expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }))

    const ownView = await service.getPaymentById({
      paymentId: '55555555-5555-4555-8555-555555555555',
      actorId: ACTOR_ID,
      actorRole: Role.CUSTOMER,
      requestId: 'req_own',
    })
    expect(ownView.status).toBe('FAILED')
    expect(ownView.balanceAfter).toBeNull()
  })

  it('replays pre-tx and in-tx idempotent payments without calling gateway, and audits pre-hold/mid-flight failures', async () => {
    const preReplayGateway = vi.fn()
    const preReplayHarness = createHarness({
      accountPaymentPort: {
        findIdempotencyOutsideTx: vi.fn().mockResolvedValue({
          responseStatus: 201,
          responseBody: { paymentId: 'pre_replayed' },
        }),
      },
      paymentGateway: { authorizeAndSettle: preReplayGateway },
    })
    await expect(preReplayHarness.service.createPayment(VALID_CMD)).resolves.toEqual({
      replayed: true,
      status: 201,
      body: { paymentId: 'pre_replayed' },
    })
    expect(preReplayGateway).not.toHaveBeenCalled()

    const txReplayGateway = vi.fn()
    const txReplayHarness = createHarness({
      accountPaymentPort: {
        checkIdempotencyAndInFlightInTx: vi.fn().mockResolvedValue({
          responseStatus: 201,
          responseBody: { paymentId: 'tx_replayed' },
        }),
      },
      paymentGateway: { authorizeAndSettle: txReplayGateway },
    })
    await expect(txReplayHarness.service.createPayment(VALID_CMD)).resolves.toEqual({
      replayed: true,
      status: 201,
      body: { paymentId: 'tx_replayed' },
    })
    expect(txReplayGateway).not.toHaveBeenCalled()

    // TX 1 not found & forbidden ownership audit
    const notFoundHarness = createHarness({
      accountPaymentPort: {
        lockSourceAccountForPayment: vi.fn().mockResolvedValue(null),
      },
    })
    await expect(notFoundHarness.service.createPayment(VALID_CMD)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_NOT_FOUND }),
    )
    expect(notFoundHarness.accountPaymentPort.recordStandaloneAudit).not.toHaveBeenCalled()

    const forbiddenHarness = createHarness({
      accountPaymentPort: {
        lockSourceAccountForPayment: vi.fn().mockResolvedValue({
          accountId: ACCOUNT_ID,
          userId: OTHER_USER,
          accountType: 'CURRENT',
          status: 'ACTIVE',
          balance: Money.fromDb('1000.0000'),
          overdraftLimit: Money.zero(),
          minBalanceFloor: Money.zero(),
          version: 1,
        }),
        recordStandaloneAudit: vi.fn().mockRejectedValue(new Error('audit down')),
      },
    })
    await expect(forbiddenHarness.service.createPayment(VALID_CMD)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_FORBIDDEN_RESOURCE }),
    )
    expect(forbiddenHarness.accountPaymentPort.recordStandaloneAudit).toHaveBeenCalledTimes(1)

    // Pre-hold insufficient funds writes standalone failure audit with paymentId=null and verified accountId
    const insufficientHarness = createHarness({
      accountPaymentPort: {
        lockSourceAccountForPayment: vi.fn().mockResolvedValue({
          accountId: ACCOUNT_ID,
          userId: ACTOR_ID,
          accountType: 'CURRENT',
          status: 'ACTIVE',
          balance: Money.fromDb('10.0000'),
          overdraftLimit: Money.zero(),
          minBalanceFloor: Money.zero(),
          version: 1,
        }),
      },
    })
    await expect(insufficientHarness.service.createPayment(VALID_CMD)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INSUFFICIENT_FUNDS }),
    )
    expect(insufficientHarness.accountPaymentPort.recordStandaloneAudit).toHaveBeenCalledWith([
      expect.objectContaining({
        aggregateType: 'account',
        aggregateId: ACCOUNT_ID,
        audit: expect.objectContaining({
          accountId: ACCOUNT_ID,
          resourceType: 'account',
          resourceId: ACCOUNT_ID,
          reasonCode: ErrorCode.ERR_INSUFFICIENT_FUNDS,
        }),
        data: expect.objectContaining({
          paymentId: null,
          fromAccountId: ACCOUNT_ID,
        }),
      }),
    ])

    // Mid-flight account freeze during gateway SETTLED -> forced-post settlement completes cleanly (ADR 0007)
    const frozenMidFlightHarness = createHarness({
      accountPaymentPort: {
        lockSourceAccountForPayment: vi
          .fn()
          .mockResolvedValueOnce({
            accountId: ACCOUNT_ID,
            userId: ACTOR_ID,
            accountType: 'CURRENT',
            status: 'ACTIVE',
            balance: Money.fromDb('1000.0000'),
            overdraftLimit: Money.zero(),
            minBalanceFloor: Money.zero(),
            version: 1,
          })
          .mockResolvedValueOnce({
            accountId: ACCOUNT_ID,
            userId: ACTOR_ID,
            accountType: 'CURRENT',
            status: 'FROZEN',
            balance: Money.fromDb('1000.0000'),
            overdraftLimit: Money.zero(),
            minBalanceFloor: Money.zero(),
            version: 2,
          }),
      },
    })
    await expect(frozenMidFlightHarness.service.createPayment(VALID_CMD)).resolves.toEqual({
      replayed: false,
      body: expect.objectContaining({
        status: 'COMPLETED',
        totalAmount: '101.5000',
        balanceAfter: '898.5000',
      }),
    })
    expect(frozenMidFlightHarness.accountPaymentPort.applySettledPayment).toHaveBeenCalledTimes(1)
    expect(
      frozenMidFlightHarness.accountPaymentPort.releaseFailedPaymentHold,
    ).not.toHaveBeenCalled()

    // Defensive CLOSED account state during Phase 3A -> throws ERR_TX_ROLLBACK without marking hold FAILED
    const closedMidFlightHarness = createHarness({
      accountPaymentPort: {
        lockSourceAccountForPayment: vi
          .fn()
          .mockResolvedValueOnce({
            accountId: ACCOUNT_ID,
            userId: ACTOR_ID,
            accountType: 'CURRENT',
            status: 'ACTIVE',
            balance: Money.fromDb('1000.0000'),
            overdraftLimit: Money.zero(),
            minBalanceFloor: Money.zero(),
            version: 1,
          })
          .mockResolvedValueOnce({
            accountId: ACCOUNT_ID,
            userId: ACTOR_ID,
            accountType: 'CURRENT',
            status: 'CLOSED',
            balance: Money.fromDb('1000.0000'),
            overdraftLimit: Money.zero(),
            minBalanceFloor: Money.zero(),
            version: 2,
          }),
      },
    })
    await expect(closedMidFlightHarness.service.createPayment(VALID_CMD)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_TX_ROLLBACK }),
    )
    expect(
      closedMidFlightHarness.accountPaymentPort.releaseFailedPaymentHold,
    ).not.toHaveBeenCalled()

    // >= $10,000 payment emits both payment.completed and aml.flagged outbox events
    const amlHarness = createHarness({
      accountPaymentPort: {
        lockSourceAccountForPayment: vi.fn().mockResolvedValue({
          accountId: ACCOUNT_ID,
          userId: ACTOR_ID,
          accountType: 'CURRENT',
          status: 'ACTIVE',
          balance: Money.fromDb('20000.0000'),
          overdraftLimit: Money.zero(),
          minBalanceFloor: Money.zero(),
          version: 1,
        }),
      },
    })
    const amlResult = await amlHarness.service.createPayment({
      ...VALID_CMD,
      amount: '10000.00',
    })
    expect(amlResult).toMatchObject({ replayed: false, body: { amlFlagged: true } })
    expect(amlHarness.outboxWriter.append).toHaveBeenCalledWith(
      TX,
      expect.arrayContaining([
        expect.objectContaining({ eventType: 'payment.completed' }),
        expect.objectContaining({ eventType: 'aml.flagged' }),
      ]),
    )
  })

  it('releases HALF_OPEN circuit probe slot when Phase 1 rejects or replays, and handles non-Error gateway throws', async () => {
    let nowMs = new Date('2026-12-12T10:00:00.000Z').getTime()
    const clock = { now: () => new Date(nowMs) }
    const breaker = new PaymentCircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 30_000 })

    // 1. Non-Error throw from gateway still records infra failure and opens circuit
    const nonErrorGateway = vi.fn().mockRejectedValueOnce('raw string outage').mockResolvedValue({
      status: 'SETTLED',
      gatewayReference: 'gw_recovered',
    })
    const { accountPaymentPort, outboxWriter } = createHarness({
      circuitBreaker: breaker,
      paymentGateway: { authorizeAndSettle: nonErrorGateway },
    })

    const recoveryCooldownPort: RecoveryCooldownPort = {
      getCooldownStatus: vi.fn().mockResolvedValue({
        active: false,
        cooldownUntil: null,
        dailyOutboundCap: '200.0000',
      }),
    }
    let seq = 0
    const service = new PaymentsService(
      accountPaymentPort,
      { authorizeAndSettle: nonErrorGateway },
      outboxWriter,
      recoveryCooldownPort,
      clock,
      { nextId: () => `bbbbbbbb-bbbb-4bbb-8bbb-${String(++seq).padStart(12, '0')}` },
      breaker,
    )

    await expect(service.createPayment(VALID_CMD)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT }),
    )
    expect(breaker.getSnapshot().state).toBe('OPEN')

    // 2. Advance clock past resetTimeoutMs -> HALF_OPEN probe fails Phase 1 (ERR_INSUFFICIENT_FUNDS)
    nowMs += 30_000
    vi.mocked(accountPaymentPort.lockSourceAccountForPayment).mockResolvedValueOnce({
      accountId: ACCOUNT_ID,
      userId: ACTOR_ID,
      accountType: 'CURRENT',
      status: 'ACTIVE',
      balance: Money.fromDb('1.0000'),
      overdraftLimit: Money.zero(),
      minBalanceFloor: Money.zero(),
      version: 1,
    })
    await expect(service.createPayment(VALID_CMD)).rejects.toThrowError(
      expect.objectContaining({ code: ErrorCode.ERR_INSUFFICIENT_FUNDS }),
    )
    expect(breaker.getSnapshot().state).toBe('HALF_OPEN')

    // 3. Another HALF_OPEN probe returns in-tx idempotency replay -> still releases probe slot
    vi.mocked(accountPaymentPort.checkIdempotencyAndInFlightInTx).mockResolvedValueOnce({
      replayed: true,
      responseStatus: 201,
      responseBody: { paymentId: 'tx_replay_probe' },
    })
    await expect(service.createPayment(VALID_CMD)).resolves.toMatchObject({
      replayed: true,
      status: 201,
    })

    // 4. Subsequent valid payment IS admitted to gateway and closes the circuit!
    const recovered = await service.createPayment(VALID_CMD)
    expect(recovered).toMatchObject({ replayed: false, body: { status: 'COMPLETED' } })
    expect(breaker.getSnapshot().state).toBe('CLOSED')
    expect(nonErrorGateway).toHaveBeenCalledTimes(2)
  })
})
