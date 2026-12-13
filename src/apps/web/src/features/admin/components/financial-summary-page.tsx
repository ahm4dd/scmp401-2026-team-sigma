import {
  AlertCircleIcon,
  Badge,
  Button,
  Input,
  Label,
  ShieldAlertIcon,
  SpotlightSurface,
} from '@workspace/ui'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'

import { MoneyText } from '@/components/money-text.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { RollingMoney } from '@/components/rolling-money.js'
import { buildAdminAuditPath } from '@/config/app-paths.js'
import { useFinancialSummaryQuery } from '@/features/admin/hooks/use-admin-reports.js'
import {
  formatUtcTimestamp,
  getDefaultUtcMonthRange,
  isValidUtcDateInput,
  toUtcEndIso,
  toUtcStartIso,
} from '@/features/admin/lib/admin-format.js'

import { ReportExportBar } from './report-export-bar.js'

import type { FormEvent } from 'react'

export function FinancialSummaryPage() {
  const defaultRange = useMemo(() => getDefaultUtcMonthRange(), [])
  const [fromInput, setFromInput] = useState(defaultRange.fromDate)
  const [toInput, setToInput] = useState(defaultRange.toDate)
  const [appliedRange, setAppliedRange] = useState(defaultRange)
  const [rangeInputError, setRangeInputError] = useState<string | null>(null)

  const fromIso = toUtcStartIso(appliedRange.fromDate) ?? ''
  const toIso = toUtcEndIso(appliedRange.toDate) ?? ''

  const summaryQuery = useFinancialSummaryQuery({
    from: fromIso,
    to: toIso,
  })

  const report = summaryQuery.data ?? null
  const totals = report?.totals
  const isInvalidDateRangeError = summaryQuery.error?.errorCode === 'ERR_INVALID_DATE_RANGE'

  const handleApplyRange = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!isValidUtcDateInput(fromInput) || !isValidUtcDateInput(toInput)) {
      setRangeInputError('Select valid UTC start and end dates in YYYY-MM-DD format.')
      return
    }
    setRangeInputError(null)
    setAppliedRange({ fromDate: fromInput, toDate: toInput })
  }

  const handleResetRange = () => {
    setRangeInputError(null)
    setFromInput(defaultRange.fromDate)
    setToInput(defaultRange.toDate)
    setAppliedRange(defaultRange)
  }

  return (
    <div className="mx-auto grid w-full max-w-screen-xl grid-cols-12 content-start gap-gutter-lg px-4 py-7 md:px-8">
      <header className="col-span-12 flex flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="font-headline text-headline-lg text-on-surface">
                Financial Activity Summary
              </h1>
              <Badge variant="neutral">UTC Ledger Reporting · SR-4.2</Badge>
            </div>
            <p className="text-body-sm text-on-surface-muted">
              Exact fixed-point volumes across deposits, withdrawals, transfers, merchant payments,
              failed operations, and AML triggers (&ge; $10,000.00).
              {report ? ` Generated ${formatUtcTimestamp(report.generatedAt)}.` : ''}
            </p>
          </div>
        </div>

        {/* UTC Range Selector & Export Controls */}
        <SpotlightSurface
          as="section"
          aria-label="Financial summary date range and export"
          className="flex flex-col gap-4 rounded-lg border border-outline bg-surface-card p-5 whisper-shadow"
        >
          <div className="flex flex-col gap-2">
            <form onSubmit={handleApplyRange} className="flex flex-wrap items-end gap-3" noValidate>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="financial-from-date">From (UTC)</Label>
                <Input
                  id="financial-from-date"
                  type="date"
                  value={fromInput}
                  aria-invalid={Boolean(rangeInputError) || isInvalidDateRangeError}
                  aria-describedby={rangeInputError ? 'financial-range-error' : undefined}
                  onChange={(event) => {
                    setFromInput(event.target.value)
                    setRangeInputError(null)
                  }}
                  className="h-9 w-44 font-mono font-mono-tabular text-mono-sm"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="financial-to-date">To (UTC)</Label>
                <Input
                  id="financial-to-date"
                  type="date"
                  value={toInput}
                  aria-invalid={Boolean(rangeInputError) || isInvalidDateRangeError}
                  aria-describedby={rangeInputError ? 'financial-range-error' : undefined}
                  onChange={(event) => {
                    setToInput(event.target.value)
                    setRangeInputError(null)
                  }}
                  className="h-9 w-44 font-mono font-mono-tabular text-mono-sm"
                />
              </div>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                loading={summaryQuery.isFetching}
                loadingLabel="Loading"
              >
                Apply Range
              </Button>
              {appliedRange.fromDate !== defaultRange.fromDate ||
              appliedRange.toDate !== defaultRange.toDate ? (
                <Button type="button" variant="ghost" size="sm" onClick={handleResetRange}>
                  Reset Range
                </Button>
              ) : null}
            </form>
            {rangeInputError ? (
              <p id="financial-range-error" role="alert" className="text-body-sm text-error">
                {rangeInputError}
              </p>
            ) : null}
          </div>

          <ReportExportBar
            kind="financial-summary"
            disabled={isInvalidDateRangeError || fromIso.length === 0 || toIso.length === 0}
            params={{
              from: fromIso,
              to: toIso,
            }}
          />
        </SpotlightSurface>
      </header>

      {summaryQuery.error ? (
        <div className="col-span-12">
          <ProblemDetailsBanner
            problem={summaryQuery.error}
            action={
              isInvalidDateRangeError ? (
                <Button type="button" variant="secondary" size="sm" onClick={handleResetRange}>
                  Reset Date Range
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={summaryQuery.isFetching}
                  loadingLabel="Retrying"
                  onClick={() => {
                    void summaryQuery.refetch()
                  }}
                >
                  Retry Report
                </Button>
              )
            }
          />
        </div>
      ) : null}

      {summaryQuery.isPending ? (
        <section
          aria-label="Loading financial summary"
          className="col-span-12 grid grid-cols-12 gap-gutter-lg"
        >
          <div
            role="status"
            aria-live="polite"
            className="col-span-12 h-32 animate-pulse rounded-lg border border-outline bg-surface-card md:col-span-4"
          >
            <span className="sr-only">Loading financial summary report</span>
          </div>
          <div className="col-span-12 h-32 animate-pulse rounded-lg border border-outline bg-surface-card md:col-span-4" />
          <div className="col-span-12 h-32 animate-pulse rounded-lg border border-outline bg-surface-card md:col-span-4" />
        </section>
      ) : totals ? (
        <>
          {/* Primary Volume Category Cards */}
          <section
            aria-label="Core transaction volumes"
            className="col-span-12 grid grid-cols-12 gap-gutter-lg"
          >
            <SpotlightSurface
              as="article"
              className="col-span-12 flex flex-col gap-1.5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow md:col-span-4"
            >
              <span className="font-label text-label-sm text-on-surface-muted">Deposits</span>
              <span className="font-headline text-headline-lg text-on-surface font-mono-tabular">
                <RollingMoney amount={totals.deposits.volume} />
              </span>
              <span className="text-body-sm text-on-surface-muted tabular-nums">
                {totals.deposits.count.toLocaleString('en-US')} settled{' '}
                {totals.deposits.count === 1 ? 'deposit' : 'deposits'}
              </span>
            </SpotlightSurface>

            <SpotlightSurface
              as="article"
              className="col-span-12 flex flex-col gap-1.5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow md:col-span-4"
            >
              <span className="font-label text-label-sm text-on-surface-muted">Withdrawals</span>
              <span className="font-headline text-headline-lg text-on-surface font-mono-tabular">
                <RollingMoney amount={totals.withdrawals.volume} />
              </span>
              <span className="text-body-sm text-on-surface-muted tabular-nums">
                {totals.withdrawals.count.toLocaleString('en-US')} settled{' '}
                {totals.withdrawals.count === 1 ? 'withdrawal' : 'withdrawals'}
              </span>
            </SpotlightSurface>

            <SpotlightSurface
              as="article"
              className="col-span-12 flex flex-col gap-1.5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow md:col-span-4"
            >
              <span className="font-label text-label-sm text-on-surface-muted">Transfers</span>
              <span className="font-headline text-headline-lg text-on-surface font-mono-tabular">
                <RollingMoney amount={totals.transfers.volume} />
              </span>
              <span className="text-body-sm text-on-surface-muted tabular-nums">
                {totals.transfers.count.toLocaleString('en-US')} double-entry{' '}
                {totals.transfers.count === 1 ? 'transfer' : 'transfers'}
              </span>
            </SpotlightSurface>
          </section>

          {/* Payments + Fee Volume, Failed Transactions, AML Flagged Count */}
          <section
            aria-label="Payments, failures, and AML compliance metrics"
            className="col-span-12 grid grid-cols-12 gap-gutter-lg"
          >
            <SpotlightSurface
              as="article"
              className="col-span-12 flex flex-col gap-2 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow md:col-span-4"
            >
              <span className="font-label text-label-sm text-on-surface-muted">
                Merchant Payments
              </span>
              <span className="font-headline text-headline-lg text-on-surface font-mono-tabular">
                <RollingMoney amount={totals.payments.volume} />
              </span>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-outline pt-2 text-body-sm text-on-surface-muted">
                <span className="tabular-nums">
                  {totals.payments.count.toLocaleString('en-US')} settled
                </span>
                <span>
                  Fee Volume:{' '}
                  <MoneyText
                    amount={totals.payments.feeVolume}
                    className="font-medium text-on-surface"
                  />
                </span>
              </div>
            </SpotlightSurface>

            <SpotlightSurface
              as="article"
              className="col-span-12 flex flex-col gap-2 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow md:col-span-4"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-label text-label-sm text-on-surface-muted">
                  Failed Transactions
                </span>
                <Badge
                  variant={totals.failedTransactions.count > 0 ? 'danger' : 'positive'}
                  icon={<AlertCircleIcon size={13} />}
                >
                  {totals.failedTransactions.count.toLocaleString('en-US')} failed
                </Badge>
              </div>
              <span className="font-headline text-headline-lg text-on-surface font-mono-tabular">
                <RollingMoney amount={totals.failedTransactions.volume} />
              </span>
              <span className="text-body-sm text-on-surface-muted">
                Atomically rolled back with zero balance mutation (DR-2).
              </span>
            </SpotlightSurface>

            <SpotlightSurface
              as="article"
              className="col-span-12 flex flex-col gap-2 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow md:col-span-4"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-label text-label-sm text-on-surface-muted">
                  AML Flagged (&ge; $10,000)
                </span>
                <Badge
                  variant={totals.amlFlaggedCount > 0 ? 'caution' : 'positive'}
                  icon={<ShieldAlertIcon size={13} />}
                >
                  DR-3
                </Badge>
              </div>
              <span className="font-headline text-headline-lg text-on-surface font-mono-tabular tabular-nums">
                {totals.amlFlaggedCount.toLocaleString('en-US')}
              </span>
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-body-sm text-on-surface-muted">Compliance review events</span>
                <Link
                  to={buildAdminAuditPath({ amlOnly: true })}
                  className="font-label text-label-sm text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  Inspect AML Audit
                </Link>
              </div>
            </SpotlightSurface>
          </section>
        </>
      ) : null}
    </div>
  )
}
