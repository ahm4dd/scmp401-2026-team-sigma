import {
  AlertTriangleIcon,
  Badge,
  Button,
  PlusIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SpotlightSurface,
} from '@workspace/ui'
import { useState } from 'react'
import { useSearchParams } from 'react-router'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { RollingMoney } from '@/components/rolling-money.js'
import { sumUsdAmounts } from '@/lib/format-money.js'

import { AccountCard } from './components/account-card.js'
import { DepositDialog } from './components/deposit-dialog.js'
import { OpenAccountDialog } from './components/open-account-dialog.js'
import { WithdrawDialog } from './components/withdraw-dialog.js'
import { useMyAccounts } from './hooks/use-accounts.js'

import type { AccountResponse } from './hooks/use-accounts.js'

function renderTierPill(tier: AccountResponse['trustTier'] | undefined) {
  if (!tier) {
    return null
  }
  if (tier === 'LOW' || tier === 'MEDIUM') {
    return (
      <Badge variant="accent" icon={<ShieldCheckIcon size={15} />}>
        Trust Tier · {tier}
      </Badge>
    )
  }
  if (tier === 'HIGH') {
    return (
      <Badge variant="caution" icon={<AlertTriangleIcon size={15} />}>
        Trust Tier · HIGH
      </Badge>
    )
  }
  return (
    <Badge variant="danger" icon={<ShieldAlertIcon size={15} />}>
      Trust Tier · CRITICAL
    </Badge>
  )
}

export function AccountsPage() {
  const accountsQuery = useMyAccounts()
  const [searchParams, setSearchParams] = useSearchParams()

  const [openAccountLocal, setOpenAccountLocal] = useState(false)
  const [depositAccount, setDepositAccount] = useState<AccountResponse | null>(null)
  const [withdrawAccount, setWithdrawAccount] = useState<AccountResponse | null>(null)

  const openAccountOpen = openAccountLocal || searchParams.get('openAccount') === '1'

  const handleCloseOpenAccount = () => {
    setOpenAccountLocal(false)
    if (searchParams.has('openAccount')) {
      const nextParams = new URLSearchParams(searchParams)
      nextParams.delete('openAccount')
      setSearchParams(nextParams, { replace: true })
    }
  }

  const accounts = accountsQuery.data?.data ?? []
  const totalBalance = sumUsdAmounts(accounts.map((acc) => acc.balance))

  return (
    <div className="mx-auto grid w-full max-w-screen-xl grid-cols-12 content-start gap-gutter-lg px-4 py-7 md:px-8">
      <section aria-label="Accounts portfolio" className="col-span-12 flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="font-label text-label-lg text-on-surface-muted">
              Combined Portfolio Balance
            </span>
            <div className="flex flex-wrap items-center gap-3.5">
              <h1 className="font-display text-display-balance text-on-surface">
                <RollingMoney amount={totalBalance} />
              </h1>
              {renderTierPill(accounts[0]?.trustTier)}
            </div>
          </div>
        </div>

        <ProblemDetailsBanner
          problem={accountsQuery.error ?? null}
          action={
            accountsQuery.error ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={accountsQuery.isFetching}
                loadingLabel="Retrying"
                onClick={() => {
                  void accountsQuery.refetch()
                }}
              >
                Retry
              </Button>
            ) : undefined
          }
        />

        {accountsQuery.isPending ? (
          <div role="status" aria-live="polite" className="grid grid-cols-12 gap-gutter-lg">
            <span className="sr-only">Loading accounts</span>
            <div className="col-span-12 h-48 animate-pulse rounded-lg border border-outline bg-surface-card lg:col-span-6" />
            <div className="col-span-12 h-48 animate-pulse rounded-lg border border-outline bg-surface-card lg:col-span-6" />
          </div>
        ) : (
          <div className="grid grid-cols-12 items-stretch gap-gutter-lg">
            {accounts.map((account) => (
              <AccountCard
                key={account.accountId}
                account={account}
                onDeposit={setDepositAccount}
                onWithdraw={setWithdrawAccount}
              />
            ))}

            <SpotlightSurface
              as="article"
              className="col-span-12 flex flex-col items-start justify-between gap-4 rounded-lg border border-dashed border-outline bg-surface-recessed/60 p-7 lg:col-span-6"
            >
              <div className="flex flex-col gap-1">
                <h2 className="font-title text-title-md text-on-surface">
                  Open another SIGMA account
                </h2>
                <p className="text-body-sm text-on-surface-muted">
                  Add a risk-tiered Current account or a 2.50% annual rate Savings account ($100.00
                  minimum opening deposit, $50,000.00 ceiling).
                </p>
              </div>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => setOpenAccountLocal(true)}
                className="gap-1.5"
              >
                <PlusIcon size={15} />
                <span>Open Account</span>
              </Button>
            </SpotlightSurface>
          </div>
        )}
      </section>

      <OpenAccountDialog open={openAccountOpen} onClose={handleCloseOpenAccount} />
      <DepositDialog account={depositAccount} onClose={() => setDepositAccount(null)} />
      <WithdrawDialog account={withdrawAccount} onClose={() => setWithdrawAccount(null)} />
    </div>
  )
}
