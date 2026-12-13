import {
  AlertCircleIcon,
  Badge,
  Button,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  Input,
  Label,
  ShieldCheckIcon,
  SlidingTabs,
  SpotlightSurface,
  cn,
} from '@workspace/ui'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'

import { MoneyText } from '@/components/money-text.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import {
  buildAdminAccountsPath,
  buildPaymentReceiptPath,
  buildTransferReceiptPath,
} from '@/config/app-paths.js'
import { useSecurityAuditQuery } from '@/features/admin/hooks/use-admin-reports.js'
import {
  formatUtcDateTimeSeconds,
  getDefaultUtcMonthRange,
  toUtcEndIso,
  toUtcStartIso,
  truncateId,
} from '@/features/admin/lib/admin-format.js'

import { CrossAccountLedgerPanel } from './cross-account-ledger-panel.js'
import { ReportExportBar } from './report-export-bar.js'

import type { AuditLogEntry, AuditOutcome } from '@/features/admin/hooks/use-admin-reports.js'
import type { FormEvent } from 'react'

type AuditViewTab = 'SECURITY_AUDIT' | 'CROSS_ACCOUNT_LEDGER'
type OutcomeFilterValue = 'ALL' | AuditOutcome

const VIEW_TAB_OPTIONS: readonly {
  readonly value: AuditViewTab
  readonly label: string
}[] = [
  {
    value: 'SECURITY_AUDIT',
    label: 'Security & Recovery Audit',
  },
  {
    value: 'CROSS_ACCOUNT_LEDGER',
    label: 'Cross-Account Ledger Feed',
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

/**
 * Canonical dot-separated audit action verbs emitted by backend domain outbox mappers.
 */
const AUDIT_ACTION_PRESETS = [
  'account.frozen',
  'account.unfrozen',
  'account.created',
  'admin.account_lookup',
  'aml.flagged',
  'auth.account_locked',
  'auth.account_unlocked',
  'auth.forbidden_resource',
  'auth.forbidden_role',
  'auth.lockout',
  'auth.mfa_recovery_completed',
  'auth.password_reset_completed',
  'auth.staff_kyc_reference_issued',
  'payment.completed',
  'payment.failed',
  'risk.overdraft_suspended',
  'transfer.completed',
  'transfer.failed',
] as const

function renderActionPill(action: string) {
  const isDanger =
    action.includes('frozen') ||
    action.includes('failed') ||
    action.includes('denied') ||
    action.includes('forbidden') ||
    action.includes('rejected')
  const isCaution =
    action.includes('locked') ||
    action.includes('aml') ||
    action.includes('lockout') ||
    action.includes('suspended')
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
  const urlActionParam = searchParams.get('action')?.trim() ?? ''
  const urlAmlOnlyParam = searchParams.get('amlOnly') === 'true'
  const urlSignature = `${urlActionParam}|${String(urlAmlOnlyParam)}`
  const defaultRange = useMemo(() => getDefaultUtcMonthRange(), [])

  const [activeTab, setActiveTab] = useState<AuditViewTab>('SECURITY_AUDIT')
  const [syncedUrlSignature, setSyncedUrlSignature] = useState(urlSignature)

  // Security & Recovery Audit filter & cursor state
  const [auditFrom, setAuditFrom] = useState(defaultRange.fromDate)
  const [auditTo, setAuditTo] = useState(defaultRange.toDate)
  const [actionDraft, setActionDraft] = useState(urlActionParam)
  const [appliedAction, setAppliedAction] = useState(urlActionParam)
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilterValue>('ALL')
  const [amlOnly, setAmlOnly] = useState(urlAmlOnlyParam)
  const [auditCursorStack, setAuditCursorStack] = useState<readonly string[]>([])
  const [expandedEventIds, setExpandedEventIds] = useState<ReadonlySet<string>>(() => new Set())
  const [copiedNotice, setCopiedNotice] = useState<{
    readonly key: string
    readonly announcement: string
  } | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  if (syncedUrlSignature !== urlSignature) {
    setSyncedUrlSignature(urlSignature)
    setActionDraft(urlActionParam)
    setAppliedAction(urlActionParam)
    setAmlOnly(urlAmlOnlyParam)
    setAuditCursorStack([])
  }

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const currentAuditCursor = auditCursorStack.at(-1)
  const auditFromIso = toUtcStartIso(auditFrom) ?? ''
  const auditToIso = toUtcEndIso(auditTo) ?? ''
  const trimmedAction = appliedAction.trim() || undefined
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
    enabled: activeTab === 'SECURITY_AUDIT' && auditFromIso.length > 0 && auditToIso.length > 0,
  })

  const handleCopyText = (key: string, text: string, label: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {})
    }
    setCopiedNotice({ key, announcement: `Copied ${label} ${text}` })
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedNotice((current) => (current?.key === key ? null : current))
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

  const handleApplyActionFilter = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setAppliedAction(actionDraft.trim())
    setAuditCursorStack([])
  }

  const resetAuditFilters = () => {
    setAuditFrom(defaultRange.fromDate)
    setAuditTo(defaultRange.toDate)
    setActionDraft('')
    setAppliedAction('')
    setOutcomeFilter('ALL')
    setAmlOnly(false)
    setAuditCursorStack([])
  }

  const auditReport = auditQuery.data ?? null
  const auditEntries = auditReport?.entries.data ?? []
  const isInvalidRange = auditQuery.error?.errorCode === 'ERR_INVALID_DATE_RANGE'

  return (
    <div className="mx-auto flex w-full max-w-screen-xl flex-col gap-6 px-4 py-7 md:px-8">
      <div role="status" aria-live="polite" className="sr-only">
        {copiedNotice ? copiedNotice.announcement : ''}
      </div>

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
        <div
          id="audit-panel-security"
          role="tabpanel"
          aria-label="Security and recovery audit"
          className="flex flex-col gap-6"
        >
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
                      aria-invalid={isInvalidRange || auditFromIso.length === 0}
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
                      aria-invalid={isInvalidRange || auditToIso.length === 0}
                      onChange={(event) => {
                        setAuditTo(event.target.value)
                        setAuditCursorStack([])
                      }}
                      className="h-9 w-40 font-mono font-mono-tabular text-mono-sm"
                    />
                  </div>
                  <form
                    onSubmit={handleApplyActionFilter}
                    className="flex flex-wrap items-end gap-2"
                    noValidate
                  >
                    <div className="flex flex-col gap-1">
                      <Label htmlFor="audit-action-filter">Action</Label>
                      <Input
                        id="audit-action-filter"
                        type="text"
                        list="audit-action-presets"
                        value={actionDraft}
                        onChange={(event) => {
                          const next = event.target.value
                          setActionDraft(next)
                          if (next.trim().length === 0 && appliedAction.length > 0) {
                            setAppliedAction('')
                            setAuditCursorStack([])
                          }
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
                    <Button type="submit" variant="secondary" size="sm">
                      Filter Action
                    </Button>
                  </form>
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
                disabled={isInvalidRange || auditFromIso.length === 0 || auditToIso.length === 0}
                params={{
                  from: auditFromIso,
                  to: auditToIso,
                  action: trimmedAction,
                  outcome: activeOutcome,
                  amlOnly,
                }}
              />
            </div>

            {auditQuery.error ? (
              <ProblemDetailsBanner
                problem={auditQuery.error}
                action={
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="secondary" size="sm" onClick={resetAuditFilters}>
                      Reset Filters
                    </Button>
                    {isInvalidRange ? null : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        loading={auditQuery.isFetching}
                        loadingLabel="Retrying"
                        onClick={() => {
                          void auditQuery.refetch()
                        }}
                      >
                        Retry
                      </Button>
                    )}
                  </div>
                }
              />
            ) : null}

            {auditFromIso.length === 0 || auditToIso.length === 0 ? (
              <div role="alert" className="flex items-center justify-between gap-3 py-4">
                <p className="text-body-sm text-error">
                  Select both UTC start and end dates to query the immutable audit log.
                </p>
                <Button type="button" variant="secondary" size="sm" onClick={resetAuditFilters}>
                  Reset Filters
                </Button>
              </div>
            ) : auditQuery.isPending ? (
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
              <div
                role="region"
                tabIndex={0}
                aria-label="Security audit log table"
                className="overflow-x-auto rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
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
                              {formatUtcDateTimeSeconds(entry.timestamp)}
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
                                    className="font-label text-label-sm text-on-surface-muted underline-offset-4 hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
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
                                onClick={() =>
                                  handleCopyText(reqCopyKey, entry.requestId, 'request ID')
                                }
                                aria-label={
                                  copiedNotice?.key === reqCopyKey
                                    ? `Copied request ID ${entry.requestId}`
                                    : `Copy request ID ${entry.requestId}`
                                }
                                className="inline-flex cursor-pointer items-center gap-1 rounded-sm font-mono font-mono-tabular text-mono-sm text-on-surface-muted transition-colors hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                              >
                                <span>{entry.requestId}</span>
                                {copiedNotice?.key === reqCopyKey ? (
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
                                          handleCopyText(
                                            `prev-${entry.eventId}`,
                                            entry.prevHash,
                                            'previous hash',
                                          )
                                        }
                                        aria-label="Copy previous hash"
                                        className="shrink-0 cursor-pointer rounded-sm p-1.5 text-on-surface-muted hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                                      >
                                        {copiedNotice?.key === `prev-${entry.eventId}` ? (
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
                                          handleCopyText(
                                            `entry-${entry.eventId}`,
                                            entry.entryHash,
                                            'entry hash',
                                          )
                                        }
                                        aria-label="Copy entry hash"
                                        className="shrink-0 cursor-pointer rounded-sm p-1.5 text-on-surface-muted hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                                      >
                                        {copiedNotice?.key === `entry-${entry.eventId}` ? (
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
        <div
          id="audit-panel-ledger"
          role="tabpanel"
          aria-label="Cross-account ledger feed"
          className="flex flex-col gap-6"
        >
          <CrossAccountLedgerPanel />
        </div>
      )}
    </div>
  )
}
