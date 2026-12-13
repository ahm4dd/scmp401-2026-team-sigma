import {
  AlertCircleIcon,
  Badge,
  Button,
  CheckCircleIcon,
  ClockIcon,
  SlidingTabs,
  SpotlightSurface,
} from '@workspace/ui'
import { useState } from 'react'
import { Link } from 'react-router'

import { MoneyText } from '@/components/money-text.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { buildTransferReceiptPath } from '@/config/app-paths.js'
import { useTransactionHistory } from '@/features/accounts/hooks/use-accounts.js'
import { compareUsdAmounts, formatUsdAmount } from '@/lib/format-money.js'

import type {
  AccountResponse,
  TransactionHistoryItem,
  TransactionStatus,
  TransactionType,
} from '@/features/accounts/hooks/use-accounts.js'

type TypeFilterValue = 'ALL' | 'DEPOSIT' | 'WITHDRAWAL' | 'TRANSFER' | 'PAYMENT' | 'INTEREST'
type StatusFilterValue = 'ALL' | TransactionStatus

const TYPE_FILTER_OPTIONS: readonly { readonly value: TypeFilterValue; readonly label: string }[] =
  [
    { value: 'ALL', label: 'All' },
    { value: 'DEPOSIT', label: 'Deposits' },
    { value: 'WITHDRAWAL', label: 'Withdrawals' },
    { value: 'TRANSFER', label: 'Transfers' },
    { value: 'PAYMENT', label: 'Payments' },
    { value: 'INTEREST', label: 'Interest' },
  ]

