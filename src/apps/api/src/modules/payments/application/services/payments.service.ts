import { Inject, Injectable } from '@nestjs/common'

import { ACCOUNT_PAYMENT_PORT_TOKEN } from '@/modules/accounts/application/ports/account-payment.port.js'
import { RECOVERY_COOLDOWN_PORT_TOKEN } from '@/modules/auth/application/ports/recovery-cooldown.port.js'
import { OUTBOX_WRITER_PORT_TOKEN } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import { PAYMENT_GATEWAY_PORT_TOKEN } from '@/modules/payments/application/ports/payment-gateway.port.js'
import {
  toPaymentFailureAuditMessage,
  toPaymentForbiddenAuditMessage,
  toPaymentSettledOutboxMessages,
} from '@/modules/payments/application/services/payments-outbox.mapper.js'
import { PaymentAggregate } from '@/modules/payments/domain/aggregates/payment.aggregate.js'
import { PaymentCircuitBreaker } from '@/modules/payments/domain/policies/payment-circuit-breaker.js'
import { CLOCK_PORT_TOKEN } from '@/shared-kernel/application/ports/clock.port.js'
import { ID_GENERATOR_PORT_TOKEN } from '@/shared-kernel/application/ports/id-generator.port.js'
import { Role } from '@/shared-kernel/domain/enums/role.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type {
  AccountPaymentPort,
  PaymentIdempotencyContext,
  PaymentMerchantPortSnapshot,
  PaymentReceiptPortRecord,
} from '@/modules/accounts/application/ports/account-payment.port.js'
import type { RecoveryCooldownPort } from '@/modules/auth/application/ports/recovery-cooldown.port.js'
import type { OutboxWriterPort } from '@/modules/outbox/application/ports/outbox-writer.port.js'
import type {
  PaymentGatewayPort,
  PaymentGatewayResult,
} from '@/modules/payments/application/ports/payment-gateway.port.js'
import type { PaymentCircuitBreakerSnapshot } from '@/modules/payments/domain/policies/payment-circuit-breaker.js'
import type { ClockPort } from '@/shared-kernel/application/ports/clock.port.js'
import type { IdGeneratorPort } from '@/shared-kernel/application/ports/id-generator.port.js'
import type { RoleValue } from '@/shared-kernel/domain/enums/role.enum.js'
import type { ErrorCodeValue } from '@/shared-kernel/domain/errors/error-code.js'

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000

const AUDITED_PREHOLD_FAILURE_CODES = new Set<string>([
  ErrorCode.ERR_ACCOUNT_STATE_INVALID,
  ErrorCode.ERR_INVALID_MERCHANT,
  ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT,
  ErrorCode.ERR_INSUFFICIENT_FUNDS,
])

export interface ListMerchantsQueryInput {
  readonly page: number
  readonly pageSize: number
  readonly activeOnly: boolean
  readonly category?: string
}

export interface MerchantSummaryView {
  readonly merchantId: string
  readonly merchantCode: string
  readonly name: string
  readonly category: string
  readonly feeAmount: string
  readonly currency: 'USD'
  readonly active: boolean
}

