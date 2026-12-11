import { DomainEvent } from '@/shared-kernel/domain/events/domain-event.base.js'

import type { AccountTypeValue } from '@/shared-kernel/domain/enums/account-type.enum.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export interface AccountCreatedEventPayload {
  readonly eventId: string
  readonly occurredAt: Date
  readonly accountId: string
  readonly accountNumber: string
  readonly userId: string
  readonly accountType: AccountTypeValue
  readonly overdraftLimit: Money
  readonly minBalanceFloor: Money
  readonly interestRate: string
  readonly openingDeposit: Money | null
}

export class AccountCreatedEvent extends DomainEvent {
  readonly accountId: string
  readonly accountNumber: string
  readonly userId: string
  readonly accountType: AccountTypeValue
  readonly overdraftLimit: Money
  readonly minBalanceFloor: Money
  readonly interestRate: string
  readonly openingDeposit: Money | null

  constructor(payload: AccountCreatedEventPayload) {
    super({ eventId: payload.eventId, occurredAt: payload.occurredAt })
    this.accountId = payload.accountId
    this.accountNumber = payload.accountNumber
    this.userId = payload.userId
    this.accountType = payload.accountType
    this.overdraftLimit = payload.overdraftLimit
    this.minBalanceFloor = payload.minBalanceFloor
    this.interestRate = payload.interestRate
    this.openingDeposit = payload.openingDeposit
  }
}
