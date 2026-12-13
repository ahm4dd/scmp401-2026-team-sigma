import {
  AlertCircleIcon,
  Badge,
  Button,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CopyIcon,
  Input,
  Label,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SlidingTabs,
  SpotlightSurface,
  cn,
} from '@workspace/ui'
import { Fragment, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'

import { MoneyText } from '@/components/money-text.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import {
  buildAdminAccountsPath,
  buildPaymentReceiptPath,
  buildTransferReceiptPath,
} from '@/config/app-paths.js'
import {
  useCrossAccountTransactionsQuery,
  useSecurityAuditQuery,
} from '@/features/admin/hooks/use-admin-reports.js'

import { ReportExportBar } from './report-export-bar.js'

import type {
  AuditLogEntry,
  AuditOutcome,
  TransactionHistoryItem,
  TransactionStatus,
  TransactionType,
} from '@/features/admin/hooks/use-admin-reports.js'

type AuditViewTab = 'SECURITY_AUDIT' | 'CROSS_ACCOUNT_LEDGER'
type OutcomeFilterValue = 'ALL' | AuditOutcome
type TxTypeFilterValue = 'ALL' | TransactionType
type TxStatusFilterValue = 'ALL' | TransactionStatus

const VIEW_TAB_OPTIONS: readonly {
  readonly value: AuditViewTab
  readonly label: string
  readonly panelId: string
}[] = [
  {
    value: 'SECURITY_AUDIT',
    label: 'Security & Recovery Audit',
    panelId: 'audit-panel-security',
  },
  {
    value: 'CROSS_ACCOUNT_LEDGER',
    label: 'Cross-Account Ledger Feed',
    panelId: 'audit-panel-ledger',
  },
]

const OUTCOME_FILTER_OPTIONS: readonly {
  readonly value: OutcomeFilterValue
  readonly label: string
}[] = [
  { value: 'ALL', label: 'All' },
  { value: 'SUCCESS', label: 'Success' },
  { value: 'FAILURE', label: 'Failure' },
]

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

const AUDIT_ACTION_PRESETS = [
  'transfer.completed',
  'payment.settled',
  'auth.account_locked',
  'auth.user_unlocked',
  'account.frozen',
  'account.unfrozen',
  'aml.flagged',
] as const

function getDefaultUtcRange(): { readonly fromDate: string; readonly toDate: string } {
  const now = new Date()
  const year = now.getUTCFullYear()
  const month = String(now.getUTCMonth() + 1).padStart(2, '0')
  const day = String(now.getUTCDate()).padStart(2, '0')
  return {
    fromDate: `${year}-${month}-01`,
    toDate: `${year}-${month}-${day}`,
  }
}

function toUtcStartIso(dateInput: string): string {
  return `${dateInput}T00:00:00.000Z`
}

