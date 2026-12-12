import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

export const AUTH_UNIT_OF_WORK_TOKEN = Symbol('AUTH_UNIT_OF_WORK_TOKEN')

export interface AuthUnitOfWorkPort {
  run<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T>
}
