import { TransferCompletedEvent } from '@/modules/transfers/domain/events/transfer-completed.event.js'
import {
  AML_TRANSACTION_THRESHOLD,
  DAILY_TRANSFER_LIMIT,
  RECOVERY_COOLDOWN_DAILY_LIMIT,
  STEP_UP_MFA_THRESHOLD,
  TRANSFER_CURRENCY,
} from '@/modules/transfers/domain/transfers.constants.js'
import { BaseAggregateRoot } from '@/shared-kernel/domain/base-aggregate-root.js'
import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { AccountTypeValue } from '@/shared-kernel/domain/enums/account-type.enum.js'

export interface TransferAccountState {
  readonly accountId: string
  readonly userId: string
  readonly accountType: AccountTypeValue
  readonly status: 'ACTIVE' | 'FROZEN' | 'CLOSED'
  readonly balance: Money
  readonly overdraftLimit: Money
  readonly minBalanceFloor: Money
}

export interface ExecuteTransferProps {
  readonly transferId: string
  readonly eventId: string
  readonly actorUserId: string
  readonly source: TransferAccountState
  readonly destination: TransferAccountState | null
  readonly amount: Money
  readonly sourcePendingHolds: Money
  readonly riskCurrentOverdraftLimit?: Money
  readonly dailyTransferTotalUtc: Money
  readonly dailyOutboundTotalUtc: Money
  readonly inRecoveryCooldown: boolean
  readonly stepUpVerified: boolean
  readonly referenceNote: string | null
  readonly occurredAt: Date
}

function assertNonNegative(value: Money, label: string): void {
  if (value.isNegative()) {
    throw new RangeError(`${label} must be non-negative.`)
  }
}

/**
 * Atomic Monetary Transfer Aggregate Root (UR-6, SR-3.4, SR-1.4, DR-1..3).
 *
 * Enforces:
 * - Source !== destination (ERR_SELF_TRANSFER_NOT_ALLOWED)
 * - Source ownership and ACTIVE status
 * - Active destination existence (ERR_INVALID_DESTINATION_ACCOUNT)
 * - 24h MFA-reset cooldown $200.00/day combined outbound cap
 * - $5,000.00/day UTC source transfer cap
 * - Step-up MFA proof when amount > $2,500.00
 * - Source overdraft/Savings floor capacity accounting for pending holds and risk suspension
 */
export class TransferAggregate extends BaseAggregateRoot {
  readonly #transferId: string
  readonly #fromAccountId: string
  readonly #toAccountId: string
  readonly #amount: Money
  readonly #currency: typeof TRANSFER_CURRENCY
  readonly #sourceBalanceAfter: Money
  readonly #destinationBalanceAfter: Money
  readonly #amlFlagged: boolean
  readonly #referenceNote: string | null
  readonly #createdAt: Date

  private constructor(props: {
    readonly transferId: string
    readonly fromAccountId: string
    readonly toAccountId: string
    readonly amount: Money
    readonly sourceBalanceAfter: Money
    readonly destinationBalanceAfter: Money
    readonly amlFlagged: boolean
    readonly referenceNote: string | null
    readonly createdAt: Date
  }) {
    super()
    this.#transferId = props.transferId
    this.#fromAccountId = props.fromAccountId
    this.#toAccountId = props.toAccountId
    this.#amount = props.amount
    this.#currency = TRANSFER_CURRENCY
    this.#sourceBalanceAfter = props.sourceBalanceAfter
    this.#destinationBalanceAfter = props.destinationBalanceAfter
    this.#amlFlagged = props.amlFlagged
    this.#referenceNote = props.referenceNote
    this.#createdAt = props.createdAt
  }

  static assertNotSelfTransfer(fromAccountId: string, toAccountId: string): void {
    if (fromAccountId === toAccountId) {
      throw new DomainError(ErrorCode.ERR_SELF_TRANSFER_NOT_ALLOWED)
    }
  }

  static requiresStepUpMfa(amount: Money): boolean {
    return amount.gt(Money.fromDb(STEP_UP_MFA_THRESHOLD))
  }

