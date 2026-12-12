import {
  ACCOUNT_CURRENCY,
  AML_TRANSACTION_THRESHOLD,
  AccountStatus,
  CURRENT_ANNUAL_INTEREST_RATE,
  DAILY_WITHDRAWAL_LIMIT,
  DEPOSIT_CEILING_AMOUNT,
  SAVINGS_ANNUAL_INTEREST_RATE,
  SAVINGS_MIN_BALANCE_FLOOR,
} from '@/modules/accounts/domain/accounts.constants.js'
import { AccountCreatedEvent } from '@/modules/accounts/domain/events/account-created.event.js'
import { DepositCompletedEvent } from '@/modules/accounts/domain/events/deposit-completed.event.js'
import { InterestCreditedEvent } from '@/modules/accounts/domain/events/interest-credited.event.js'
import { WithdrawalCompletedEvent } from '@/modules/accounts/domain/events/withdrawal-completed.event.js'
import { calculateMonthlySavingsInterest } from '@/modules/accounts/domain/value-objects/savings-interest.vo.js'
import { BaseAggregateRoot } from '@/shared-kernel/domain/base-aggregate-root.js'
import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { DomainError } from '@/shared-kernel/domain/errors/domain-error.js'
import { ErrorCode } from '@/shared-kernel/domain/errors/error-code.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { AccountStatusValue } from '@/modules/accounts/domain/accounts.constants.js'
import type { AccountTypeValue } from '@/shared-kernel/domain/enums/account-type.enum.js'
import type { ErrorCodeValue } from '@/shared-kernel/domain/errors/error-code.js'

export interface OpenAccountProps {
  readonly id: string
  readonly accountNumber: string
  readonly userId: string
  readonly accountType: AccountTypeValue
  readonly overdraftLimit: Money
  readonly openingDeposit?: Money
  readonly openingTransactionId?: string
  readonly accountCreatedEventId: string
  readonly openingDepositEventId?: string
  readonly occurredAt: Date
}

export interface ReconstituteAccountProps {
  readonly id: string
  readonly accountNumber: string
  readonly userId: string
  readonly accountType: AccountTypeValue
  readonly status: AccountStatusValue
  readonly currency: string
  readonly balance: Money
  readonly overdraftLimit: Money
  readonly minBalanceFloor: Money
  readonly interestRate: string
  readonly freezeReasonCode: string | null
  readonly version: number
  readonly createdAt: Date
  readonly updatedAt: Date
}

export interface DepositInput {
  readonly amount: Money
  readonly transactionId: string
  readonly eventId: string
  readonly occurredAt: Date
  readonly referenceNote: string | null
}

export interface DepositOutcome {
  readonly balanceAfter: Money
  readonly amlFlagged: boolean
}

export interface WithdrawalInput {
  readonly amount: Money
  readonly dailyWithdrawnSoFar: Money
  readonly pendingHolds: Money
  readonly riskCurrentOverdraftLimit?: Money
  readonly transactionId: string
  readonly eventId: string
  readonly occurredAt: Date
  readonly referenceNote: string | null
}

export interface WithdrawalOutcome {
  readonly balanceAfter: Money
  readonly amlFlagged: boolean
}

export interface DebitInput {
  readonly amount: Money
  readonly pendingHolds: Money
  readonly riskCurrentOverdraftLimit?: Money
  readonly occurredAt: Date
}

export interface CreditInput {
  readonly amount: Money
  readonly occurredAt: Date
  readonly inactiveErrorCode?: ErrorCodeValue
}

export interface CreditMonthlyInterestInput {
  readonly minDailyBalance: Money
  readonly transactionId: string
  readonly eventId: string
  readonly occurredAt: Date
}

function assertNonEmptyId(value: string, label: string): void {
  if (value.trim().length === 0) {
    throw new RangeError(`${label} must be a non-empty identifier.`)
  }
}

function assertNonNegativeMoney(value: Money, label: string): void {
  if (value.isNegative()) {
    throw new RangeError(`${label} must be non-negative.`)
  }
}

/**
 * Bank Account Aggregate Root (UR-2..5, SR-2.1..2.3, SR-3.1..3.2, DR-1..3).
 *
 * Enforces:
 * - Current overdraft L_max and Savings $100.00 balance floor on debits
 * - Savings $100.00 opening deposit floor and 2.5% annual interest
 * - Deposit $50,000.00 ceiling and >= $10,000.00 AML flagging
 * - Withdrawal $2,000.00/day UTC limit
 * - Monotonic optimistic-locking version
 */
