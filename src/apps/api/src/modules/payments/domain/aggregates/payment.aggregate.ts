import { PaymentFailedEvent } from '@/modules/payments/domain/events/payment-failed.event.js'
import { PaymentHoldPlacedEvent } from '@/modules/payments/domain/events/payment-hold-placed.event.js'
import { PaymentSettledEvent } from '@/modules/payments/domain/events/payment-settled.event.js'
import {
  PAYMENT_AML_THRESHOLD,
  PAYMENT_CURRENCY,
  PAYMENT_RECOVERY_COOLDOWN_DAILY_LIMIT,
  PaymentStatus,
} from '@/modules/payments/domain/payments.constants.js'
import { BaseAggregateRoot } from '@/shared-kernel/domain/base-aggregate-root.js'
import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { PaymentStatusValue } from '@/modules/payments/domain/payments.constants.js'
import type { AccountTypeValue } from '@/shared-kernel/domain/enums/account-type.enum.js'

export interface PaymentAccountSnapshot {
  readonly accountId: string
  readonly userId: string
  readonly accountType: AccountTypeValue
  readonly status: 'ACTIVE' | 'FROZEN' | 'CLOSED'
  readonly balance: Money
  readonly overdraftLimit: Money
  readonly minBalanceFloor: Money
}

export interface PaymentMerchantSnapshot {
  readonly merchantId: string
  readonly name: string
  readonly feeAmount: Money
  readonly active: boolean
}

export interface PlacePaymentHoldProps {
  readonly paymentId: string
  readonly transactionId: string
  readonly eventId: string
  readonly actorUserId: string
  readonly account: PaymentAccountSnapshot
  readonly merchant: PaymentMerchantSnapshot | null
  readonly invoiceReference: string
  readonly amount: Money
  readonly existingPendingHolds: Money
  readonly riskCurrentOverdraftLimit?: Money
  readonly dailyOutboundTotalUtc: Money
  readonly inRecoveryCooldown: boolean
  readonly occurredAt: Date
}

function assertNonNegative(value: Money, label: string): void {
  if (value.isNegative()) {
    throw new RangeError(`${label} must be non-negative.`)
  }
}

/**
 * Payment Hold & Settlement Aggregate Root (UR-7, SR-3.5, DR-1..3, ADR 0006, ADR 0007).
 *
 * Enforces:
 * - Positive payment principal `P` (`ERR_INVALID_AMOUNT`)
 * - Source ownership (`ERR_FORBIDDEN_RESOURCE`) and `ACTIVE` account status (`ERR_ACCOUNT_STATE_INVALID`)
 * - Registered & active merchant (`ERR_INVALID_MERCHANT`)
 * - 24h MFA-recovery `$200.00/day` combined outbound cap (`ERR_RECOVERY_COOLDOWN_LIMIT`)
 * - Available capacity for `P + Fee` including pending holds and overdraft/Savings floor (`ERR_INSUFFICIENT_FUNDS`)
 * - Single-transaction AML flag threshold `>= $10,000.00` (DR-3)
 * - Monotonic lifecycle transitions `PENDING_SETTLEMENT -> COMPLETED | FAILED`
 */
export class PaymentAggregate extends BaseAggregateRoot {
  readonly #paymentId: string
  readonly #transactionId: string
  readonly #fromAccountId: string
  readonly #merchantId: string
  readonly #merchantName: string
  readonly #invoiceReference: string
  readonly #amount: Money
  readonly #feeAmount: Money
  readonly #totalAmount: Money
  readonly #currency: typeof PAYMENT_CURRENCY
  #status: PaymentStatusValue
  readonly #amlFlagged: boolean
  #balanceAfter: Money | null
  #gatewayReference: string | null
  readonly #createdAt: Date
  #settledAt: Date | null