function toUtcEndIso(dateInput: string): string {
  return `${dateInput}T23:59:59.999Z`
}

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
  const seconds = String(parsed.getUTCSeconds()).padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}Z`
}

function truncateId(value: string): string {
  return value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
}

function renderActionPill(action: string) {
  const isDanger =
    action.includes('frozen') || action.includes('failed') || action.includes('denied')
  const isCaution =
    action.includes('locked') || action.includes('aml') || action.includes('lockout')
  const classes = isDanger
    ? 'bg-error-bg border-error-border text-error'
    : isCaution
      ? 'bg-caution-bg border-caution-border text-caution'
      : 'bg-surface-recessed border-outline text-on-surface'

  return (
    <span
      className={cn(
        'inline-flex rounded-sm border px-2 py-0.5 font-mono font-mono-tabular text-mono-sm',
        classes,
      )}
    >
      {action}
    </span>
  )
}

function renderAuditOutcomeBadge(outcome: AuditOutcome) {
  if (outcome === 'SUCCESS') {
    return (
      <Badge variant="positive" icon={<CheckCircleIcon size={13} />}>
        Success
      </Badge>
    )
  }
  return (
    <Badge variant="danger" icon={<AlertCircleIcon size={13} />}>
      Failure
    </Badge>
  )
}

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

function resolveAuditReceiptLink(
  entry: AuditLogEntry,
): { readonly to: string; readonly label: string } | null {
  if (!entry.resourceId) {
    return null
  }
  if (entry.resourceType === 'transfer') {
    return { to: buildTransferReceiptPath(entry.resourceId), label: 'Transfer Receipt' }
  }
  if (entry.resourceType === 'payment') {
    return { to: buildPaymentReceiptPath(entry.resourceId), label: 'Payment Receipt' }
  }
  return null
}

export function AuditLogPage() {
  const [searchParams] = useSearchParams()
  const initialRange = getDefaultUtcRange()

  const [activeTab, setActiveTab] = useState<AuditViewTab>('SECURITY_AUDIT')

  // Security & Recovery Audit filter & cursor state
  const [auditFrom, setAuditFrom] = useState(initialRange.fromDate)
  const [auditTo, setAuditTo] = useState(initialRange.toDate)
  const [actionFilter, setActionFilter] = useState(() => searchParams.get('action') ?? '')
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilterValue>('ALL')
  const [amlOnly, setAmlOnly] = useState(() => searchParams.get('amlOnly') === 'true')
  const [auditCursorStack, setAuditCursorStack] = useState<readonly string[]>([])
  const [expandedEventIds, setExpandedEventIds] = useState<ReadonlySet<string>>(() => new Set())
  const [copiedValue, setCopiedValue] = useState<string | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  // Cross-Account Ledger Feed filter & cursor state
  const [ledgerAccountId, setLedgerAccountId] = useState('')
  const [ledgerType, setLedgerType] = useState<TxTypeFilterValue>('ALL')
  const [ledgerStatus, setLedgerStatus] = useState<TxStatusFilterValue>('ALL')
  const [ledgerFrom, setLedgerFrom] = useState('')
  const [ledgerTo, setLedgerTo] = useState('')
  const [ledgerCursorStack, setLedgerCursorStack] = useState<readonly string[]>([])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const currentAuditCursor = auditCursorStack.at(-1)
  const auditFromIso = toUtcStartIso(auditFrom)
  const auditToIso = toUtcEndIso(auditTo)
  const trimmedAction = actionFilter.trim() || undefined
  const activeOutcome: AuditOutcome | undefined =
    outcomeFilter === 'ALL' ? undefined : outcomeFilter

  const auditQuery = useSecurityAuditQuery({
    from: auditFromIso,
    to: auditToIso,
    action: trimmedAction,
    outcome: activeOutcome,
    amlOnly,
    cursor: currentAuditCursor,
    pageSize: 20,
    enabled: activeTab === 'SECURITY_AUDIT',
  })

  const currentLedgerCursor = ledgerCursorStack.at(-1)
  const trimmedLedgerAccountId = ledgerAccountId.trim() || undefined

  const ledgerQuery = useCrossAccountTransactionsQuery({
    accountId: trimmedLedgerAccountId,
    transactionType: ledgerType === 'ALL' ? undefined : ledgerType,
    status: ledgerStatus === 'ALL' ? undefined : ledgerStatus,
    from: ledgerFrom ? toUtcStartIso(ledgerFrom) : undefined,
    to: ledgerTo ? toUtcEndIso(ledgerTo) : undefined,
    cursor: currentLedgerCursor,
    pageSize: 20,
    enabled: activeTab === 'CROSS_ACCOUNT_LEDGER',
  })

  const handleCopyText = (key: string, text: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {})
    }
    setCopiedValue(key)
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedValue((current) => (current === key ? null : current))
      copyTimerRef.current = null
    }, 1500)
  }

  const toggleHashProof = (eventId: string) => {
    setExpandedEventIds((prev) => {
      const next = new Set(prev)
      if (next.has(eventId)) {
        next.delete(eventId)
      } else {
        next.add(eventId)
      }
      return next
    })
  }

  const resetAuditFilters = () => {
    setAuditFrom(initialRange.fromDate)
    setAuditTo(initialRange.toDate)
    setActionFilter('')
    setOutcomeFilter('ALL')
    setAmlOnly(false)
    setAuditCursorStack([])
  }

  const resetLedgerFilters = () => {
    setLedgerAccountId('')
    setLedgerType('ALL')
    setLedgerStatus('ALL')
    setLedgerFrom('')
    setLedgerTo('')
    setLedgerCursorStack([])
  }

  const auditReport = auditQuery.data ?? null
  const auditEntries = auditReport?.entries.data ?? []
  const ledgerItems = ledgerQuery.data?.data ?? []

  return (
    <div className="mx-auto flex w-full max-w-screen-xl flex-col gap-6 px-4 py-7 md:px-8">
      {/* Header with Append-Only Tamper-Evident Badge & View Switcher */}
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-headline text-headline-lg text-on-surface">
              Immutable Audit Trail
            </h1>
            <Badge variant="positive" icon={<ShieldCheckIcon size={13} />}>
              Append-Only · Tamper-Evident
            </Badge>
          </div>
          <p className="text-body-sm text-on-surface-muted">
            SHA-256 hash-chained security events (DR-4, ADR 0005) and cross-account ledger feed.
          </p>
        </div>

        <SlidingTabs<AuditViewTab>
          ariaLabel="Audit console views"
          variant="segmented"
          value={activeTab}
          onChange={setActiveTab}
          options={VIEW_TAB_OPTIONS}
        />
      </header>

      {activeTab === 'SECURITY_AUDIT' ? (
        <div id="audit-panel-security" role="tabpanel" className="flex flex-col gap-6">
          {/* Summary KPI Strip */}
          {auditReport ? (
            <section
              aria-label="Security audit summary"
              className="grid grid-cols-2 gap-gutter-md md:grid-cols-5"
            >
              <SpotlightSurface
                as="article"
                className="flex flex-col gap-1 rounded-lg border border-outline bg-surface-card p-4 whisper-shadow"
              >
                <span className="font-label text-label-sm text-on-surface-muted">Total Events</span>
                <span className="font-headline text-headline-md text-on-surface font-mono-tabular tabular-nums">
                  {auditReport.summary.totalEvents.toLocaleString('en-US')}
                </span>
              </SpotlightSurface>
              <SpotlightSurface
                as="article"
                className="flex flex-col gap-1 rounded-lg border border-outline bg-surface-card p-4 whisper-shadow"
              >
                <span className="font-label text-label-sm text-on-surface-muted">Lockouts</span>
                <span className="font-headline text-headline-md text-caution font-mono-tabular tabular-nums">
                  {auditReport.summary.lockoutCount.toLocaleString('en-US')}
                </span>
              </SpotlightSurface>
              <SpotlightSurface
                as="article"
                className="flex flex-col gap-1 rounded-lg border border-outline bg-surface-card p-4 whisper-shadow"
              >
                <span className="font-label text-label-sm text-on-surface-muted">
                  Recovery Resets
                </span>
                <span className="font-headline text-headline-md text-on-surface font-mono-tabular tabular-nums">
                  {auditReport.summary.recoveryResetCount.toLocaleString('en-US')}
                </span>
              </SpotlightSurface>
              <SpotlightSurface
                as="article"
                className="flex flex-col gap-1 rounded-lg border border-outline bg-surface-card p-4 whisper-shadow"
              >
                <span className="font-label text-label-sm text-on-surface-muted">AML Flags</span>
                <span className="font-headline text-headline-md text-caution font-mono-tabular tabular-nums">
                  {auditReport.summary.amlFlagCount.toLocaleString('en-US')}
                </span>
              </SpotlightSurface>
              <SpotlightSurface
                as="article"
                className="col-span-2 flex flex-col gap-1 rounded-lg border border-outline bg-surface-card p-4 whisper-shadow md:col-span-1"
              >
                <span className="font-label text-label-sm text-on-surface-muted">
                  Unauthorized Access
                </span>
                <span className="font-headline text-headline-md text-error font-mono-tabular tabular-nums">
                  {auditReport.summary.unauthorizedAccessCount.toLocaleString('en-US')}
                </span>
              </SpotlightSurface>
            </section>
          ) : null}

          <SpotlightSurface
            as="section"
            aria-label="Security audit records"
            className="flex flex-col gap-5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow"
          >
            {/* Filters & Export Bar */}
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="audit-from-date">From (UTC)</Label>
                    <Input
                      id="audit-from-date"
                      type="date"
                      value={auditFrom}
                      onChange={(event) => {
                        setAuditFrom(event.target.value)
                        setAuditCursorStack([])
                      }}
                      className="h-9 w-40 font-mono font-mono-tabular text-mono-sm"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="audit-to-date">To (UTC)</Label>
                    <Input
                      id="audit-to-date"
                      type="date"
                      value={auditTo}
                      onChange={(event) => {
                        setAuditTo(event.target.value)
                        setAuditCursorStack([])
                      }}
                      className="h-9 w-40 font-mono font-mono-tabular text-mono-sm"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <Label htmlFor="audit-action-filter">Action</Label>
                    <Input
                      id="audit-action-filter"
                      type="text"
                      list="audit-action-presets"
                      value={actionFilter}
                      onChange={(event) => {
                        setActionFilter(event.target.value)
                        setAuditCursorStack([])
                      }}
                      placeholder="e.g. account.frozen"
                      className="h-9 w-52 font-mono font-mono-tabular text-mono-sm"
                    />
                    <datalist id="audit-action-presets">
                      {AUDIT_ACTION_PRESETS.map((preset) => (
                        <option key={preset} value={preset} />
                      ))}
                    </datalist>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <SlidingTabs<OutcomeFilterValue>
                    ariaLabel="Filter by outcome"
                    variant="pills"
                    value={outcomeFilter}
                    onChange={(next) => {
                      setOutcomeFilter(next)
                      setAuditCursorStack([])
                    }}
                    options={OUTCOME_FILTER_OPTIONS}
                  />

                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-outline bg-surface-recessed/60 px-3 py-1.5 font-label text-label-sm text-on-surface">
                    <input
                      type="checkbox"
                      checked={amlOnly}
                      onChange={(event) => {
                        setAmlOnly(event.target.checked)
                        setAuditCursorStack([])
                      }}
                      className="h-4 w-4 rounded-sm border-input-border accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    />
                    <span>AML Only</span>
                  </label>
                </div>
              </div>

              <ReportExportBar
                kind="security-audit"
                params={{
                  from: auditFromIso,
                  to: auditToIso,
                  action: trimmedAction,
                  outcome: activeOutcome,
                  amlOnly,
                }}
              />
            </div>

            {auditQuery.error ? <ProblemDetailsBanner problem={auditQuery.error} /> : null}

            {auditQuery.isPending ? (
              <div
                role="status"
                aria-live="polite"
                className="h-48 animate-pulse rounded-md bg-surface-recessed/60"
              >
                <span className="sr-only">Loading security audit log</span>
              </div>
            ) : auditEntries.length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <p className="text-body-md text-on-surface-muted">
                  No audit events match your current filters.
                </p>
                <Button type="button" variant="secondary" size="sm" onClick={resetAuditFilters}>
                  Reset Filters
                </Button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-surface-recessed text-on-surface-muted">
                      <th
                        scope="col"
                        className="pr-2 pb-2.5 font-label text-label-sm font-medium whitespace-nowrap"
                      >
                        Timestamp (UTC)
                      </th>
                      <th
                        scope="col"
                        className="px-2 pb-2.5 font-label text-label-sm font-medium whitespace-nowrap"
                      >
                        Action
                      </th>
                      <th
                        scope="col"
                        className="px-2 pb-2.5 font-label text-label-sm font-medium whitespace-nowrap"
                      >
                        Actor &amp; Role
                      </th>
                      <th
                        scope="col"
                        className="px-2 pb-2.5 font-label text-label-sm font-medium whitespace-nowrap"
                      >
                        Account / Resource
                      </th>
                      <th
                        scope="col"
                        className="px-2 pb-2.5 font-label text-label-sm font-medium whitespace-nowrap"
                      >
                        Outcome
                      </th>
                      <th
                        scope="col"
                        className="px-2 pb-2.5 font-label text-label-sm font-medium whitespace-nowrap"
                      >
                        Amount / Reason
                      </th>
                      <th
                        scope="col"
                        className="px-2 pb-2.5 text-right font-label text-label-sm font-medium whitespace-nowrap"
                      >
                        Request ID
                      </th>
                      <th
                        scope="col"
                        className="pb-2.5 pl-2 text-right font-label text-label-sm font-medium whitespace-nowrap"
                      >
                        Hash Chain
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-surface-recessed">
                    {auditEntries.map((entry) => {
                      const isExpanded = expandedEventIds.has(entry.eventId)
                      const receiptLink = resolveAuditReceiptLink(entry)
                      const reqCopyKey = `req-${entry.eventId}`
                      return (
                        <Fragment key={entry.eventId}>
                          <tr className="transition-colors hover:bg-surface-recessed/50">
                            <td className="py-3 pr-2 font-mono font-mono-tabular text-mono-sm whitespace-nowrap text-on-surface-muted">
                              {formatUtcDateTime(entry.timestamp)}
                            </td>
                            <td className="px-2 py-3 whitespace-nowrap">
                              {renderActionPill(entry.action)}
                            </td>
                            <td className="px-2 py-3 text-body-sm whitespace-nowrap text-on-surface">
                              <div className="flex flex-col">
                                <span className="font-mono font-mono-tabular text-mono-sm">
                                  {entry.actorId ? truncateId(entry.actorId) : 'SYSTEM'}
                                </span>
                                <span className="text-label-sm text-on-surface-muted">
                                  {entry.role ?? 'SYSTEM'}
                                </span>
                              </div>
                            </td>
                            <td className="px-2 py-3 whitespace-nowrap">
                              <div className="flex flex-col gap-0.5">
                                {entry.accountId ? (
                                  <Link
                                    to={buildAdminAccountsPath({ accountId: entry.accountId })}
                                    className="font-mono font-mono-tabular text-mono-sm text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                                  >
                                    {truncateId(entry.accountId)}
                                  </Link>
                                ) : (
                                  <span className="font-mono text-mono-sm text-on-surface-muted">
                                    —
                                  </span>
                                )}
                                {receiptLink ? (
                                  <Link
                                    to={receiptLink.to}
                                    className="font-label text-label-sm text-on-surface-muted underline-offset-4 hover:text-primary hover:underline"
                                  >
                                    {receiptLink.label}
                                  </Link>
                                ) : entry.resourceType ? (
                                  <span className="text-label-sm text-on-surface-muted">
                                    {entry.resourceType}
                                  </span>
                                ) : null}
                              </div>
                            </td>
                            <td className="px-2 py-3 whitespace-nowrap">
                              {renderAuditOutcomeBadge(entry.outcome)}
                            </td>
                            <td className="px-2 py-3 whitespace-nowrap">
                              <div className="flex flex-col gap-0.5">
                                {entry.amount ? (
                                  <MoneyText
                                    amount={entry.amount}
                                    className="font-mono text-mono-sm font-medium text-on-surface"
                                  />
                                ) : null}
                                <span className="font-mono font-mono-tabular text-mono-sm text-on-surface-muted">
                                  {entry.reasonCode ?? (entry.amount ? '' : '—')}
                                </span>
                              </div>
                            </td>
                            <td className="px-2 py-3 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => handleCopyText(reqCopyKey, entry.requestId)}
                                aria-label={
                                  copiedValue === reqCopyKey
                                    ? `Copied request ID ${entry.requestId}`
                                    : `Copy request ID ${entry.requestId}`
                                }
                                className="inline-flex cursor-pointer items-center gap-1 rounded-sm font-mono font-mono-tabular text-mono-sm text-on-surface-muted transition-colors hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                              >
                                <span>{entry.requestId}</span>
                                {copiedValue === reqCopyKey ? (
                                  <CheckIcon size={14} className="text-success" />
                                ) : (
                                  <CopyIcon size={14} />
                                )}
                              </button>
                            </td>
                            <td className="py-3 pl-2 text-right whitespace-nowrap">
                              <button
                                type="button"
                                aria-expanded={isExpanded}
                                aria-label={`Inspect hash chain proof for ${entry.action}`}
                                onClick={() => toggleHashProof(entry.eventId)}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-sm border border-outline bg-surface-card px-2 py-1 font-label text-label-sm text-on-surface transition-colors hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                              >
                                <span>Proof</span>
                                <ChevronDownIcon
                                  size={14}
                                  className={cn(
                                    'transition-transform duration-tactile',
                                    isExpanded && 'rotate-180',
                                  )}
                                />
                              </button>
                            </td>
                          </tr>
                          {isExpanded ? (
                            <tr className="bg-surface-recessed/50">
                              <td colSpan={8} className="px-4 py-3">
                                <div className="flex flex-col gap-2">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="font-label text-label-sm text-on-surface">
                                      SHA-256 Chain Provenance (Event {entry.eventId})
                                    </span>
                                    <Badge variant="positive" icon={<ShieldCheckIcon size={12} />}>
                                      DR-4 Hash-Chained
                                    </Badge>
                                  </div>
                                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                                    <div className="flex items-center justify-between gap-2 rounded-sm border border-outline bg-surface-card px-3 py-2">
                                      <div className="min-w-0">
                                        <span className="block font-label text-label-sm text-on-surface-muted">
                                          prevHash
                                        </span>
                                        <code className="block break-all font-mono font-mono-tabular text-mono-sm text-on-surface">
                                          {entry.prevHash}
                                        </code>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleCopyText(`prev-${entry.eventId}`, entry.prevHash)
                                        }
                                        aria-label="Copy previous hash"
                                        className="shrink-0 cursor-pointer rounded-sm p-1.5 text-on-surface-muted hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                                      >
                                        {copiedValue === `prev-${entry.eventId}` ? (
                                          <CheckIcon size={14} className="text-success" />
                                        ) : (
                                          <CopyIcon size={14} />
                                        )}
                                      </button>
                                    </div>
                                    <div className="flex items-center justify-between gap-2 rounded-sm border border-outline bg-surface-card px-3 py-2">
                                      <div className="min-w-0">
                                        <span className="block font-label text-label-sm text-on-surface-muted">
                                          entryHash
                                        </span>
                                        <code className="block break-all font-mono font-mono-tabular text-mono-sm text-on-surface">
                                          {entry.entryHash}
                                        </code>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          handleCopyText(`entry-${entry.eventId}`, entry.entryHash)
                                        }
                                        aria-label="Copy entry hash"
                                        className="shrink-0 cursor-pointer rounded-sm p-1.5 text-on-surface-muted hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                                      >
                                        {copiedValue === `entry-${entry.eventId}` ? (
                                          <CheckIcon size={14} className="text-success" />
                                        ) : (
                                          <CopyIcon size={14} />
                                        )}
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Cursor Pagination Footer */}
            <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-outline pt-3">
              <span className="text-body-sm text-on-surface-muted font-mono-tabular">
                Page {auditCursorStack.length + 1} · Showing {auditEntries.length} immutable{' '}
                {auditEntries.length === 1 ? 'record' : 'records'}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {auditCursorStack.length > 0 ? (
                  <>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setAuditCursorStack((prev) => prev.slice(0, -1))}
                    >
                      Previous Page
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setAuditCursorStack([])}
                    >
                      Reset to Latest
                    </Button>
                  </>
                ) : null}
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!auditReport?.entries.hasMore || !auditReport.entries.nextCursor}
                  onClick={() => {
                    const nextCursor = auditReport?.entries.nextCursor
                    if (nextCursor) {
                      setAuditCursorStack((prev) => [...prev, nextCursor])
                    }
                  }}
                >
                  Next Page
                </Button>
              </div>
            </footer>
          </SpotlightSurface>
        </div>
      ) : (
        <div id="audit-panel-ledger" role="tabpanel" className="flex flex-col gap-6">
          <SpotlightSurface
            as="section"
            aria-label="Cross-account ledger transactions"
            className="flex flex-col gap-5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow"
          >
            {/* Cross-Account Ledger Filter Bar */}
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="ledger-account-id">Account UUID</Label>
                  <Input
                    id="ledger-account-id"
                    type="text"
                    value={ledgerAccountId}
                    onChange={(event) => {
                      setLedgerAccountId(event.target.value)
                      setLedgerCursorStack([])
                    }}
                    placeholder="Filter by account UUID…"
                    className="h-9 w-64 font-mono font-mono-tabular text-mono-sm"
                  />
                </div>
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

            {ledgerQuery.error ? <ProblemDetailsBanner problem={ledgerQuery.error} /> : null}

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
              <div className="overflow-x-auto">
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
                          {formatUtcDateTime(tx.createdAt)}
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
                                  className="text-primary underline-offset-4 hover:underline"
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
                                  className="text-primary underline-offset-4 hover:underline"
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
                            <MoneyText
                              amount={tx.totalAmount}
                              className="font-medium text-on-surface"
                            />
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
        </div>
      )}
    </div>
  )
}