function formatShortUtcDate(isoString: string): string {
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

function toUtcStartIso(dateInput: string): string | undefined {
  return dateInput ? `${dateInput}T00:00:00.000Z` : undefined
}

function toUtcEndIso(dateInput: string): string | undefined {
  return dateInput ? `${dateInput}T23:59:59.999Z` : undefined
}

function renderStatusBadge(status: TransactionHistoryItem['status']) {
  if (status === 'COMPLETED') {
    return (
      <Badge variant="positive" icon={<CheckCircleIcon size={13} />}>
        COMPLETED
      </Badge>
    )
  }
  if (status === 'PENDING_SETTLEMENT') {
    return (
      <Badge variant="caution" icon={<ClockIcon size={13} />}>
        PENDING_SETTLEMENT
      </Badge>
    )
  }
  return (
    <Badge variant="danger" icon={<AlertCircleIcon size={13} />}>
      {status}
    </Badge>
  )
}

function describeTransaction(
  tx: TransactionHistoryItem,
  accountNumberById: ReadonlyMap<string, string>,
): { readonly title: string; readonly subtitle: string; readonly isCredit: boolean } {
  const fromLabel = tx.fromAccountId
    ? (accountNumberById.get(tx.fromAccountId) ?? tx.fromAccountId)
    : null
  const toLabel = tx.toAccountId ? (accountNumberById.get(tx.toAccountId) ?? tx.toAccountId) : null

  switch (tx.transactionType) {
    case 'DEPOSIT': {
      return {
        title: tx.referenceNote ?? 'Cash / External Deposit',
        subtitle: toLabel ? `Credited to ${toLabel}` : 'Deposit',
        isCredit: true,
      }
    }
    case 'INTEREST': {
      return {
        title: tx.referenceNote ?? 'Monthly Savings Interest',
        subtitle: toLabel ? `Credited to ${toLabel}` : 'Interest posting',
        isCredit: true,
      }
    }
    case 'WITHDRAWAL': {
      return {
        title: tx.referenceNote ?? 'Account Withdrawal',
        subtitle: fromLabel ? `Debited from ${fromLabel}` : 'Withdrawal',
        isCredit: false,
      }
    }
    case 'PAYMENT': {
      const feeSuffix =
        compareUsdAmounts(tx.feeAmount, '0.0000') > 0
          ? ` · Fee ${formatUsdAmount(tx.feeAmount)}`
          : ''
      return {
        title: tx.invoiceReference
          ? `Merchant Payment · ${tx.invoiceReference}`
          : 'Merchant Payment',
        subtitle: fromLabel ? `From ${fromLabel}${feeSuffix}` : `Bill payment${feeSuffix}`,
        isCredit: false,
      }
    }
    case 'TRANSFER': {
      const isIncomingOnly =
        tx.fromAccountId !== null &&
        !accountNumberById.has(tx.fromAccountId) &&
        tx.toAccountId !== null &&
        accountNumberById.has(tx.toAccountId)
      return {
        title: tx.referenceNote ?? (isIncomingOnly ? 'Incoming Transfer' : 'Account Transfer'),
        subtitle:
          fromLabel && toLabel ? `${fromLabel} → ${toLabel}` : (toLabel ?? fromLabel ?? 'Transfer'),
        isCredit: isIncomingOnly,
      }
    }
  }
}

export interface TransactionHistoryPanelProps {
  readonly title: string
  readonly accounts: readonly AccountResponse[]
  readonly fixedAccountId?: string
  readonly pageSize?: number
}

/**
 * Filterable, cursor-paginated transaction ledger table + mobile card list shared by
 * Dashboard, Activity, and Account Detail views within `features/accounts/`.
 *
 * Note: Only `TRANSFER` rows link to `/receipts/transfer/:transferId` because `transferId`
 * aliases `ledger_transactions.transaction_id`. `PAYMENT` rows render inline invoice/fee
 * details because `GET /api/v1/payments/:paymentId` expects `payment_holds.payment_id`
 * which is not exposed on `TransactionHistoryItem` in the frozen v1 contract.
 */
export function TransactionHistoryPanel({
  title,
  accounts,
  fixedAccountId,
  pageSize = 20,
}: TransactionHistoryPanelProps) {
  const [typeFilter, setTypeFilter] = useState<TypeFilterValue>('ALL')
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>('ALL')
  const [accountFilter, setAccountFilter] = useState<string>('ALL')
  const [fromDate, setFromDate] = useState<string>('')
  const [toDate, setToDate] = useState<string>('')
  const [cursor, setCursor] = useState<string | undefined>()

  const activeAccountId = fixedAccountId ?? (accountFilter === 'ALL' ? undefined : accountFilter)
  const activeType: TransactionType | undefined = typeFilter === 'ALL' ? undefined : typeFilter
  const activeStatus: TransactionStatus | undefined =
    statusFilter === 'ALL' ? undefined : statusFilter

  const historyQuery = useTransactionHistory({
    accountId: activeAccountId,
    transactionType: activeType,
    status: activeStatus,
    from: toUtcStartIso(fromDate),
    to: toUtcEndIso(toDate),
    cursor,
    pageSize,
  })

  const accountNumberById = new Map(accounts.map((acc) => [acc.accountId, acc.accountNumber]))

  const handleResetFilters = () => {
    setTypeFilter('ALL')
    setStatusFilter('ALL')
    setAccountFilter('ALL')
    setFromDate('')
    setToDate('')
    setCursor(undefined)
  }

  const transactions = historyQuery.data?.data ?? []

  return (
    <SpotlightSurface
      as="section"
      aria-label={title}
      className="col-span-12 flex flex-col gap-5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-headline text-headline-md text-on-surface">{title}</h2>

        <div className="flex flex-wrap items-center gap-3">
          <SlidingTabs<TypeFilterValue>
            ariaLabel="Filter by transaction type"
            variant="pills"
            value={typeFilter}
            onChange={(next) => {
              setTypeFilter(next)
              setCursor(undefined)
            }}
            options={TYPE_FILTER_OPTIONS}
          />

          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(event) => {
              setStatusFilter(event.target.value as StatusFilterValue)
              setCursor(undefined)
            }}
            className="h-9 rounded-md border border-input-border bg-surface-card pr-8 pl-3 font-label text-label-sm text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
          >
            <option value="ALL">All statuses</option>
            <option value="COMPLETED">Completed</option>
            <option value="PENDING_SETTLEMENT">Pending Settlement</option>
            <option value="FAILED">Failed</option>
            <option value="REVERSED">Reversed</option>
          </select>

          {fixedAccountId ? null : (
            <select
              aria-label="Filter by account"
              value={accountFilter}
              onChange={(event) => {
                setAccountFilter(event.target.value)
                setCursor(undefined)
              }}
              className="h-9 rounded-md border border-input-border bg-surface-card pr-8 pl-3 font-label text-label-sm text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
            >
              <option value="ALL">All accounts</option>
              {accounts.map((account) => (
                <option key={account.accountId} value={account.accountId}>
                  {account.accountType === 'CURRENT' ? 'Current' : 'Savings'} ·{' '}
                  {account.accountNumber}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* UTC Date Range Filters */}
      <div className="flex flex-wrap items-end gap-3 border-b border-surface-recessed pb-4">
        <label className="flex flex-col gap-1">
          <span className="font-label text-label-sm text-on-surface-muted">From date (UTC)</span>
          <input
            type="date"
            aria-label="From date (UTC)"
            value={fromDate}
            onChange={(event) => {
              setFromDate(event.target.value)
              setCursor(undefined)
            }}
            className="h-9 rounded-md border border-input-border bg-surface-card px-3 font-mono font-mono-tabular text-mono-sm text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="font-label text-label-sm text-on-surface-muted">To date (UTC)</span>
          <input
            type="date"
            aria-label="To date (UTC)"
            value={toDate}
            onChange={(event) => {
              setToDate(event.target.value)
              setCursor(undefined)
            }}
            className="h-9 rounded-md border border-input-border bg-surface-card px-3 font-mono font-mono-tabular text-mono-sm text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
          />
        </label>

        {typeFilter !== 'ALL' ||
        statusFilter !== 'ALL' ||
        (!fixedAccountId && accountFilter !== 'ALL') ||
        fromDate !== '' ||
        toDate !== '' ||
        cursor !== undefined ? (
          <Button type="button" variant="ghost" size="sm" onClick={handleResetFilters}>
            Reset Filters
          </Button>
        ) : null}
      </div>

      <ProblemDetailsBanner
        problem={historyQuery.error ?? null}
        action={
          historyQuery.error ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={historyQuery.isFetching}
              loadingLabel="Retrying"
              onClick={() => {
                void historyQuery.refetch()
              }}
            >
              Retry
            </Button>
          ) : undefined
        }
      />

      {historyQuery.isPending ? (
        <div role="status" aria-live="polite" className="flex flex-col gap-3 py-4">
          <span className="sr-only">Loading transactions</span>
          <div className="h-10 animate-pulse rounded-md bg-surface-recessed" />
          <div className="h-10 animate-pulse rounded-md bg-surface-recessed" />
          <div className="h-10 animate-pulse rounded-md bg-surface-recessed" />
        </div>
      ) : historyQuery.isError ? null : transactions.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <p className="text-body-md text-on-surface-muted">
            No transactions match the selected filters.
          </p>
          <Button type="button" variant="secondary" size="sm" onClick={handleResetFilters}>
            Reset Filters
          </Button>
        </div>
      ) : (
        <>
          {/* Mobile Stacked Activity Cards (< md, annotations.md §2.2) */}
          <ul className="flex flex-col divide-y divide-surface-recessed md:hidden">
            {transactions.map((tx) => {
              const summary = describeTransaction(tx, accountNumberById)
              const isNonPosted = tx.status === 'FAILED' || tx.status === 'REVERSED'
              const receiptHref =
                tx.transactionType === 'TRANSFER'
                  ? buildTransferReceiptPath(tx.transactionId)
                  : null
              const amountPrefix = isNonPosted ? '' : summary.isCredit ? '+' : '-'

              return (
                <li key={tx.transactionId} className="flex flex-col gap-2 py-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      {receiptHref ? (
                        <Link
                          to={receiptHref}
                          className="w-fit rounded-sm text-body-md font-medium text-on-surface underline-offset-2 transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        >
                          {summary.title}
                        </Link>
                      ) : (
                        <span className="text-body-md font-medium text-on-surface">
                          {summary.title}
                        </span>
                      )}
                      <span className="text-body-sm text-on-surface-muted">
                        {summary.subtitle}
                        {tx.amlFlagged ? ' · AML Flagged' : ''}
                      </span>
                    </div>
                    <span
                      className={`shrink-0 text-right text-mono-md whitespace-nowrap ${
                        isNonPosted
                          ? 'text-on-surface-muted line-through'
                          : summary.isCredit
                            ? 'text-success'
                            : 'text-on-surface'
                      }`}
                    >
                      <MoneyText amount={tx.totalAmount} prefix={amountPrefix} />
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-mono-tabular text-mono-sm text-on-surface-muted">
                      {formatShortUtcDate(tx.createdAt)}
                    </span>
                    <div className="flex items-center gap-2">
                      {renderStatusBadge(tx.status)}
                      {tx.balanceAfter === null ? null : (
                        <span className="text-mono-sm text-on-surface-muted">
                          Bal <MoneyText amount={tx.balanceAfter} />
                        </span>
                      )}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>

          {/* Desktop Ledger Table (>= md) */}
          <div
            tabIndex={0}
            aria-label="Transaction history table"
            className="hidden overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary md:block"
          >
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-surface-recessed text-on-surface-muted">
                  <th scope="col" className="pr-4 pb-2.5 font-label text-label-sm font-medium">
                    Date (UTC)
                  </th>
                  <th scope="col" className="px-4 pb-2.5 font-label text-label-sm font-medium">
                    Transaction &amp; Details
                  </th>
                  <th scope="col" className="px-4 pb-2.5 font-label text-label-sm font-medium">
                    Status
                  </th>
                  <th
                    scope="col"
                    className="px-4 pb-2.5 text-right font-label text-label-sm font-medium"
                  >
                    Amount
                  </th>
                  <th
                    scope="col"
                    className="pb-2.5 pl-4 text-right font-label text-label-sm font-medium"
                  >
                    Balance After
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-surface-recessed">
                {transactions.map((tx) => {
                  const summary = describeTransaction(tx, accountNumberById)
                  const isNonPosted = tx.status === 'FAILED' || tx.status === 'REVERSED'
                  const receiptHref =
                    tx.transactionType === 'TRANSFER'
                      ? buildTransferReceiptPath(tx.transactionId)
                      : null
                  const amountPrefix = isNonPosted ? '' : summary.isCredit ? '+' : '-'

                  return (
                    <tr
                      key={tx.transactionId}
                      className="transition-colors duration-tactile ease-tactile hover:bg-surface-recessed/55"
                    >
                      <td className="py-3.5 pr-4 font-mono font-mono-tabular text-mono-sm whitespace-nowrap text-on-surface-muted">
                        {formatShortUtcDate(tx.createdAt)}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex flex-col gap-0.5">
                          {receiptHref ? (
                            <Link
                              to={receiptHref}
                              className="w-fit rounded-sm text-body-md font-medium text-on-surface underline-offset-2 transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                            >
                              {summary.title}
                            </Link>
                          ) : (
                            <span className="text-body-md font-medium text-on-surface">
                              {summary.title}
                            </span>
                          )}
                          <span className="text-body-sm text-on-surface-muted">
                            {summary.subtitle}
                            {tx.amlFlagged ? ' · AML Flagged' : ''}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3.5">{renderStatusBadge(tx.status)}</td>
                      <td
                        className={`px-4 py-3.5 text-right text-mono-md whitespace-nowrap ${
                          isNonPosted
                            ? 'text-on-surface-muted line-through'
                            : summary.isCredit
                              ? 'text-success'
                              : 'text-on-surface'
                        }`}
                      >
                        <MoneyText amount={tx.totalAmount} prefix={amountPrefix} />
                      </td>
                      <td className="py-3.5 pl-4 text-right text-mono-md whitespace-nowrap text-on-surface">
                        {tx.balanceAfter === null ? '—' : <MoneyText amount={tx.balanceAfter} />}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {historyQuery.data?.hasMore || cursor !== undefined ? (
            <div className="flex items-center justify-between border-t border-surface-recessed pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={cursor === undefined || historyQuery.isFetching}
                onClick={() => setCursor(undefined)}
              >
                Reset Page
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={!historyQuery.data?.hasMore || !historyQuery.data?.nextCursor}
                loading={historyQuery.isFetching}
                loadingLabel="Loading"
                onClick={() => {
                  if (historyQuery.data?.nextCursor) {
                    setCursor(historyQuery.data.nextCursor)
                  }
                }}
              >
                Next Page
              </Button>
            </div>
          ) : null}
        </>
      )}
    </SpotlightSurface>
  )
}
