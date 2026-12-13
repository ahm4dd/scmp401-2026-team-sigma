import { uuidV4Schema } from '@workspace/contracts/common'
import {
  AlertCircleIcon,
  Badge,
  Button,
  CheckCircleIcon,
  ClockIcon,
  Input,
  Label,
  ShieldAlertIcon,
  SlidingTabs,
  SpotlightSurface,
} from '@workspace/ui'
import { useState } from 'react'
import { Link } from 'react-router'

import { MoneyText } from '@/components/money-text.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { buildAdminAccountsPath, buildTransferReceiptPath } from '@/config/app-paths.js'
import { useCrossAccountTransactionsQuery } from '@/features/admin/hooks/use-admin-reports.js'
import {
  formatUtcDateTimeSeconds,
  toUtcEndIso,
  toUtcStartIso,
  truncateId,
} from '@/features/admin/lib/admin-format.js'

import type {
  TransactionHistoryItem,
  TransactionStatus,
  TransactionType,
} from '@/features/admin/hooks/use-admin-reports.js'
import type { FormEvent } from 'react'

type TxTypeFilterValue = 'ALL' | TransactionType
type TxStatusFilterValue = 'ALL' | TransactionStatus

const TX_TYPE_FILTER_OPTIONS: readonly {
  readonly value: TxTypeFilterValue
  readonly label: string
}[] = [
  { value: 'ALL', label: 'All' },
  { value: 'DEPOSIT', label: 'Deposits' },
  { value: 'WITHDRAWAL', label: 'Withdrawals' },
  { value: 'TRANSFER', label: 'Transfers' },
  { value: 'PAYMENT', label: 'Payments' },
  { value: 'INTEREST', label: 'Interest' },
]