  static execute(props: ExecuteTransferProps): TransferAggregate {
    if (!props.amount.gt(Money.zero())) {
      throw new DomainError(ErrorCode.ERR_INVALID_AMOUNT)
    }
    assertNonNegative(props.sourcePendingHolds, 'sourcePendingHolds')
    assertNonNegative(props.dailyTransferTotalUtc, 'dailyTransferTotalUtc')
    assertNonNegative(props.dailyOutboundTotalUtc, 'dailyOutboundTotalUtc')

    if (props.source.userId !== props.actorUserId) {
      throw new DomainError(ErrorCode.ERR_FORBIDDEN_RESOURCE)
    }
    if (props.source.status !== 'ACTIVE') {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_STATE_INVALID)
    }
    if (props.destination === null) {
      throw new DomainError(ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT)
    }
    TransferAggregate.assertNotSelfTransfer(props.source.accountId, props.destination.accountId)

    if (props.destination.status !== 'ACTIVE') {
      throw new DomainError(ErrorCode.ERR_INVALID_DESTINATION_ACCOUNT)
    }

    const amount = props.amount.roundToStorage()

    if (
      props.inRecoveryCooldown &&
      props.dailyOutboundTotalUtc.plus(amount).gt(Money.fromDb(RECOVERY_COOLDOWN_DAILY_LIMIT))
    ) {
      throw new DomainError(ErrorCode.ERR_RECOVERY_COOLDOWN_LIMIT)
    }

    if (props.dailyTransferTotalUtc.plus(amount).gt(Money.fromDb(DAILY_TRANSFER_LIMIT))) {
      throw new DomainError(ErrorCode.ERR_DAILY_LIMIT_EXCEEDED)
    }

    if (TransferAggregate.requiresStepUpMfa(amount) && !props.stepUpVerified) {
      throw new DomainError(ErrorCode.ERR_STEP_UP_MFA_REQUIRED)
    }

    const sourceBalanceAfter = props.source.balance.minus(amount).roundToStorage()
    const projectedSpendable = sourceBalanceAfter.minus(props.sourcePendingHolds)

    if (props.source.accountType === AccountType.CURRENT) {
      const effectiveOverdraft =
        props.riskCurrentOverdraftLimit === undefined
          ? props.source.overdraftLimit
          : Money.min(props.source.overdraftLimit, props.riskCurrentOverdraftLimit)
      if (projectedSpendable.plus(effectiveOverdraft).isNegative()) {
        throw new DomainError(ErrorCode.ERR_INSUFFICIENT_FUNDS)
      }
    } else if (projectedSpendable.minus(props.source.minBalanceFloor).isNegative()) {
      throw new DomainError(ErrorCode.ERR_INSUFFICIENT_FUNDS)
    }

    const destinationBalanceAfter = props.destination.balance.plus(amount).roundToStorage()
    const amlFlagged = amount.gte(Money.fromDb(AML_TRANSACTION_THRESHOLD))

    const transfer = new TransferAggregate({
      transferId: props.transferId,
      fromAccountId: props.source.accountId,
      toAccountId: props.destination.accountId,
      amount,
      sourceBalanceAfter,
      destinationBalanceAfter,
      amlFlagged,
      referenceNote: props.referenceNote,
      createdAt: props.occurredAt,
    })

    transfer.addDomainEvent(
      new TransferCompletedEvent({
        eventId: props.eventId,
        occurredAt: props.occurredAt,
        transferId: transfer.#transferId,
        fromAccountId: transfer.#fromAccountId,
        toAccountId: transfer.#toAccountId,
        actorUserId: props.actorUserId,
        amount: transfer.#amount,
        sourceBalanceAfter: transfer.#sourceBalanceAfter,
        destinationBalanceAfter: transfer.#destinationBalanceAfter,
        amlFlagged: transfer.#amlFlagged,
        referenceNote: transfer.#referenceNote,
      }),
    )

    return transfer
  }

  get transferId(): string {
    return this.#transferId
  }

  get fromAccountId(): string {
    return this.#fromAccountId
  }

  get toAccountId(): string {
    return this.#toAccountId
  }

  get amount(): Money {
    return this.#amount
  }

  get currency(): typeof TRANSFER_CURRENCY {
    return this.#currency
  }

  get sourceBalanceAfter(): Money {
    return this.#sourceBalanceAfter
  }

  get destinationBalanceAfter(): Money {
    return this.#destinationBalanceAfter
  }

  get amlFlagged(): boolean {
    return this.#amlFlagged
  }

  get referenceNote(): string | null {
    return this.#referenceNote
  }

  get createdAt(): Date {
    return this.#createdAt
  }
}