  private constructor(props: {
    readonly paymentId: string
    readonly transactionId: string
    readonly fromAccountId: string
    readonly merchantId: string
    readonly merchantName: string
    readonly invoiceReference: string
    readonly amount: Money
    readonly feeAmount: Money
    readonly totalAmount: Money
    readonly status: PaymentStatusValue
    readonly amlFlagged: boolean
    readonly balanceAfter: Money | null
    readonly gatewayReference: string | null
    readonly createdAt: Date
    readonly settledAt: Date | null
  }) {
    super()
    this.#paymentId = props.paymentId
    this.#transactionId = props.transactionId
    this.#fromAccountId = props.fromAccountId
    this.#merchantId = props.merchantId
    this.#merchantName = props.merchantName
    this.#invoiceReference = props.invoiceReference
    this.#amount = props.amount
    this.#feeAmount = props.feeAmount
    this.#totalAmount = props.totalAmount
    this.#currency = PAYMENT_CURRENCY
    this.#status = props.status
    this.#amlFlagged = props.amlFlagged
    this.#balanceAfter = props.balanceAfter
    this.#gatewayReference = props.gatewayReference
    this.#createdAt = props.createdAt
    this.#settledAt = props.settledAt
  }

  static placeHold(props: PlacePaymentHoldProps): PaymentAggregate {
    if (!props.amount.gt(Money.zero())) {
      throw new DomainError(ErrorCode.ERR_INVALID_AMOUNT)
    }
    assertNonNegative(props.existingPendingHolds, 'existingPendingHolds')
    assertNonNegative(props.dailyOutboundTotalUtc, 'dailyOutboundTotalUtc')

    const trimmedInvoice = props.invoiceReference.trim()
    if (trimmedInvoice.length === 0) {
      throw new RangeError('invoiceReference must not be blank.')
    }

    if (props.account.userId !== props.actorUserId) {
      throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
    }

    if (props.account.status !== 'ACTIVE') {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_STATE_INVALID)
    }

    if (!props.merchant?.active) {
      throw new DomainError(ErrorCode.ERR_INVALID_MERCHANT)
    }

    assertNonNegative(props.merchant.feeAmount, 'merchant.feeAmount')
    const feeAmount = props.merchant.feeAmount.roundToStorage()
    const totalAmount = props.amount.plus(feeAmount).roundToStorage()

    if (props.inRecoveryCooldown) {
      const cooldownCap = Money.fromDb(PAYMENT_RECOVERY_COOLDOWN_DAILY_LIMIT)
      if (props.dailyOutboundTotalUtc.plus(props.amount).gt(cooldownCap)) {
        throw new DomainError(ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT)
      }
    }

