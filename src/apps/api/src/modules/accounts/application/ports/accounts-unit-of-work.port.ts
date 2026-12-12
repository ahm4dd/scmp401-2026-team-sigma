import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

export const ACCOUNTS_UNIT_OF_WORK_TOKEN = Symbol('ACCOUNTS_UNIT_OF_WORK_TOKEN')

export interface AccountsUnitOfWorkPort {
  run<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T>
}