function renderTxStatusBadge(status: TransactionHistoryItem['status']) {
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

export function CrossAccountLedgerPanel() {
  const [accountIdDraft, setAccountIdDraft] = useState('')
  const [appliedAccountId, setAppliedAccountId] = useState<string | undefined>()
  const [accountIdError, setAccountIdError] = useState<string | null>(null)
  const [ledgerType, setLedgerType] = useState<TxTypeFilterValue>('ALL')
  const [ledgerStatus, setLedgerStatus] = useState<TxStatusFilterValue>('ALL')
  const [ledgerFrom, setLedgerFrom] = useState('')
  const [ledgerTo, setLedgerTo] = useState('')
  const [ledgerCursorStack, setLedgerCursorStack] = useState<readonly string[]>([])

  const currentLedgerCursor = ledgerCursorStack.at(-1)

  const ledgerQuery = useCrossAccountTransactionsQuery({
    accountId: appliedAccountId,
    transactionType: ledgerType === 'ALL' ? undefined : ledgerType,
    status: ledgerStatus === 'ALL' ? undefined : ledgerStatus,
    from: toUtcStartIso(ledgerFrom),
    to: toUtcEndIso(ledgerTo),
    cursor: currentLedgerCursor,
    pageSize: 20,
    enabled: true,
  })

  const handleApplyAccountFilter = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = accountIdDraft.trim()
    if (trimmed.length === 0) {
      setAccountIdError(null)
      setAppliedAccountId(undefined)
      setLedgerCursorStack([])
      return
    }
    const parsed = uuidV4Schema.safeParse(trimmed)
    if (!parsed.success) {
      setAccountIdError('Enter a valid account UUID v4 to filter ledger entries.')
      return
    }
    setAccountIdError(null)
    setAppliedAccountId(parsed.data)
    setLedgerCursorStack([])
  }

  const resetLedgerFilters = () => {
    setAccountIdDraft('')
    setAppliedAccountId(undefined)
    setAccountIdError(null)
    setLedgerType('ALL')
    setLedgerStatus('ALL')
    setLedgerFrom('')
    setLedgerTo('')
    setLedgerCursorStack([])
  }

  const ledgerItems = ledgerQuery.data?.data ?? []

  return (
    <SpotlightSurface
      as="section"
      aria-label="Cross-account ledger transactions"
      className="flex flex-col gap-5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow"
    >
      {/* Cross-Account Ledger Filter Bar */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <form
              onSubmit={handleApplyAccountFilter}
              className="flex flex-wrap items-end gap-2"
              noValidate
            >
              <div className="flex flex-col gap-1">
                <Label htmlFor="ledger-account-id">Account UUID</Label>
                <Input
                  id="ledger-account-id"
                  type="text"
                  value={accountIdDraft}
                  aria-invalid={Boolean(accountIdError)}
                  aria-describedby={accountIdError ? 'ledger-account-id-error' : undefined}
                  onChange={(event) => {
                    const nextValue = event.target.value
                    setAccountIdDraft(nextValue)
                    setAccountIdError(null)
                    if (nextValue.trim().length === 0 && appliedAccountId !== undefined) {
                      setAppliedAccountId(undefined)
                      setLedgerCursorStack([])
                    }
                  }}
                  placeholder="Filter by account UUID…"
                  className="h-9 w-64 font-mono font-mono-tabular text-mono-sm"
                />
              </div>
              <Button type="submit" variant="secondary" size="sm">
                Filter UUID
              </Button>
            </form>

            <div className="flex flex-col gap-1">
              <Label htmlFor="ledger-status-select">Status</Label>
              <select
                id="ledger-status-select"
                value={ledgerStatus}
                onChange={(event) => {
                  setLedgerStatus(event.target.value as TxStatusFilterValue)
                  setLedgerCursorStack([])
                }}
                className="h-9 rounded-md border border-input-border bg-surface-card pr-8 pl-3 font-label text-label-sm text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
              >
                <option value="ALL">All statuses</option>
                <option value="COMPLETED">COMPLETED</option>
                <option value="PENDING_SETTLEMENT">PENDING_SETTLEMENT</option>
                <option value="FAILED">FAILED</option>
                <option value="REVERSED">REVERSED</option>
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="ledger-from-date">From (UTC)</Label>
              <Input
                id="ledger-from-date"
                type="date"
                value={ledgerFrom}
                onChange={(event) => {
                  setLedgerFrom(event.target.value)
                  setLedgerCursorStack([])
                }}
                className="h-9 w-40 font-mono font-mono-tabular text-mono-sm"
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="ledger-to-date">To (UTC)</Label>
              <Input
                id="ledger-to-date"
                type="date"
                value={ledgerTo}
                onChange={(event) => {
                  setLedgerTo(event.target.value)
                  setLedgerCursorStack([])
                }}
                className="h-9 w-40 font-mono font-mono-tabular text-mono-sm"
              />
            </div>
          </div>

          <SlidingTabs<TxTypeFilterValue>
            ariaLabel="Filter ledger by transaction type"
            variant="pills"
            value={ledgerType}
            onChange={(next) => {
              setLedgerType(next)
              setLedgerCursorStack([])
            }}
            options={TX_TYPE_FILTER_OPTIONS}
          />
        </div>

        {accountIdError ? (
          <p id="ledger-account-id-error" role="alert" className="text-body-sm text-error">
            {accountIdError}
          </p>
        ) : null}
      </div>

      {ledgerQuery.error ? (
        <ProblemDetailsBanner
          problem={ledgerQuery.error}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={resetLedgerFilters}>
                Reset Filters
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                loading={ledgerQuery.isFetching}
                loadingLabel="Retrying"
                onClick={() => {
                  void ledgerQuery.refetch()
                }}
              >
                Retry
              </Button>
            </div>
          }
        />
      ) : null}

      {ledgerQuery.isPending ? (
        <div
          role="status"
          aria-live="polite"
          className="h-48 animate-pulse rounded-md bg-surface-recessed/60"
        >
          <span className="sr-only">Loading cross-account ledger transactions</span>
        </div>
      ) : ledgerItems.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <p className="text-body-md text-on-surface-muted">
            No ledger transactions match the selected filters.
          </p>
          <Button type="button" variant="secondary" size="sm" onClick={resetLedgerFilters}>
            Reset Filters
          </Button>
        </div>
      ) : (
        <div
          role="region"
          tabIndex={0}
          aria-label="Cross-account ledger transactions table"
          className="overflow-x-auto rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-surface-recessed text-on-surface-muted">
                <th
                  scope="col"
                  className="pr-3 pb-2.5 font-label text-label-sm font-medium whitespace-nowrap"
                >
                  Timestamp (UTC)
                </th>
                <th
                  scope="col"
                  className="px-3 pb-2.5 font-label text-label-sm font-medium whitespace-nowrap"
                >
                  Type &amp; Status
                </th>
                <th
                  scope="col"
                  className="px-3 pb-2.5 font-label text-label-sm font-medium whitespace-nowrap"
                >
                  Accounts
                </th>
                <th
                  scope="col"
                  className="px-3 pb-2.5 font-label text-label-sm font-medium whitespace-nowrap"
                >
                  Reference / Invoice
                </th>
                <th
                  scope="col"
                  className="px-3 pb-2.5 text-right font-label text-label-sm font-medium whitespace-nowrap"
                >
                  Total Amount
                </th>
                <th
                  scope="col"
                  className="pb-2.5 pl-3 text-right font-label text-label-sm font-medium whitespace-nowrap"
                >
                  Receipt
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-recessed">
              {ledgerItems.map((tx) => (
                <tr
                  key={tx.transactionId}
                  className="transition-colors hover:bg-surface-recessed/50"
                >
                  <td className="py-3 pr-3 font-mono font-mono-tabular text-mono-sm whitespace-nowrap text-on-surface-muted">
                    {formatUtcDateTimeSeconds(tx.createdAt)}
                  </td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="neutral">{tx.transactionType}</Badge>
                      {renderTxStatusBadge(tx.status)}
                      {tx.amlFlagged ? (
                        <Badge variant="caution" icon={<ShieldAlertIcon size={12} />}>
                          AML Flagged
                        </Badge>
                      ) : null}
                    </div>
                  </td>
                  <td className="px-3 py-3 whitespace-nowrap">
                    <div className="flex flex-col gap-0.5 font-mono font-mono-tabular text-mono-sm">
                      {tx.fromAccountId ? (
                        <span>
                          From:{' '}
                          <Link
                            to={buildAdminAccountsPath({ accountId: tx.fromAccountId })}
                            className="text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          >
                            {truncateId(tx.fromAccountId)}
                          </Link>
                        </span>
                      ) : null}
                      {tx.toAccountId ? (
                        <span>
                          To:{' '}
                          <Link
                            to={buildAdminAccountsPath({ accountId: tx.toAccountId })}
                            className="text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          >
                            {truncateId(tx.toAccountId)}
                          </Link>
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-body-sm text-on-surface">
                    <div className="flex flex-col">
                      <span>{tx.invoiceReference ?? tx.referenceNote ?? '—'}</span>
                      <span className="font-mono font-mono-tabular text-mono-sm text-on-surface-muted">
                        {truncateId(tx.transactionId)}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-mono-sm whitespace-nowrap">
                    <div className="flex flex-col items-end">
                      <MoneyText amount={tx.totalAmount} className="font-medium text-on-surface" />
                      {tx.transactionType === 'PAYMENT' ? (
                        <span className="text-on-surface-muted">
                          Fee <MoneyText amount={tx.feeAmount} />
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="py-3 pl-3 text-right whitespace-nowrap">
                    {tx.transactionType === 'TRANSFER' ? (
                      <Link
                        to={buildTransferReceiptPath(tx.transactionId)}
                        className="inline-flex h-8 items-center rounded-sm border border-outline bg-surface-card px-2.5 font-label text-label-sm text-primary transition-colors hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        View Receipt
                      </Link>
                    ) : (
                      <span className="text-label-sm text-on-surface-muted">Inline</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-outline pt-3">
        <span className="text-body-sm text-on-surface-muted font-mono-tabular">
          Page {ledgerCursorStack.length + 1} · Showing {ledgerItems.length} ledger{' '}
          {ledgerItems.length === 1 ? 'entry' : 'entries'}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {ledgerCursorStack.length > 0 ? (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setLedgerCursorStack((prev) => prev.slice(0, -1))}
              >
                Previous Page
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setLedgerCursorStack([])}
              >
                Reset to Latest
              </Button>
            </>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!ledgerQuery.data?.hasMore || !ledgerQuery.data.nextCursor}
            onClick={() => {
              const nextCursor = ledgerQuery.data?.nextCursor
              if (nextCursor) {
                setLedgerCursorStack((prev) => [...prev, nextCursor])
              }
            }}
          >
            Next Page
          </Button>
        </div>
      </footer>
    </SpotlightSurface>
  )
}