export interface MerchantListView {
  readonly object: 'list'
  readonly data: MerchantSummaryView[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
  readonly hasMore: boolean
}

export interface CreatePaymentCommand {
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
  readonly fromAccountId: string
  readonly merchantId: string
  readonly invoiceReference: string
  readonly amount: string
  readonly idempotency: PaymentIdempotencyContext
}

export interface PaymentReceiptView {
  readonly paymentId: string
  readonly transactionId: string
  readonly fromAccountId: string
  readonly merchantId: string
  readonly merchantName: string
  readonly invoiceReference: string
  readonly transactionType: 'PAYMENT'
  readonly status: 'PENDING_SETTLEMENT' | 'COMPLETED' | 'FAILED' | 'REVERSED'
  readonly amount: string
  readonly feeAmount: string
  readonly totalAmount: string
  readonly currency: 'USD'
  readonly balanceAfter: string | null
  readonly amlFlagged: boolean
  readonly createdAt: string
  readonly settledAt: string | null
}

export type PaymentMutationResult =
  | { readonly replayed: false; readonly body: PaymentReceiptView }
  | {
      readonly replayed: true
      readonly status: number
      readonly body: Record<string, unknown>
    }

export interface GetPaymentByIdQuery {
  readonly paymentId: string
  readonly actorId: string
  readonly actorRole: RoleValue
  readonly requestId: string
}

function getUtcDayRange(now: Date): { readonly utcDayStart: Date; readonly utcDayEnd: Date } {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth()
  const day = now.getUTCDate()
  return {
    utcDayStart: new Date(Date.UTC(year, month, day, 0, 0, 0, 0)),
    utcDayEnd: new Date(Date.UTC(year, month, day + 1, 0, 0, 0, 0)),
  }
}

function toPaymentReceiptView(
  record: PaymentReceiptPortRecord | PaymentAggregate,
): PaymentReceiptView {
  if (record instanceof PaymentAggregate) {
    return {
      paymentId: record.paymentId,
      transactionId: record.transactionId,
      fromAccountId: record.fromAccountId,
      merchantId: record.merchantId,
      merchantName: record.merchantName,
      invoiceReference: record.invoiceReference,
      transactionType: 'PAYMENT',
      status: record.status,
      amount: record.amount.toDb(),
      feeAmount: record.feeAmount.toDb(),
      totalAmount: record.totalAmount.toDb(),
      currency: record.currency,
      balanceAfter:
        record.status === 'COMPLETED' && record.balanceAfter !== null
          ? record.balanceAfter.toDb()
          : null,
      amlFlagged: record.amlFlagged,
      createdAt: record.createdAt.toISOString(),
      settledAt: record.settledAt ? record.settledAt.toISOString() : null,
    }
  }

  return {
    paymentId: record.paymentId,
    transactionId: record.transactionId,
    fromAccountId: record.fromAccountId,
    merchantId: record.merchantId,
    merchantName: record.merchantName,
    invoiceReference: record.invoiceReference,
    transactionType: 'PAYMENT',
    status: record.status,
    amount: record.amount.toDb(),
    feeAmount: record.feeAmount.toDb(),
    totalAmount: record.totalAmount.toDb(),
    currency: record.currency,
    balanceAfter:
      record.status === 'COMPLETED' && record.balanceAfter !== null
        ? record.balanceAfter.toDb()
        : null,
    amlFlagged: record.amlFlagged,
    createdAt: record.createdAt.toISOString(),
    settledAt: record.settledAt ? record.settledAt.toISOString() : null,
  }
}

/**
 * Payment & Merchant Settlement Orchestrator (UR-7, SR-3.5, SRS §6, ADR 0004, ADR 0007, ADR 0012).
 *
 * Implements the strict 3-phase durable saga:
 * 1. TX 1: Lock account (`FOR UPDATE`), reserve funds with `PENDING_SETTLEMENT` hold & 0 journal rows.
 * 2. External Gateway (outside any TX, 5s AbortController SLA, 5-failure circuit breaker).
 * 3A. TX 2 (`SETTLED`): Arm `sigma.settling_payment_hold_id`, debit balance, post double-entry
 *     (`MERCHANT_SETTLEMENT`, optional `FEE_INCOME`), save idempotency record & outbox atomically.
 * 3B. TX 2 (`DECLINED` / `TIMEOUT`): Release hold (`FAILED`), preserve balance, emit failure outbox.
 */
@Injectable()
export class PaymentsService {
  readonly #circuitBreaker: PaymentCircuitBreaker

  constructor(
    @Inject(ACCOUNT_PAYMENT_PORT_TOKEN)
    private readonly accountPaymentPort: AccountPaymentPort,
    @Inject(PAYMENT_GATEWAY_PORT_TOKEN)
    private readonly paymentGateway: PaymentGatewayPort,
    @Inject(OUTBOX_WRITER_PORT_TOKEN)
    private readonly outboxWriter: OutboxWriterPort,
    @Inject(RECOVERY_COOLDOWN_PORT_TOKEN)
    private readonly recoveryCooldownPort: RecoveryCooldownPort,
    @Inject(CLOCK_PORT_TOKEN)
    private readonly clock: ClockPort,
    @Inject(ID_GENERATOR_PORT_TOKEN)
    private readonly idGenerator: IdGeneratorPort,
    @Inject(PaymentCircuitBreaker)
    circuitBreaker: PaymentCircuitBreaker = new PaymentCircuitBreaker(),
  ) {
    this.#circuitBreaker = circuitBreaker
  }

  getCircuitBreakerSnapshot(): PaymentCircuitBreakerSnapshot {
    return this.#circuitBreaker.getSnapshot(this.clock.now())
  }

  resetCircuitBreaker(): void {
    this.#circuitBreaker.reset()
  }

  async listMerchants(query: ListMerchantsQueryInput): Promise<MerchantListView> {
    const result = await this.accountPaymentPort.listMerchants(query)
    return {
      object: 'list',
      data: result.items.map((merchant) => ({
        merchantId: merchant.merchantId,
        merchantCode: merchant.merchantCode,
        name: merchant.name,
        category: merchant.category,
        feeAmount: merchant.feeAmount.toDb(),
        currency: merchant.currency,
        active: merchant.active,
      })),
      page: query.page,
      pageSize: query.pageSize,
      total: result.total,
      hasMore: query.page * query.pageSize < result.total,
    }
  }

