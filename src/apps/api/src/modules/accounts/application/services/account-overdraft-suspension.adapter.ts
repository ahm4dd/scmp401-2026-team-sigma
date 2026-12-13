import { Inject, Injectable } from '@nestjs/common'

import { ACCOUNT_REPOSITORY_PORT_TOKEN } from '@/modules/accounts/application/ports/account.repository.port.js'
import { ACCOUNTS_UNIT_OF_WORK_TOKEN } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'

import type { AccountOverdraftSuspensionPort } from '@/modules/accounts/application/ports/account-overdraft-suspension.port.js'
import type { AccountRepositoryPort } from '@/modules/accounts/application/ports/account.repository.port.js'
import type { AccountsUnitOfWorkPort } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'

/**
 * Transaction-backed adapter implementing `AccountOverdraftSuspensionPort` for outbox consumer
 * delivery (SR-2.4, ADR 0005).
 */
@Injectable()
export class AccountOverdraftSuspensionAdapter implements AccountOverdraftSuspensionPort {
  constructor(
    @Inject(ACCOUNTS_UNIT_OF_WORK_TOKEN)
    private readonly unitOfWork: AccountsUnitOfWorkPort,
    @Inject(ACCOUNT_REPOSITORY_PORT_TOKEN)
    private readonly accountRepository: AccountRepositoryPort,
  ) {}

  async suspendOverdraftForUser(userId: string, occurredAt: Date): Promise<number> {
    return this.unitOfWork.run((tx) =>
      this.accountRepository.suspendOverdraftForUser(tx, userId, occurredAt),
    )
  }
}
