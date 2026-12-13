import {
  AlertTriangleIcon,
  AnimatedCollapse,
  Badge,
  Button,
  PlusIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from '@workspace/ui'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { RollingMoney } from '@/components/rolling-money.js'
import { useCurrentUser } from '@/hooks/use-auth-session.js'
import { formatUsdAmount, sumUsdAmounts } from '@/lib/format-money.js'

import { AccountCard } from './components/account-card.js'
import { DepositDialog } from './components/deposit-dialog.js'
import { OpenAccountDialog } from './components/open-account-dialog.js'
import { TransactionHistoryPanel } from './components/transaction-history-panel.js'
import { WithdrawDialog } from './components/withdraw-dialog.js'
import { useMyAccounts } from './hooks/use-accounts.js'

import type { AccountResponse } from './hooks/use-accounts.js'

function formatUtcDateTime(isoString: string): string {
  const parsed = new Date(isoString)
  if (Number.isNaN(parsed.getTime())) {
    return isoString
  }
  const year = parsed.getUTCFullYear()
  const month = String(parsed.getUTCMonth() + 1).padStart(2, '0')
  const day = String(parsed.getUTCDate()).padStart(2, '0')
  const hours = String(parsed.getUTCHours()).padStart(2, '0')
  const minutes = String(parsed.getUTCMinutes()).padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes} UTC`
}

function renderTrustTierBadge(accounts: readonly AccountResponse[]) {
  const trustTier = accounts[0]?.trustTier
  if (!trustTier) {
    return null
  }
  const currentAccount = accounts.find((acc) => acc.accountType === 'CURRENT')
  const overdraftLabel = currentAccount ? formatUsdAmount(currentAccount.overdraftLimit) : '$0.00'

  switch (trustTier) {
    case 'LOW': {
      return (
        <Badge variant="accent" icon={<ShieldCheckIcon size={15} />}>
          Low Risk · {overdraftLabel} Overdraft Available
        </Badge>
      )
    }
    case 'MEDIUM': {
      return (
        <Badge variant="accent" icon={<ShieldCheckIcon size={15} />}>
          Medium Risk · {overdraftLabel} Overdraft Available
        </Badge>
      )
    }
    case 'HIGH': {
      return (
        <Badge variant="caution" icon={<AlertTriangleIcon size={15} />}>
          High Risk · $0.00 Overdraft · Savings Only
        </Badge>
      )
    }
    case 'CRITICAL': {
      return (
        <Badge variant="danger" icon={<ShieldAlertIcon size={15} />}>
          Critical Risk · Manual KYC Review
        </Badge>
      )
    }
  }
}

export function DashboardPage() {
  const { data: session } = useCurrentUser()
  const accountsQuery = useMyAccounts()
  const [searchParams, setSearchParams] = useSearchParams()

  const [openAccountLocal, setOpenAccountLocal] = useState(false)
  const [depositAccount, setDepositAccount] = useState<AccountResponse | null>(null)
  const [withdrawAccount, setWithdrawAccount] = useState<AccountResponse | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      setNowMs(Date.now())
    }, 30_000)
    return () => {
      window.clearInterval(intervalId)
    }
  }, [])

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

  const recoveryCooldownUntil = session?.user.recoveryCooldownUntil ?? null
  const isCooldownActive =
    recoveryCooldownUntil !== null &&
    !Number.isNaN(Date.parse(recoveryCooldownUntil)) &&
    Date.parse(recoveryCooldownUntil) > nowMs

  return (
    <div className="mx-auto grid w-full max-w-screen-xl grid-cols-12 content-start gap-gutter-lg px-4 py-7 md:px-8">
      {/* 1. Conditional Recovery Cooldown Notice (SR-1.4) */}
      <AnimatedCollapse open={isCooldownActive} className="col-span-12">
        {isCooldownActive && recoveryCooldownUntil ? (
          <div
            role="status"
            className="flex w-full items-center gap-2.5 rounded-full border border-caution-border bg-caution-bg px-4 py-2.5 text-caution"
          >
            <AlertTriangleIcon size={18} className="shrink-0" />
            <p className="text-body-sm text-caution tabular-nums">
              Recovery cooldown active · Outbound transfers &amp; payments limited to{' '}
              <span className="font-mono font-mono-tabular font-medium">$200.00/day</span> until{' '}
              <span className="font-mono font-mono-tabular font-medium">
                {formatUtcDateTime(recoveryCooldownUntil)}
              </span>
              .
            </p>
          </div>
        ) : null}
      </AnimatedCollapse>

      {/* 2. Portfolio Overview & Account Cards */}
      <section aria-label="Portfolio overview" className="col-span-12 flex flex-col gap-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-col gap-1">
            <span className="font-label text-label-lg text-on-surface-muted">Total Balance</span>
            <div className="flex flex-wrap items-center gap-3.5">
              <h1 className="font-display text-display-balance text-on-surface">
                <RollingMoney amount={totalBalance} />
              </h1>
              {renderTrustTierBadge(accounts)}
            </div>
          </div>

          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => setOpenAccountLocal(true)}
            className="gap-1.5"
          >
            <PlusIcon size={15} />
            <span>Open New Account</span>
          </Button>
        </div>

        <ProblemDetailsBanner problem={accountsQuery.error ?? null} />

        {accountsQuery.isPending ? (
          <div role="status" aria-live="polite" className="grid grid-cols-12 gap-gutter-lg">
            <span className="sr-only">Loading accounts</span>
            <div className="col-span-12 h-48 animate-pulse rounded-lg border border-outline bg-surface-card lg:col-span-6" />
            <div className="col-span-12 h-48 animate-pulse rounded-lg border border-outline bg-surface-card lg:col-span-6" />
          </div>
        ) : accounts.length === 0 && !accountsQuery.isError ? (
          <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-outline bg-surface-recessed/60 p-7">
            <h2 className="font-title text-title-md text-on-surface">No accounts yet</h2>
            <p className="text-body-sm text-on-surface-muted">
              Open a risk-evaluated Current or 2.50% APY Savings account to start banking.
            </p>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => setOpenAccountLocal(true)}
            >
              Open Account
            </Button>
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
          </div>
        )}
      </section>

      {/* 3. Recent Transactions Feed */}
      <TransactionHistoryPanel title="Recent Activity" accounts={accounts} pageSize={10} />

      {/* Modals */}
      <OpenAccountDialog open={openAccountOpen} onClose={handleCloseOpenAccount} />
      <DepositDialog account={depositAccount} onClose={() => setDepositAccount(null)} />
      <WithdrawDialog account={withdrawAccount} onClose={() => setWithdrawAccount(null)} />
    </div>
  )
}
