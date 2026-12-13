import { AlertCircleIcon, Badge, CheckCircleIcon, LockIcon, SpotlightSurface } from '@workspace/ui'
import { Link } from 'react-router'

import { RollingMoney } from '@/components/rolling-money.js'
import { APP_PATHS, buildAccountDetailPath } from '@/config/app-paths.js'
import { formatInterestRatePercent, formatUsdAmount } from '@/lib/format-money.js'

import type { AccountResponse } from '@/features/accounts/hooks/use-accounts.js'

export interface AccountCardProps {
  readonly account: AccountResponse
  readonly onDeposit: (account: AccountResponse) => void
  readonly onWithdraw: (account: AccountResponse) => void
  readonly showDetailsLink?: boolean
}

function renderAccountStatusBadge(status: AccountResponse['accountStatus']) {
  if (status === 'ACTIVE') {
    return (
      <Badge variant="positive" icon={<CheckCircleIcon size={14} />}>
        ACTIVE
      </Badge>
    )
  }
  if (status === 'FROZEN') {
    return (
      <Badge variant="danger" icon={<LockIcon size={14} />}>
        FROZEN
      </Badge>
    )
  }
  return (
    <Badge variant="neutral" icon={<AlertCircleIcon size={14} />}>
      CLOSED
    </Badge>
  )
}

/**
 * 6-column SpotlightSurface account summary card.
 * Always displays server-authoritative `availableBalance`, enables `Withdraw` on both
 * `CURRENT` and `SAVINGS` accounts when `ACTIVE` (SR-3.1), and renders `RollingMoney`
 * using pure BigInt formatting.
 */
export function AccountCard({
  account,
  onDeposit,
  onWithdraw,
  showDetailsLink = true,
}: AccountCardProps) {
  const isInactive = account.accountStatus !== 'ACTIVE'
  const accountLabel = account.accountType === 'CURRENT' ? 'Current Account' : 'Savings Account'

  return (
    <SpotlightSurface
      as="article"
      aria-label={`${accountLabel} ${account.accountNumber}`}
      className="col-span-12 flex flex-col justify-between gap-5 rounded-lg border border-outline bg-surface-card p-7 whisper-shadow lg:col-span-6"
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h2 className="font-title text-title-md text-on-surface">{accountLabel}</h2>
            <span className="font-mono font-mono-tabular text-mono-md text-on-surface-muted">
              {account.accountNumber}
            </span>
          </div>
          {renderAccountStatusBadge(account.accountStatus)}
        </div>

        <div className="flex flex-col gap-1">
          <span className="font-balance text-balance-card text-on-surface">
            <RollingMoney amount={account.balance} />
          </span>
          <span className="text-body-sm text-on-surface-muted tabular-nums">
            {account.accountType === 'CURRENT'
              ? `Overdraft limit: ${formatUsdAmount(account.overdraftLimit)} · Available: ${formatUsdAmount(account.availableBalance)}`
              : `${formatInterestRatePercent(account.interestRate)} annual rate · Min floor: ${formatUsdAmount(account.minBalanceFloor)} · Available: ${formatUsdAmount(account.availableBalance)}`}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button
          type="button"
          disabled={isInactive}
          onClick={() => onDeposit(account)}
          className="cursor-pointer rounded-full bg-surface-recessed px-3.5 py-1.5 font-label text-label-sm text-on-surface transition-colors duration-tactile ease-tactile hover:bg-primary-tint hover:text-primary active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:pointer-events-none disabled:opacity-50"
        >
          Deposit
        </button>

        <button
          type="button"
          disabled={isInactive}
          onClick={() => onWithdraw(account)}
          className="cursor-pointer rounded-full bg-surface-recessed px-3.5 py-1.5 font-label text-label-sm text-on-surface transition-colors duration-tactile ease-tactile hover:bg-primary-tint hover:text-primary active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:pointer-events-none disabled:opacity-50"
        >
          Withdraw
        </button>

        {isInactive ? (
          <button
            type="button"
            disabled
            className="rounded-full bg-surface-recessed px-3.5 py-1.5 font-label text-label-sm text-on-surface opacity-50"
          >
            Transfer
          </button>
        ) : (
          <Link
            to={`${APP_PATHS.transfers}?fromAccountId=${encodeURIComponent(account.accountId)}`}
            className="rounded-full bg-surface-recessed px-3.5 py-1.5 font-label text-label-sm text-on-surface transition-colors duration-tactile ease-tactile hover:bg-primary-tint hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Transfer
          </Link>
        )}

        {showDetailsLink ? (
          <Link
            to={buildAccountDetailPath(account.accountId)}
            className="ml-auto rounded-sm font-label text-label-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            View details
          </Link>
        ) : null}
      </div>
    </SpotlightSurface>
  )
}