  async createPayment(command: CreatePaymentCommand): Promise<PaymentMutationResult> {
    const amount = Money.parsePositiveAmount(command.amount, ErrorCode.ERR_INVALID_AMOUNT)
    const preCheckNow = this.clock.now()

    const preReplay = await this.accountPaymentPort.findIdempotencyOutsideTx(
      command.idempotency,
      preCheckNow,
    )
    if (preReplay !== null) {
      return {
        replayed: true,
        status: preReplay.responseStatus,
        body: preReplay.responseBody,
      }
    }

    const circuitAttempt = this.#circuitBreaker.tryAcquireAttempt(preCheckNow)
    if (!circuitAttempt.allowed) {
      await this.#auditPreHoldFailureSafely(
        command,
        amount,
        new DomainError(ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT),
        false,
      )
      throw new DomainError(ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT)
    }

    type Phase1Outcome =
      | { readonly replayed: true; readonly status: number; readonly body: Record<string, unknown> }
      | {
          readonly replayed: false
          readonly merchant: PaymentMerchantPortSnapshot
          readonly payment: PaymentAggregate
        }

    let reachedGateway = false
    let phase1: Phase1Outcome
    try {
      // Fetch cooldown status and risk suspension cap outside any row-locked DB transaction (ADR 0007).
      const [cooldownStatus, riskCurrentOverdraftLimit] = await Promise.all([
        this.recoveryCooldownPort.getCooldownStatus(command.actorId),
        this.accountPaymentPort.getEffectiveOverdraftLimit(command.actorId),
      ])
      const inRecoveryCooldown = cooldownStatus.active

      const paymentId = this.idGenerator.nextId()
      const transactionId = this.idGenerator.nextId()
      const holdCreatedAt = this.clock.now()
      const { utcDayStart, utcDayEnd } = getUtcDayRange(holdCreatedAt)

      try {
        phase1 = await this.accountPaymentPort.executeInTransaction(async (tx) => {
          // Sequential awaits inside the Drizzle transaction avoid pg pipelining issues.
          // Lock order is always advisory(userId, idempotencyKey) -> ascending account UUIDs (deadlock-free).
          const txReplay = await this.accountPaymentPort.checkIdempotencyAndInFlightInTx(
            tx,
            command.idempotency,
            holdCreatedAt,
          )
          if (txReplay !== null) {
            return {
              replayed: true as const,
              status: txReplay.responseStatus,
              body: txReplay.responseBody,
            }
          }

          const lockedSource = await this.accountPaymentPort.lockSourceAccountForPayment(
            tx,
            command.fromAccountId,
            inRecoveryCooldown ? command.actorId : undefined,
          )

          if (!lockedSource) {
            throw new DomainError(ErrorCode.ERR_NOT_FOUND)
          }

          const merchant = await this.accountPaymentPort.findMerchantById(tx, command.merchantId)
          const { existingPendingHolds, dailyOutboundTotalUtc } =
            await this.accountPaymentPort.getPaymentCapacityInputsInTx(
              tx,
              command.fromAccountId,
              command.actorId,
              utcDayStart,
              utcDayEnd,
              inRecoveryCooldown,
            )

          const payment = PaymentAggregate.placeHold({
            paymentId,
            transactionId,
            eventId: this.idGenerator.nextId(),
            actorUserId: command.actorId,
            account: lockedSource,
            merchant,
            invoiceReference: command.invoiceReference,
            amount,
            existingPendingHolds,
            ...(riskCurrentOverdraftLimit === undefined ? {} : { riskCurrentOverdraftLimit }),
            dailyOutboundTotalUtc,
            inRecoveryCooldown,
            occurredAt: holdCreatedAt,
          })

          if (!merchant) {
            throw new DomainError(ErrorCode.ERR_INVALID_MERCHANT)
          }

          await this.accountPaymentPort.createPendingPaymentHold(tx, {
            paymentId: payment.paymentId,
            transactionId: payment.transactionId,
            sourceAccountId: payment.fromAccountId,
            merchantId: payment.merchantId,
            invoiceReference: payment.invoiceReference,
            amount: payment.amount,
            feeAmount: payment.feeAmount,
            amlFlagged: payment.amlFlagged,
            idempotencyKey: command.idempotency.idempotencyKey,
            createdAt: holdCreatedAt,
          })
          payment.clearDomainEvents()

          return {
            replayed: false as const,
            merchant,
            payment,
          }
        })
      } catch (error) {
        if (error instanceof DomainError) {
          await this.#auditPreHoldFailureSafely(command, amount, error, true)
        }
        throw error
      }

      if (phase1.replayed) {
        return {
          replayed: true,
          status: phase1.status,
          body: phase1.body,
        }
      }

      reachedGateway = true
    } finally {
      if (circuitAttempt.isHalfOpenProbe && !reachedGateway) {
        this.#circuitBreaker.releaseHalfOpenProbe()
      }
    }