export class AccountAggregate extends BaseAggregateRoot {
  readonly #id: string
  readonly #accountNumber: string
  readonly #userId: string
  readonly #accountType: AccountTypeValue
  #status: AccountStatusValue
  readonly #currency: typeof ACCOUNT_CURRENCY
  #balance: Money
  #overdraftLimit: Money
  readonly #minBalanceFloor: Money
  readonly #interestRate: string
  #freezeReasonCode: string | null
  #version: number
  readonly #createdAt: Date
  #updatedAt: Date

  private constructor(props: ReconstituteAccountProps) {
    super()
    assertNonEmptyId(props.id, 'accountId')
    assertNonEmptyId(props.accountNumber, 'accountNumber')
    assertNonEmptyId(props.userId, 'userId')
    if (props.currency !== ACCOUNT_CURRENCY) {
      throw new RangeError('Only USD currency is supported.')
    }
    assertNonNegativeMoney(props.overdraftLimit, 'overdraftLimit')
    assertNonNegativeMoney(props.minBalanceFloor, 'minBalanceFloor')
    if (!Number.isInteger(props.version) || props.version < 1) {
      throw new RangeError('version must be a positive integer.')
    }
    if (props.accountType === AccountType.SAVINGS) {
      if (!props.overdraftLimit.isZero()) {
        throw new RangeError('SAVINGS account must have zero overdraftLimit.')
      }
      if (props.minBalanceFloor.lt(Money.fromDb(SAVINGS_MIN_BALANCE_FLOOR))) {
        throw new RangeError('SAVINGS account minBalanceFloor must be at least 100.0000.')
      }
    }

    this.#id = props.id
    this.#accountNumber = props.accountNumber
    this.#userId = props.userId
    this.#accountType = props.accountType
    this.#status = props.status
    this.#currency = ACCOUNT_CURRENCY
    this.#balance = props.balance
    this.#overdraftLimit = props.overdraftLimit
    this.#minBalanceFloor = props.minBalanceFloor
    this.#interestRate = props.interestRate
    this.#freezeReasonCode = props.freezeReasonCode
    this.#version = props.version
    this.#createdAt = props.createdAt
    this.#updatedAt = props.updatedAt
  }

  static open(props: OpenAccountProps): AccountAggregate {
    const isSavings = props.accountType === AccountType.SAVINGS
    const savingsFloor = Money.fromDb(SAVINGS_MIN_BALANCE_FLOOR)

    if (props.openingDeposit !== undefined && !props.openingDeposit.gt(Money.zero())) {
      throw new DomainError(ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT)
    }

    if (
      props.openingDeposit !== undefined &&
      props.openingDeposit.gt(Money.fromDb(DEPOSIT_CEILING_AMOUNT))
    ) {
      throw new DomainError(ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED)
    }

    if (
      isSavings &&
      (props.openingDeposit === undefined || props.openingDeposit.lt(savingsFloor))
    ) {
      throw new DomainError(ErrorCode.ERR_MIN_BALANCE_FLOOR)
    }

    const overdraftLimit = isSavings ? Money.zero() : props.overdraftLimit
    const minBalanceFloor = isSavings ? savingsFloor : Money.zero()
    const interestRate = isSavings ? SAVINGS_ANNUAL_INTEREST_RATE : CURRENT_ANNUAL_INTEREST_RATE

    const account = new AccountAggregate({
      id: props.id,
      accountNumber: props.accountNumber,
      userId: props.userId,
      accountType: props.accountType,
      status: AccountStatus.ACTIVE,
      currency: ACCOUNT_CURRENCY,
      balance: Money.zero(),
      overdraftLimit,
      minBalanceFloor,
      interestRate,
      freezeReasonCode: null,
      version: 1,
      createdAt: props.occurredAt,
      updatedAt: props.occurredAt,
    })

    account.addDomainEvent(
      new AccountCreatedEvent({
        eventId: props.accountCreatedEventId,
        occurredAt: props.occurredAt,
        accountId: account.#id,
        accountNumber: account.#accountNumber,
        userId: account.#userId,
        accountType: account.#accountType,
        overdraftLimit: account.#overdraftLimit,
        minBalanceFloor: account.#minBalanceFloor,
        interestRate: account.#interestRate,
        openingDeposit: props.openingDeposit ?? null,
      }),
    )

    if (props.openingDeposit !== undefined) {
      if (!props.openingTransactionId || !props.openingDepositEventId) {
        throw new RangeError(
          'openingTransactionId and openingDepositEventId are required with openingDeposit.',
        )
      }
      const openingAmount = props.openingDeposit.roundToStorage()
      const amlFlagged = openingAmount.gte(Money.fromDb(AML_TRANSACTION_THRESHOLD))
      account.#balance = openingAmount
      account.addDomainEvent(
        new DepositCompletedEvent({
          eventId: props.openingDepositEventId,
          occurredAt: props.occurredAt,
          accountId: account.#id,
          userId: account.#userId,
          transactionId: props.openingTransactionId,
          amount: openingAmount,
          balanceAfter: openingAmount,
          amlFlagged,
          referenceNote: 'OPENING_BALANCE',
        }),
      )
    }

    return account
  }

