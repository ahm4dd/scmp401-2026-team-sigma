import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

export const ADMIN_UNIT_OF_WORK_TOKEN = Symbol('ADMIN_UNIT_OF_WORK_TOKEN')

/**
 * Write transaction owned by `admin` on the application pool (`sigma_app`). Reporting reads stay
 * on the read-only `sigma_reporting` pool (ADR 0003); this port only carries the audit append of a
 * report view or export through `OutboxWriterPort` (DR-4, SR-4.2, ADR 0005).
 */
export interface AdminUnitOfWorkPort {
  run<T>(work: (tx: TransactionContext) => Promise<T>): Promise<T>
}
