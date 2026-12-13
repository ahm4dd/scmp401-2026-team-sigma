import { ArrowBackIcon, Button, SpotlightSurface } from '@workspace/ui'
import { useState } from 'react'
import { Link, useParams } from 'react-router'

import { MoneyText } from '@/components/money-text.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { APP_PATHS } from '@/config/app-paths.js'
import { formatInterestRatePercent } from '@/lib/format-money.js'

import { AccountCard } from './components/account-card.js'
import { DepositDialog } from './components/deposit-dialog.js'
import { TransactionHistoryPanel } from './components/transaction-history-panel.js'
import { WithdrawDialog } from './components/withdraw-dialog.js'
import { useAccountDetail } from './hooks/use-accounts.js'

import type { AccountResponse } from './hooks/use-accounts.js'

export function AccountDetailPage() {
  const { accountId = '' } = useParams<{ accountId: string }>()
  const detailQuery = useAccountDetail(accountId)

  const [depositAccount, setDepositAccount] = useState<AccountResponse | null>(null)
  const [withdrawAccount, setWithdrawAccount] = useState<AccountResponse | null>(null)

  const account = detailQuery.data ?? null

  return (
    <div className="mx-auto grid w-full max-w-screen-xl grid-cols-12 content-start gap-gutter-lg px-4 py-7 md:px-8">
      <div className="col-span-12 flex items-center justify-between gap-4">
        <Link
          to={APP_PATHS.accounts}
          className="inline-flex items-center gap-1.5 rounded-sm font-label text-label-lg text-on-surface-muted transition-colors hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <ArrowBackIcon size={18} />
          <span>Back to Accounts</span>
        </Link>
      </div>

      {detailQuery.error ? (
        <div className="col-span-12">
          <ProblemDetailsBanner
            problem={detailQuery.error}
            action={
              <div className="flex flex-wrap items-center gap-2.5">
                {detailQuery.error.status !== 403 && detailQuery.error.status !== 404 ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={detailQuery.isFetching}
                    loadingLabel="Retrying"
                    onClick={() => {
                      void detailQuery.refetch()
                    }}
                  >
                    Retry
                  </Button>
                ) : null}
                <Link
                  to={detailQuery.error.status === 403 ? APP_PATHS.dashboard : APP_PATHS.accounts}
                  className="inline-flex h-9 items-center rounded-md border border-outline bg-surface-card px-3 font-label text-label-sm text-on-surface transition-colors hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {detailQuery.error.status === 403 ? 'Back to Dashboard' : 'Back to Accounts'}
                </Link>
              </div>
            }
          />
        </div>
      ) : null}

      {detailQuery.isPending ? (
        <div
          role="status"
          aria-live="polite"
          className="col-span-12 h-52 animate-pulse rounded-lg border border-outline bg-surface-card"
        >
          <span className="sr-only">Loading account details</span>
        </div>
      ) : account ? (
        <>
          <div className="col-span-12 flex flex-col gap-1">
            <h1 className="font-headline text-headline-lg text-on-surface">
              {account.accountType === 'CURRENT' ? 'Current Account' : 'Savings Account'} ·{' '}
              <span className="font-mono font-mono-tabular">{account.accountNumber}</span>
            </h1>
          </div>

          <AccountCard
            account={account}
            onDeposit={setDepositAccount}
            onWithdraw={setWithdrawAccount}
            showDetailsLink={false}
          />

          <SpotlightSurface
            as="section"
            aria-label="Account parameters"
            className="col-span-12 flex flex-col gap-4 rounded-lg border border-outline bg-surface-recessed p-7 lg:col-span-6"
          >
            <h2 className="font-title text-title-md text-on-surface">Account Parameters</h2>
            <dl className="divide-y divide-outline border-y border-outline">
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-body-sm text-on-surface-muted">Account ID</dt>
                <dd className="break-all text-right font-mono font-mono-tabular text-mono-sm text-on-surface">
                  {account.accountId}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-body-sm text-on-surface-muted">Available Balance</dt>
                <dd className="text-right text-mono-md font-semibold text-on-surface">
                  <MoneyText amount={account.availableBalance} />
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-body-sm text-on-surface-muted">Overdraft Limit</dt>
                <dd className="text-right text-mono-md text-on-surface">
                  <MoneyText amount={account.overdraftLimit} />
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-body-sm text-on-surface-muted">Minimum Balance Floor</dt>
                <dd className="text-right text-mono-md text-on-surface">
                  <MoneyText amount={account.minBalanceFloor} />
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-body-sm text-on-surface-muted">Nominal Annual Rate</dt>
                <dd className="text-right font-mono font-mono-tabular text-mono-md text-on-surface">
                  {formatInterestRatePercent(account.interestRate)} (credited monthly)
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-body-sm text-on-surface-muted">Trust Tier</dt>
                <dd className="text-right font-mono font-mono-tabular text-mono-md text-on-surface">
                  {account.trustTier}
                </dd>
              </div>
            </dl>
          </SpotlightSurface>

          <TransactionHistoryPanel
            title="Account Activity"
            accounts={[account]}
            fixedAccountId={account.accountId}
            pageSize={20}
          />
        </>
      ) : null}

      <DepositDialog account={depositAccount} onClose={() => setDepositAccount(null)} />
      <WithdrawDialog account={withdrawAccount} onClose={() => setWithdrawAccount(null)} />
    </div>
  )
}
