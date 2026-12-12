import type { AccountStatusValue } from '@/modules/accounts/domain/accounts.constants.js'
import type { AccountAggregate } from '@/modules/accounts/domain/aggregates/account.aggregate.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { AccountTypeValue } from '@/shared-kernel/domain/enums/account-type.enum.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const ACCOUNT_REPOSITORY_PORT_TOKEN = Symbol('ACCOUNT_REPOSITORY_PORT_TOKEN')

export interface ListAccountsByUserQuery {
  readonly userId: string
  readonly page: number
  readonly pageSize: number
  readonly accountType?: AccountTypeValue
  readonly accountStatus?: AccountStatusValue
}

export interface ListAccountsByUserResult {
  readonly items: readonly AccountAggregate[]
  readonly total: number
}

export interface AccountMutationPatch {
  readonly id: string
  readonly balance: Money
  readonly version: number
  readonly updatedAt: Date
}

export interface AccountStatusMutationPatch {
  readonly id: string
  readonly status: AccountStatusValue
  readonly freezeReasonCode: string | null
  readonly version: number
  readonly updatedAt: Date
}

export interface UpsertDailyBalanceInput {
  readonly accountId: string
  readonly balanceDateUtc: string
  readonly balanceAfter: Money
  readonly recordedAt: Date
}

export interface AccountRepositoryPort {
  findById(accountId: string): Promise<AccountAggregate | null>
  findByAccountNumber(
    accountNumber: string,
    tx?: TransactionContext,
  ): Promise<AccountAggregate | null>
  findIdByAccountNumber(accountNumber: string, tx?: TransactionContext): Promise<string | null>
  findByIdForUpdate(tx: TransactionContext, accountId: string): Promise<AccountAggregate | null>
  findByIdsForUpdate(
    tx: TransactionContext,
    accountIds: readonly string[],
  ): Promise<ReadonlyMap<string, AccountAggregate>>
  findAllByUserId(userId: string): Promise<readonly AccountAggregate[]>
  findByUserIdPaginated(query: ListAccountsByUserQuery): Promise<ListAccountsByUserResult>
  findAccountIdsByUserId(userId: string, tx?: TransactionContext): Promise<readonly string[]>
  /** Number of the user's accounts with `status = FROZEN`, read in `tx` (ADR 0015). */
  countFrozenByUserId(tx: TransactionContext, userId: string): Promise<number>
  create(tx: TransactionContext, account: AccountAggregate): Promise<void>
  setOpeningBalance(tx: TransactionContext, account: AccountAggregate): Promise<void>
  updateBalanceAndVersion(
    tx: TransactionContext,
    patch: AccountMutationPatch,
    expectedVersion: number,
  ): Promise<void>
  updateStatusAndVersion(
    tx: TransactionContext,
    patch: AccountStatusMutationPatch,
    expectedVersion: number,
  ): Promise<void>
  upsertDailyBalance(tx: TransactionContext, input: UpsertDailyBalanceInput): Promise<void>
  suspendOverdraftForUser(tx: TransactionContext, userId: string, updatedAt: Date): Promise<number>
}
