import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ArrowBackIcon,
  Badge,
  Button,
  CheckCircleIcon,
  ClockIcon,
  HistoryIcon,
  PrinterIcon,
  SpotlightSurface,
} from '@workspace/ui'
import { Link } from 'react-router'

import { MoneyText } from '@/components/money-text.js'
import { RollingMoney } from '@/components/rolling-money.js'
import { APP_PATHS } from '@/config/app-paths.js'
import { useCurrentUser } from '@/hooks/use-auth-session.js'
import { ROLES } from '@/lib/rbac.js'

import type { components } from '@workspace/api-types'

type TransactionStatus = components['schemas']['TransactionStatus']

export interface ReceiptCardProps {
  readonly kind: 'TRANSFER' | 'PAYMENT'
  readonly transactionId: string
  readonly createdAt: string
  readonly settledAt?: string | null
  readonly fromAccountId: string
  readonly toAccountId?: string | null
  readonly merchantName?: string | null
  readonly invoiceReference?: string | null
  readonly amount: string
  readonly feeAmount?: string | null
  readonly totalAmount?: string | null
  readonly balanceAfter: string | null
  readonly status: TransactionStatus
  readonly referenceNote?: string | null
  readonly amlFlagged: boolean
  readonly idempotentReplayed?: boolean
}

