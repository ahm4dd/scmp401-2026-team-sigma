import { AccountType } from '@/shared-kernel/domain/enums/account-type.enum.js'
import { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

import type { AccountStatusValue } from '@/modules/accounts/domain/accounts.constants.js'
import type { AccountAggregate } from '@/modules/accounts/domain/aggregates/account.aggregate.js'
import type { AccountEligibilityDecision } from '@/modules/risk/application/ports/risk-evaluation.port.js'
import type { AccountTypeValue } from '@/shared-kernel/domain/enums/account-type.enum.js'

export interface AccountSummaryView {
  readonly accountId: string
  readonly accountNumber: string
  readonly userId: string
  readonly accountType: AccountTypeValue
  readonly accountStatus: AccountStatusValue
  readonly currency: 'USD'
  readonly balance: string
  readonly availableBalance: string
  readonly overdraftLimit: string
  readonly minBalanceFloor: string
  readonly interestRate: string
  readonly trustTier: AccountEligibilityDecision['riskTier']
  readonly version: number
  readonly createdAt: string
  readonly updatedAt: string
}

export function fallbackRiskTier(
  account: AccountAggregate,
): AccountEligibilityDecision['riskTier'] {
  if (account.accountType === AccountType.CURRENT) {
    if (account.overdraftLimit.gte(Money.fromDb('500.0000'))) {
      return 'LOW'
    }
    if (account.overdraftLimit.gte(Money.fromDb('200.0000'))) {
      return 'MEDIUM'
    }
  }
  return 'HIGH'
}

export function toAccountSummaryView(
  account: AccountAggregate,
  pendingHolds: Money,
  trustTier: AccountEligibilityDecision['riskTier'],
  riskCurrentOverdraftLimit?: Money,
): AccountSummaryView {
  const effectiveOverdraft = account.effectiveOverdraftLimit(riskCurrentOverdraftLimit)
  return {
    accountId: account.id,
    accountNumber: account.accountNumber,
    userId: account.userId,
    accountType: account.accountType,
    accountStatus: account.status,
    currency: account.currency,
    balance: account.balance.toDb(),
    availableBalance: account.availableBalance(pendingHolds, riskCurrentOverdraftLimit).toDb(),
    overdraftLimit: effectiveOverdraft.toDb(),
    minBalanceFloor: account.minBalanceFloor.toDb(),
    interestRate: account.interestRate,
    trustTier,
    version: account.version,
    createdAt: account.createdAt.toISOString(),
    updatedAt: account.updatedAt.toISOString(),
  }
}