    // Phase 2: Call external payment gateway OUTSIDE any database transaction & lock.
    const { merchant, payment } = phase1
    const gatewayCall = await this.#callGatewaySafely(payment, merchant, command.requestId)

    if (gatewayCall.outcome === 'FAILED') {
      await this.#releaseHoldOnFailure(
        payment,
        command,
        gatewayCall.reasonCode,
        gatewayCall.gatewayReference,
      )
      throw new DomainError(gatewayCall.reasonCode)
    }

    // Phase 3A: Atomic settlement commit with forced-post exemption + double-entry journal.
    return this.#finalizeSettlement(payment, command, gatewayCall.gatewayReference)
  }

  async getPaymentById(query: GetPaymentByIdQuery): Promise<PaymentReceiptView> {
    const record = await this.accountPaymentPort.findPaymentById(query.paymentId)
    if (!record) {
      throw new DomainError(ErrorCode.ERR_NOT_FOUND)
    }

    if (query.actorRole === Role.CUSTOMER && record.sourceUserId !== query.actorId) {
      try {
        await this.accountPaymentPort.recordStandaloneAudit([
          toPaymentForbiddenAuditMessage({
            eventId: this.idGenerator.nextId(),
            actorId: query.actorId,
            role: query.actorRole,
            accountId: record.fromAccountId,
            resourceType: 'payment_hold',
            resourceId: record.paymentId,
            requestId: query.requestId,
            occurredAt: this.clock.now(),
          }),
        ])
      } catch {
        // Never mask ERR_FORBIDDEN_RESOURCE if secondary audit fails.
      }
      throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
    }

    return toPaymentReceiptView(record)
  }

  async #callGatewaySafely(
    payment: PaymentAggregate,
    merchant: PaymentMerchantPortSnapshot,
    requestId: string,
  ): Promise<
    | { readonly outcome: 'SETTLED'; readonly gatewayReference: string }
    | {
        readonly outcome: 'FAILED'
        readonly reasonCode:
          | typeof ErrorCode.ERR_PAYMENT_DECLINED
          | typeof ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT
        readonly gatewayReference: string | null
      }
  > {
    let result: PaymentGatewayResult
    try {
      result = await this.paymentGateway.authorizeAndSettle({
        paymentId: payment.paymentId,
        transactionId: payment.transactionId,
        merchantId: merchant.merchantId,
        merchantCode: merchant.merchantCode,
        invoiceReference: payment.invoiceReference,
        amount: payment.amount,
        feeAmount: payment.feeAmount,
        totalAmount: payment.totalAmount,
        currency: payment.currency,
        requestId,
      })
    } catch {
      this.#circuitBreaker.recordInfraFailure(this.clock.now())
      return {
        outcome: 'FAILED',
        reasonCode: ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT,
        gatewayReference: null,
      }
    }

    // Gateway responded cleanly (either SETTLED or DECLINED) -> reset consecutive outage counter.
    this.#circuitBreaker.recordSuccess()

    if (result.status === 'DECLINED') {
      return {
        outcome: 'FAILED',
        reasonCode: ErrorCode.ERR_PAYMENT_DECLINED,
        gatewayReference: result.gatewayReference ?? null,
      }
    }

    return {
      outcome: 'SETTLED',
      gatewayReference: result.gatewayReference,
    }
  }

  async #finalizeSettlement(
    payment: PaymentAggregate,
    command: CreatePaymentCommand,
    gatewayReference: string,
  ): Promise<PaymentMutationResult> {
    const settledAt = this.clock.now()
    const expiresAt = new Date(settledAt.getTime() + IDEMPOTENCY_TTL_MS)

    return this.accountPaymentPort.executeInTransaction(async (tx) => {
      const lockedSource = await this.accountPaymentPort.lockSourceAccountForPayment(
        tx,
        command.fromAccountId,
      )
      if (!lockedSource || lockedSource.status === 'CLOSED') {
        // Leave PENDING_SETTLEMENT intact for reconciliation when gateway already settled.
        throw new DomainError(ErrorCode.ERR_TX_ROLLBACK)
      }

      // Forced post (ADR 0007): both ACTIVE and mid-flight FROZEN accounts settle once gateway confirms SETTLED.
      const balanceAfter = lockedSource.balance.minus(payment.totalAmount)
      payment.settle({
        eventId: this.idGenerator.nextId(),
        gatewayReference,
        balanceAfter,
        settledAt,
      })

      const responseBody = toPaymentReceiptView(payment)
      await this.accountPaymentPort.applySettledPayment(tx, {
        sourceAccount: lockedSource,
        newSourceBalance: balanceAfter,
        paymentId: payment.paymentId,
        transactionId: payment.transactionId,
        amount: payment.amount,
        feeAmount: payment.feeAmount,
        totalAmount: payment.totalAmount,
        gatewayReference,
        settledAt,
        idempotency: {
          context: command.idempotency,
          responseStatus: 201,
          responseBody: responseBody as unknown as Record<string, unknown>,
          expiresAt,
        },
      })

      const outboxMessages = toPaymentSettledOutboxMessages(
        payment.getDomainEvents(),
        {
          actorId: command.actorId,
          role: command.actorRole,
          requestId: command.requestId,
        },
        () => this.idGenerator.nextId(),
      )
      await this.outboxWriter.append(tx, outboxMessages)
      payment.clearDomainEvents()

      return {
        replayed: false as const,
        body: responseBody,
      }
    })
  }

  async #releaseHoldOnFailure(
    payment: PaymentAggregate,
    command: CreatePaymentCommand,
    reasonCode: ErrorCodeValue,
    gatewayReference: string | null,
  ): Promise<void> {
    const failedAt = this.clock.now()
    await this.accountPaymentPort.executeInTransaction(async (tx) => {
      await this.#releaseHoldInOpenTx(tx, payment, command, reasonCode, gatewayReference, failedAt)
    })
  }

  async #releaseHoldInOpenTx(
    tx: Parameters<AccountPaymentPort['releaseFailedPaymentHold']>[0],
    payment: PaymentAggregate,
    command: CreatePaymentCommand,
    reasonCode: ErrorCodeValue,
    gatewayReference: string | null,
    failedAt: Date,
  ): Promise<void> {
    payment.fail({
      eventId: this.idGenerator.nextId(),
      reasonCode,
      gatewayReference,
      failedAt,
    })

    await this.accountPaymentPort.releaseFailedPaymentHold(tx, {
      paymentId: payment.paymentId,
      transactionId: payment.transactionId,
      gatewayReference,
    })

    await this.outboxWriter.append(tx, [
      toPaymentFailureAuditMessage({
        eventId: this.idGenerator.nextId(),
        actorId: command.actorId,
        role: command.actorRole,
        paymentId: payment.paymentId,
        fromAccountId: payment.fromAccountId,
        merchantId: payment.merchantId,
        amount: payment.totalAmount,
        reasonCode,
        requestId: command.requestId,
        occurredAt: failedAt,
        gatewayReference,
      }),
    ])
    payment.clearDomainEvents()
  }

  async #auditPreHoldFailureSafely(
    command: CreatePaymentCommand,
    amount: Money,
    error: DomainError,
    accountOwnershipVerified: boolean,
  ): Promise<void> {
    const occurredAt = this.clock.now()
    try {
      if (error.code === ErrorCode.ERR_FORBIDDEN_RESOURCE) {
        await this.accountPaymentPort.recordStandaloneAudit([
          toPaymentForbiddenAuditMessage({
            eventId: this.idGenerator.nextId(),
            actorId: command.actorId,
            role: command.actorRole,
            accountId: command.fromAccountId,
            resourceType: 'account',
            resourceId: command.fromAccountId,
            requestId: command.requestId,
            occurredAt,
          }),
        ])
        return
      }

      if (
        AUDITED_PREHOLD_FAILURE_CODES.has(error.code) ||
        error.code === ErrorCode.ERR_PAYMENT_GATEWAY_TIMEOUT
      ) {
        await this.accountPaymentPort.recordStandaloneAudit([
          toPaymentFailureAuditMessage({
            eventId: this.idGenerator.nextId(),
            actorId: command.actorId,
            role: command.actorRole,
            paymentId: null,
            fromAccountId: accountOwnershipVerified ? command.fromAccountId : null,
            merchantId: command.merchantId,
            amount,
            reasonCode: error.code,
            requestId: command.requestId,
            occurredAt,
          }),
        ])
      }
    } catch {
      // Never mask original DomainError.
    }
  }
}
