import { describe, expect, it, vi } from 'vitest'

import { AccountOverdraftSuspensionAdapter } from '@/modules/accounts/application/services/account-overdraft-suspension.adapter.js'

import type { AccountRepositoryPort } from '@/modules/accounts/application/ports/account.repository.port.js'
import type { AccountsUnitOfWorkPort } from '@/modules/accounts/application/ports/accounts-unit-of-work.port.js'
import type { TransactionContext } from '@/shared-kernel/application/ports/transaction-context.js'

const TX = Object.freeze({}) as TransactionContext

describe('account overdraft suspension adapter (SR-2.4, ADR 0005)', () => {
  it('runs suspendOverdraftForUser inside AccountsUnitOfWork', async () => {
    const unitOfWork: AccountsUnitOfWorkPort = {
      run: vi.fn(async (work) => work(TX)),
    }
    const accountRepository = {
      suspendOverdraftForUser: vi.fn().mockResolvedValue(2),
    } as unknown as AccountRepositoryPort

    const adapter = new AccountOverdraftSuspensionAdapter(unitOfWork, accountRepository)
    const now = new Date('2026-12-12T10:00:00.000Z')
    const count = await adapter.suspendOverdraftForUser('user-1', now)

    expect(count).toBe(2)
    expect(accountRepository.suspendOverdraftForUser).toHaveBeenCalledWith(TX, 'user-1', now)
  })
})