function formatUtcTimestamp(isoString: string): string {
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
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds} UTC`
}

function renderStatusBadge(status: TransactionStatus) {
  if (status === 'COMPLETED') {
    return (
      <Badge variant="positive" icon={<CheckCircleIcon size={14} />}>
        COMPLETED
      </Badge>
    )
  }
  if (status === 'PENDING_SETTLEMENT') {
    return (
      <Badge variant="caution" icon={<ClockIcon size={14} />}>
        PENDING_SETTLEMENT
      </Badge>
    )
  }
  return (
    <Badge variant="danger" icon={<AlertCircleIcon size={14} />}>
      {status}
    </Badge>
  )
}

function resolveActionHeading(kind: 'TRANSFER' | 'PAYMENT', status: TransactionStatus): string {
  if (status === 'PENDING_SETTLEMENT') {
    return kind === 'PAYMENT' ? 'Payment pending settlement' : 'Transfer pending settlement'
  }
  if (status === 'FAILED' || status === 'REVERSED') {
    if (kind === 'PAYMENT') {
      return status === 'REVERSED' ? 'Payment reversed' : 'Payment failed — hold released'
    }
    return status === 'REVERSED' ? 'Transfer reversed' : 'Transfer failed'
  }
  return kind === 'PAYMENT' ? 'Payment completed' : 'Transfer completed'
}

/**
 * Centered 560px SpotlightSurface transaction receipt card porting `TransactionReceiptScreen`.
 * Features a 3px Deep Pine accent bar, Apple Pay-inspired SVG stroke-drawing confirmation icon
 * (`.animate-receipt-stroke-draw`), distinct `PENDING_SETTLEMENT` / `FAILED` visual states,
 * `RollingMoney` hero amount, role-aware Back CTA, and print-friendly layout.
 */
export function ReceiptCard({
  kind,
  transactionId,
  createdAt,
  settledAt,
  fromAccountId,
  toAccountId,
  merchantName,
  invoiceReference,
  amount,
  feeAmount,
  totalAmount,
  balanceAfter,
  status,
  referenceNote,
  amlFlagged,
  idempotentReplayed = false,
}: ReceiptCardProps) {
  const { data: session } = useCurrentUser()
  const isStaffOrAuditor =
    session?.user.role === ROLES.BANK_STAFF || session?.user.role === ROLES.ADMIN_AUDITOR
  const backHref = isStaffOrAuditor ? APP_PATHS.adminReportsAudit : APP_PATHS.dashboard
  const backLabel = isStaffOrAuditor ? 'Back to Audit Trail' : 'Back to Overview'

  const isFailed = status === 'FAILED' || status === 'REVERSED'
  const isPendingSettlement = status === 'PENDING_SETTLEMENT'
  const heroAmount = totalAmount ?? amount
  const actionHeading = resolveActionHeading(kind, status)

  const iconContainerClass = isFailed
    ? 'flex h-12 w-12 items-center justify-center rounded-full border border-error-border bg-error-bg text-error'
    : isPendingSettlement
      ? 'flex h-12 w-12 items-center justify-center rounded-full border border-caution-border bg-caution-bg text-caution'
      : 'flex h-12 w-12 items-center justify-center rounded-full border border-success-border bg-success-bg text-success'

  return (
    <div className="flex flex-1 items-start justify-center px-4 py-10 md:px-8">
      <SpotlightSurface
        as="article"
        className="flex w-full max-w-[560px] flex-col overflow-hidden rounded-lg border border-outline bg-surface-card whisper-shadow"
      >
        {/* 3px Deep Pine top accent rule */}
        <div className="h-[3px] w-full bg-primary" aria-hidden="true" />

        <div className="flex flex-col gap-6 p-gutter-xl">
          <header className="flex flex-col items-center gap-2.5 pt-2 text-center">
            <div className={iconContainerClass} aria-hidden="true">
              {isPendingSettlement ? (
                <ClockIcon size={24} />
              ) : (
                <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none">
                  {isFailed ? (
                    <>
                      <path
                        d="M7 7L17 17"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        className="animate-receipt-stroke-draw"
                      />
                      <path
                        d="M17 7L7 17"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        className="animate-receipt-stroke-draw"
                      />
                    </>
                  ) : (
                    <path
                      d="M5.5 12.5L10 17L18.5 7.5"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="animate-receipt-stroke-draw"
                    />
                  )}
                </svg>
              )}
            </div>

            <span className="font-label text-label-lg text-on-surface-muted">{actionHeading}</span>
            <h1 className="font-display text-display-balance text-on-surface">
              <RollingMoney amount={heroAmount} suffix=" USD" />
            </h1>

            {idempotentReplayed || amlFlagged ? (
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {idempotentReplayed ? (
                  <Badge variant="neutral" icon={<HistoryIcon size={14} />}>
                    Idempotent Replay
                  </Badge>
                ) : null}
                {amlFlagged ? (
                  <Badge variant="caution" icon={<AlertTriangleIcon size={14} />}>
                    AML Review Flagged (≥ $10,000)
                  </Badge>
                ) : null}
              </div>
            ) : null}
          </header>

          <dl className="divide-y divide-surface-recessed border-y border-outline">
            <div className="flex items-center justify-between gap-4 py-3">
              <dt className="text-body-sm text-on-surface-muted">Transaction ID</dt>
              <dd className="break-all text-right font-mono font-mono-tabular text-mono-md text-on-surface">
                {transactionId}
              </dd>
            </div>

            <div className="flex items-center justify-between gap-4 py-3">
              <dt className="text-body-sm text-on-surface-muted">Timestamp (UTC)</dt>
              <dd className="text-right font-mono font-mono-tabular text-mono-md text-on-surface">
                {formatUtcTimestamp(createdAt)}
              </dd>
            </div>

            {settledAt ? (
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-body-sm text-on-surface-muted">Settled At (UTC)</dt>
                <dd className="text-right font-mono font-mono-tabular text-mono-md text-on-surface">
                  {formatUtcTimestamp(settledAt)}
                </dd>
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-4 py-3">
              <dt className="text-body-sm text-on-surface-muted">Source Account</dt>
              <dd className="break-all text-right font-mono font-mono-tabular text-mono-md text-on-surface">
                {fromAccountId}
              </dd>
            </div>

            {merchantName ? (
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-body-sm text-on-surface-muted">Merchant</dt>
                <dd className="text-right text-body-md font-medium text-on-surface">
                  {merchantName}
                </dd>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-body-sm text-on-surface-muted">Destination Account</dt>
                <dd className="break-all text-right font-mono font-mono-tabular text-mono-md text-on-surface">
                  {toAccountId ?? '—'}
                </dd>
              </div>
            )}

            {invoiceReference ? (
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-body-sm text-on-surface-muted">Invoice Reference</dt>
                <dd className="text-right font-mono font-mono-tabular text-mono-md text-on-surface">
                  {invoiceReference}
                </dd>
              </div>
            ) : null}

            <div className="flex items-center justify-between gap-4 py-3">
              <dt className="text-body-sm text-on-surface-muted">Principal Amount</dt>
              <dd className="text-right text-mono-md text-on-surface">
                <MoneyText amount={amount} />
              </dd>
            </div>

            {feeAmount !== undefined && feeAmount !== null ? (
              <>
                <div className="flex items-center justify-between gap-4 py-3">
                  <dt className="text-body-sm text-on-surface-muted">Merchant Fee</dt>
                  <dd className="text-right text-mono-md text-on-surface">
                    <MoneyText amount={feeAmount} />
                  </dd>
                </div>
                {totalAmount ? (
                  <div className="flex items-center justify-between gap-4 py-3">
                    <dt className="text-body-sm text-on-surface-muted">Total Debited</dt>
                    <dd className="text-right text-mono-md font-semibold text-on-surface">
                      <MoneyText amount={totalAmount} />
                    </dd>
                  </div>
                ) : null}
              </>
            ) : null}

            <div className="flex items-center justify-between gap-4 py-3">
              <dt className="text-body-sm text-on-surface-muted">Balance After</dt>
              <dd className="text-right text-mono-md font-semibold text-on-surface">
                {balanceAfter === null ? '—' : <MoneyText amount={balanceAfter} />}
              </dd>
            </div>

            <div className="flex items-center justify-between gap-4 py-3">
              <dt className="text-body-sm text-on-surface-muted">Status</dt>
              <dd>{renderStatusBadge(status)}</dd>
            </div>

            {kind === 'TRANSFER' ? (
              <div className="flex items-center justify-between gap-4 py-3">
                <dt className="text-body-sm text-on-surface-muted">Reference Note</dt>
                <dd className="text-right text-body-md text-on-surface">{referenceNote ?? '—'}</dd>
              </div>
            ) : null}
          </dl>

          <footer className="no-print flex items-center justify-between gap-3 pt-1">
            <Link
              to={backHref}
              className="inline-flex h-11 items-center justify-center gap-1.5 rounded-md border border-outline bg-surface-card px-4 font-label text-label-lg text-on-surface transition-colors duration-tactile ease-tactile hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <ArrowBackIcon size={18} />
              <span>{backLabel}</span>
            </Link>

            <Button
              type="button"
              variant="primary"
              onClick={() => {
                window.print()
              }}
            >
              <PrinterIcon size={18} />
              <span>Print Receipt</span>
            </Button>
          </footer>
        </div>
      </SpotlightSurface>
    </div>
  )
}