    const effectiveOverdraft = PaymentAggregate.#resolveEffectiveOverdraftLimit(
      props.account,
      props.riskCurrentOverdraftLimit,
    )
    const minAllowedBalance =
      props.account.accountType === AccountType.SAVINGS
        ? props.account.minBalanceFloor
        : Money.zero().minus(effectiveOverdraft)

    const projectedBalanceAfterHold = props.account.balance
      .minus(props.existingPendingHolds)
      .minus(totalAmount)

    if (projectedBalanceAfterHold.lt(minAllowedBalance)) {
      throw new DomainError(ErrorCode.ERR_INSUFFICIENT_FUNDS)
    }

    const amlFlagged = totalAmount.gte(Money.fromDb(PAYMENT_AML_THRESHOLD))
    const aggregate = new PaymentAggregate({
      paymentId: props.paymentId,
      transactionId: props.transactionId,
      fromAccountId: props.account.accountId,
      merchantId: props.merchant.merchantId,
      merchantName: props.merchant.name,
      invoiceReference: trimmedInvoice,
      amount: props.amount,
      feeAmount,
      totalAmount,
      status: PaymentStatus.PENDING_SETTLEMENT,
      amlFlagged,
      balanceAfter: null,
      gatewayReference: null,
      createdAt: props.occurredAt,
      settledAt: null,
    })

    aggregate.addDomainEvent(
      new PaymentHoldPlacedEvent({
        eventId: props.eventId,
        occurredAt: props.occurredAt,
        paymentId: props.paymentId,
        transactionId: props.transactionId,
        fromAccountId: props.account.accountId,
        merchantId: props.merchant.merchantId,
        invoiceReference: trimmedInvoice,
        amount: props.amount,
        feeAmount,
        totalAmount,
        amlFlagged,
      }),
    )

    return aggregate
  }

  static reconstitute(props: {
    readonly paymentId: string
    readonly transactionId: string
    readonly fromAccountId: string
    readonly merchantId: string
    readonly merchantName: string
    readonly invoiceReference: string
    readonly amount: Money
    readonly feeAmount: Money
    readonly status: PaymentStatusValue
    readonly amlFlagged: boolean
    readonly balanceAfter: Money | null
    readonly gatewayReference: string | null
    readonly createdAt: Date
    readonly settledAt: Date | null
  }): PaymentAggregate {
    assertNonNegative(props.feeAmount, 'feeAmount')
    return new PaymentAggregate({
      ...props,
      totalAmount: props.amount.plus(props.feeAmount).roundToStorage(),
    })
  }

  static #resolveEffectiveOverdraftLimit(
    account: PaymentAccountSnapshot,
    riskLimit?: Money,
  ): Money {
    if (account.accountType !== AccountType.CURRENT) {
      return Money.zero()
    }
    if (riskLimit === undefined) {
      return account.overdraftLimit
    }
    assertNonNegative(riskLimit, 'riskCurrentOverdraftLimit')
    return riskLimit.lt(account.overdraftLimit) ? riskLimit : account.overdraftLimit
  }

  get paymentId(): string {
    return this.#paymentId
  }

  get transactionId(): string {
    return this.#transactionId
  }

  get fromAccountId(): string {
    return this.#fromAccountId
  }

  get merchantId(): string {
    return this.#merchantId
  }

  get merchantName(): string {
    return this.#merchantName
  }

  get invoiceReference(): string {
    return this.#invoiceReference
  }

  get amount(): Money {
    return this.#amount
  }

  get feeAmount(): Money {
    return this.#feeAmount
  }

  get totalAmount(): Money {
    return this.#totalAmount
  }

  get currency(): typeof PAYMENT_CURRENCY {
    return this.#currency
  }

  get status(): PaymentStatusValue {
    return this.#status
  }

  get amlFlagged(): boolean {
    return this.#amlFlagged
  }

  get balanceAfter(): Money | null {
    return this.#balanceAfter
  }

  get gatewayReference(): string | null {
    return this.#gatewayReference
  }

  get createdAt(): Date {
    return this.#createdAt
  }

  get settledAt(): Date | null {
    return this.#settledAt
  }

  settle(input: {
    readonly eventId: string
    readonly gatewayReference: string
    readonly balanceAfter: Money
    readonly settledAt: Date
  }): void {
    if (this.#status !== PaymentStatus.PENDING_SETTLEMENT) {
      throw new RangeError(`Cannot settle payment from status ${this.#status}.`)
    }
    const trimmedRef = input.gatewayReference.trim()
    if (trimmedRef.length === 0) {
      throw new RangeError('gatewayReference must be non-empty on settlement.')
    }

    this.#status = PaymentStatus.COMPLETED
    this.#gatewayReference = trimmedRef
    this.#balanceAfter = input.balanceAfter
    this.#settledAt = input.settledAt

    this.addDomainEvent(
      new PaymentSettledEvent({
        eventId: input.eventId,
        occurredAt: input.settledAt,
        paymentId: this.#paymentId,
        transactionId: this.#transactionId,
        fromAccountId: this.#fromAccountId,
        merchantId: this.#merchantId,
        amount: this.#amount,
        feeAmount: this.#feeAmount,
        totalAmount: this.#totalAmount,
        balanceAfter: input.balanceAfter,
        gatewayReference: trimmedRef,
        amlFlagged: this.#amlFlagged,
      }),
    )
  }

  fail(input: {
    readonly eventId: string
    readonly reasonCode: string
    readonly gatewayReference?: string | null
    readonly failedAt: Date
  }): void {
    if (this.#status !== PaymentStatus.PENDING_SETTLEMENT) {
      throw new RangeError(`Cannot fail payment from status ${this.#status}.`)
    }

    this.#status = PaymentStatus.FAILED
    this.#gatewayReference = input.gatewayReference ?? null
    this.#balanceAfter = null
    this.#settledAt = null

    this.addDomainEvent(
      new PaymentFailedEvent({
        eventId: input.eventId,
        occurredAt: input.failedAt,
        paymentId: this.#paymentId,
        transactionId: this.#transactionId,
        fromAccountId: this.#fromAccountId,
        merchantId: this.#merchantId,
        totalAmount: this.#totalAmount,
        reasonCode: input.reasonCode,
        gatewayReference: this.#gatewayReference,
      }),
    )
  }
}