  static reconstitute(props: ReconstituteAccountProps): AccountAggregate {
    return new AccountAggregate(props)
  }

  get id(): string {
    return this.#id
  }

  get accountNumber(): string {
    return this.#accountNumber
  }

  get userId(): string {
    return this.#userId
  }

  get accountType(): AccountTypeValue {
    return this.#accountType
  }

  get status(): AccountStatusValue {
    return this.#status
  }

  get currency(): typeof ACCOUNT_CURRENCY {
    return this.#currency
  }

  get balance(): Money {
    return this.#balance
  }

  get overdraftLimit(): Money {
    return this.#overdraftLimit
  }

  get minBalanceFloor(): Money {
    return this.#minBalanceFloor
  }

  get interestRate(): string {
    return this.#interestRate
  }

  get freezeReasonCode(): string | null {
    return this.#freezeReasonCode
  }

  get version(): number {
    return this.#version
  }

  get createdAt(): Date {
    return this.#createdAt
  }

  get updatedAt(): Date {
    return this.#updatedAt
  }

  /**
   * ADR 0005 consumer contract: enforce min(account.overdraft_limit, riskProfile.currentOverdraftLimit)
   * on Current accounts so an overdraft suspension in `risk` blocks further overdraft debits immediately.
   */
  effectiveOverdraftLimit(riskCurrentOverdraftLimit?: Money): Money {
    if (this.#accountType !== AccountType.CURRENT) {
      return Money.zero()
    }
    if (riskCurrentOverdraftLimit === undefined) {
      return this.#overdraftLimit
    }
    assertNonNegativeMoney(riskCurrentOverdraftLimit, 'riskCurrentOverdraftLimit')
    return Money.min(this.#overdraftLimit, riskCurrentOverdraftLimit)
  }

  /**
   * Frozen API contract §6.3:
   * - CURRENT: balance + effectiveOverdraftLimit - pendingHolds
   * - SAVINGS: max(0, balance - minBalanceFloor - pendingHolds)
   */
  availableBalance(pendingHolds: Money, riskCurrentOverdraftLimit?: Money): Money {
    assertNonNegativeMoney(pendingHolds, 'pendingHolds')
    if (this.#accountType === AccountType.CURRENT) {
      return this.#balance
        .plus(this.effectiveOverdraftLimit(riskCurrentOverdraftLimit))
        .minus(pendingHolds)
        .roundToStorage()
    }
    return Money.max(
      Money.zero(),
      this.#balance.minus(this.#minBalanceFloor).minus(pendingHolds),
    ).roundToStorage()
  }

  assertActive(inactiveCode: ErrorCodeValue = ErrorCode.ERR_ACCOUNT_STATE_INVALID): void {
    if (this.#status !== AccountStatus.ACTIVE) {
      throw new DomainError(inactiveCode)
    }
  }

  deposit(input: DepositInput): DepositOutcome {
    this.assertActive()
    if (!input.amount.gt(Money.zero())) {
      throw new DomainError(ErrorCode.ERR_INVALID_DEPOSIT_AMOUNT)
    }
    if (input.amount.gt(Money.fromDb(DEPOSIT_CEILING_AMOUNT))) {
      throw new DomainError(ErrorCode.ERR_DEPOSIT_CEILING_EXCEEDED)
    }

    const amount = input.amount.roundToStorage()
    const amlFlagged = amount.gte(Money.fromDb(AML_TRANSACTION_THRESHOLD))
    this.#balance = this.#balance.plus(amount).roundToStorage()
    this.#version += 1
    this.#updatedAt = input.occurredAt

    this.addDomainEvent(
      new DepositCompletedEvent({
        eventId: input.eventId,
        occurredAt: input.occurredAt,
        accountId: this.#id,
        userId: this.#userId,
        transactionId: input.transactionId,
        amount,
        balanceAfter: this.#balance,
        amlFlagged,
        referenceNote: input.referenceNote,
      }),
    )

    return {
      balanceAfter: this.#balance,
      amlFlagged,
    }
  }

  withdraw(input: WithdrawalInput): WithdrawalOutcome {
    this.assertActive()
    if (!input.amount.gt(Money.zero())) {
      throw new DomainError(ErrorCode.ERR_INVALID_AMOUNT)
    }
    assertNonNegativeMoney(input.dailyWithdrawnSoFar, 'dailyWithdrawnSoFar')

    if (input.dailyWithdrawnSoFar.plus(input.amount).gt(Money.fromDb(DAILY_WITHDRAWAL_LIMIT))) {
      throw new DomainError(ErrorCode.ERR_DAILY_LIMIT_EXCEEDED)
    }

    this.#assertDebitAllowed(input.amount, input.pendingHolds, input.riskCurrentOverdraftLimit)

    const amount = input.amount.roundToStorage()
    const amlFlagged = amount.gte(Money.fromDb(AML_TRANSACTION_THRESHOLD))
    this.#balance = this.#balance.minus(amount).roundToStorage()
    this.#version += 1
    this.#updatedAt = input.occurredAt

    this.addDomainEvent(
      new WithdrawalCompletedEvent({
        eventId: input.eventId,
        occurredAt: input.occurredAt,
        accountId: this.#id,
        userId: this.#userId,
        transactionId: input.transactionId,
        amount,
        balanceAfter: this.#balance,
        amlFlagged,
        referenceNote: input.referenceNote,
      }),
    )

    return {
      balanceAfter: this.#balance,
      amlFlagged,
    }
  }

  debit(input: DebitInput): Money {
    this.assertActive()
    if (!input.amount.gt(Money.zero())) {
      throw new DomainError(ErrorCode.ERR_INVALID_AMOUNT)
    }
    this.#assertDebitAllowed(input.amount, input.pendingHolds, input.riskCurrentOverdraftLimit)

    const amount = input.amount.roundToStorage()
    this.#balance = this.#balance.minus(amount).roundToStorage()
    this.#version += 1
    this.#updatedAt = input.occurredAt
    return this.#balance
  }

  credit(input: CreditInput): Money {
    this.assertActive(input.inactiveErrorCode)
    if (!input.amount.gt(Money.zero())) {
      throw new DomainError(ErrorCode.ERR_INVALID_AMOUNT)
    }

    const amount = input.amount.roundToStorage()
    this.#balance = this.#balance.plus(amount).roundToStorage()
    this.#version += 1
    this.#updatedAt = input.occurredAt
    return this.#balance
  }

  creditMonthlyInterest(input: CreditMonthlyInterestInput): Money {
    this.assertActive()
    if (this.#accountType !== AccountType.SAVINGS) {
      throw new RangeError('Monthly interest applies only to SAVINGS accounts.')
    }

    const interest = calculateMonthlySavingsInterest(input.minDailyBalance)
    if (interest.isZero()) {
      return Money.zero()
    }

    this.#balance = this.#balance.plus(interest).roundToStorage()
    this.#version += 1
    this.#updatedAt = input.occurredAt

    this.addDomainEvent(
      new InterestCreditedEvent({
        eventId: input.eventId,
        occurredAt: input.occurredAt,
        accountId: this.#id,
        userId: this.#userId,
        transactionId: input.transactionId,
        minDailyBalance: input.minDailyBalance.roundToStorage(),
        interestAmount: interest,
        balanceAfter: this.#balance,
      }),
    )

    return interest
  }

  suspendOverdraft(occurredAt: Date): boolean {
    if (this.#accountType !== AccountType.CURRENT || this.#overdraftLimit.isZero()) {
      return false
    }
    this.#overdraftLimit = Money.zero()
    this.#version += 1
    this.#updatedAt = occurredAt
    return true
  }

  freeze(reasonCode: string, occurredAt: Date): void {
    if (this.#status !== AccountStatus.ACTIVE) {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_STATE_INVALID)
    }
    const trimmed = reasonCode.trim()
    if (trimmed.length === 0 || trimmed.length > 64) {
      throw new RangeError('freeze reasonCode must be 1..64 characters.')
    }
    this.#status = AccountStatus.FROZEN
    this.#freezeReasonCode = trimmed
    this.#version += 1
    this.#updatedAt = occurredAt
  }

  unfreeze(occurredAt: Date): void {
    if (this.#status !== AccountStatus.FROZEN) {
      throw new DomainError(ErrorCode.ERR_ACCOUNT_STATE_INVALID)
    }
    this.#status = AccountStatus.ACTIVE
    this.#freezeReasonCode = null
    this.#version += 1
    this.#updatedAt = occurredAt
  }

  #assertDebitAllowed(amount: Money, pendingHolds: Money, riskCurrentOverdraftLimit?: Money): void {
    assertNonNegativeMoney(pendingHolds, 'pendingHolds')
    const projectedBalance = this.#balance.minus(amount).minus(pendingHolds)

    if (this.#accountType === AccountType.CURRENT) {
      const effectiveOverdraft = this.effectiveOverdraftLimit(riskCurrentOverdraftLimit)
      if (projectedBalance.plus(effectiveOverdraft).isNegative()) {
        throw new DomainError(ErrorCode.ERR_INSUFFICIENT_FUNDS)
      }
      return
    }

    if (projectedBalance.minus(this.#minBalanceFloor).isNegative()) {
      throw new DomainError(ErrorCode.ERR_INSUFFICIENT_FUNDS)
    }
  }
}
