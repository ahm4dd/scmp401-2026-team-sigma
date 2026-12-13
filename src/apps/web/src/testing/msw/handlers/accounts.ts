import { HttpResponse, http } from 'msw'

import {
  SEEDED_ACCOUNTS,
  SEEDED_TRANSACTIONS,
  createAccountListResponse,
  createDepositResponse,
  createTransactionHistoryResponse,
  createWithdrawalResponse,
} from '@/testing/fixtures/banking.fixtures.js'

import type { components } from '@workspace/api-types'

export function createMyAccountsHandler(
  accounts: readonly components['schemas']['AccountResponse'][] = [SEEDED_ACCOUNTS.aliceCurrent],
) {
  return http.get('*/api/v1/accounts/me', () =>
    HttpResponse.json<components['schemas']['AccountListResponse']>(
      createAccountListResponse(accounts),
      { status: 200 },
    ),
  )
}

export function createAccountDetailHandler(
  account: components['schemas']['AccountResponse'] = SEEDED_ACCOUNTS.aliceCurrent,
) {
  return http.get('*/api/v1/accounts/:accountId', () =>
    HttpResponse.json<components['schemas']['AccountResponse']>(account, {
      status: 200,
      headers: { ETag: `"v${account.version}"` },
    }),
  )
}

export function createTransactionHistoryHandler(
  items: readonly components['schemas']['TransactionHistoryItem'][] = SEEDED_TRANSACTIONS,
) {
  return http.get('*/api/v1/transactions/history', ({ request }) => {
    const url = new URL(request.url)
    const typeFilter = url.searchParams.get('transactionType')
    const statusFilter = url.searchParams.get('status')
    const accountIdFilter = url.searchParams.get('accountId')

    const filtered = items.filter((item) => {
      if (typeFilter && item.transactionType !== typeFilter) {
        return false
      }
      if (statusFilter && item.status !== statusFilter) {
        return false
      }
      if (
        accountIdFilter &&
        item.fromAccountId !== accountIdFilter &&
        item.toAccountId !== accountIdFilter
      ) {
        return false
      }
      return true
    })

    return HttpResponse.json<components['schemas']['TransactionHistoryResponse']>(
      createTransactionHistoryResponse(filtered),
      { status: 200 },
    )
  })
}

export const defaultAccountsHandlers = [
  createMyAccountsHandler(),
  createAccountDetailHandler(),
  createTransactionHistoryHandler(),
  http.post('*/api/v1/accounts', async ({ request }) => {
    const body = (await request.json()) as components['schemas']['CreateAccountRequest']
    const isSavings = body.accountType === 'SAVINGS'
    return HttpResponse.json<components['schemas']['AccountResponse']>(
      {
        ...SEEDED_ACCOUNTS.aliceCurrent,
        accountId: '550e8400-e29b-41d4-a716-446655440099',
        accountNumber: 'SIGMA-000099',
        accountType: body.accountType,
        balance: body.openingDeposit
          ? `${body.openingDeposit}00`.slice(
              0,
              body.openingDeposit.includes('.') ? body.openingDeposit.indexOf('.') + 5 : undefined,
            )
          : '0.0000',
        availableBalance: isSavings ? '150.0000' : '500.0000',
        overdraftLimit: isSavings ? '0.0000' : '500.0000',
        minBalanceFloor: isSavings ? '100.0000' : '0.0000',
        interestRate: isSavings ? '0.0250' : '0.0000',
      },
      { status: 201, headers: { ETag: '"v1"' } },
    )
  }),
  http.post('*/api/v1/accounts/:accountId/deposits', () =>
    HttpResponse.json<components['schemas']['DepositResponse']>(createDepositResponse(), {
      status: 201,
    }),
  ),
  http.post('*/api/v1/accounts/:accountId/withdrawals', () =>
    HttpResponse.json<components['schemas']['WithdrawalResponse']>(createWithdrawalResponse(), {
      status: 201,
    }),
  ),
]
