import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'
import type { Money } from '@/shared-kernel/domain/value-objects/money.vo.js'

export const MERCHANT_REPOSITORY_PORT_TOKEN = Symbol('MERCHANT_REPOSITORY_PORT_TOKEN')

export interface MerchantRecord {
  readonly merchantId: string
  readonly merchantCode: string
  readonly name: string
  readonly category: string
  readonly feeAmount: Money
  readonly currency: 'USD'
  readonly active: boolean
}

export interface ListMerchantsRepoQuery {
  readonly page: number
  readonly pageSize: number
  readonly activeOnly: boolean
  readonly category?: string
}

export interface ListMerchantsRepoResult {
  readonly items: readonly MerchantRecord[]
  readonly total: number
}

export interface MerchantRepositoryPort {
  findById(merchantId: string, tx?: TransactionContext): Promise<MerchantRecord | null>
  findPaginated(query: ListMerchantsRepoQuery): Promise<ListMerchantsRepoResult>
}
