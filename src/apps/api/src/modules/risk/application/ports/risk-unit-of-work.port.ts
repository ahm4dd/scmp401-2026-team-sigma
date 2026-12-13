import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

export const RISK_UNIT_OF_WORK_TOKEN = Symbol('RISK_UNIT_OF_WORK_TOKEN')

/**
 * Risk-owned transaction boundary (ADR 0007 locking/timeout rules; not the accounts
 * `UnitOfWork`, which ADR 0007 reserves for balance mutations).
 *
 * `run` opens one READ COMMITTED transaction with `lock_timeout` set, passes its
 * {@link TransactionContext} to `work`, and commits only if `work` resolves. Every write that must
 * be atomic with a risk-profile change (profile row, EL/NRP snapshot rows, outbox events) takes
 * that context. Lock timeout, deadlock and serialization failures surface as
 * `ERR_CONCURRENT_TX_CONFLICT`; any other driver failure as `ERR_TX_ROLLBACK`.
 */
export interface RiskUnitOfWorkPort {
  run<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T>
}
