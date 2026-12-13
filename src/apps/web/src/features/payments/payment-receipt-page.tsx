import { ArrowBackIcon, Button } from '@workspace/ui'
import { Link, useParams } from 'react-router'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { ReceiptCard } from '@/components/receipt-card.js'
import { APP_PATHS } from '@/config/app-paths.js'
import { useCurrentUser } from '@/hooks/use-auth-session.js'
import { ROLES } from '@/lib/rbac.js'
import { isReceiptReplayed } from '@/lib/receipt-replay-store.js'

import { usePaymentReceipt } from './hooks/use-payments.js'

export function PaymentReceiptPage() {
  const { paymentId = '' } = useParams<{ paymentId: string }>()
  const { data: session } = useCurrentUser()
  const receiptQuery = usePaymentReceipt(paymentId)

  const isStaffOrAuditor =
    session?.user.role === ROLES.BANK_STAFF || session?.user.role === ROLES.ADMIN_AUDITOR
  const fallbackHref = isStaffOrAuditor ? APP_PATHS.adminReportsAudit : APP_PATHS.dashboard
  const fallbackLabel = isStaffOrAuditor ? 'Back to Audit Trail' : 'Back to Overview'

  if (receiptQuery.isPending) {
    return (
      <div className="flex flex-1 items-start justify-center px-4 py-10 md:px-8">
        <div
          role="status"
          aria-live="polite"
          className="h-96 w-full max-w-[560px] animate-pulse rounded-lg border border-outline bg-surface-card"
        >
          <span className="sr-only">Loading payment receipt</span>
        </div>
      </div>
    )
  }

  if (receiptQuery.error || !receiptQuery.data) {
    return (
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-4 px-4 py-10 md:px-8">
        <ProblemDetailsBanner
          problem={receiptQuery.error ?? null}
          action={
            <div className="flex flex-wrap items-center gap-2.5">
              {receiptQuery.error &&
              receiptQuery.error.status !== 403 &&
              receiptQuery.error.status !== 404 ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={receiptQuery.isFetching}
                  loadingLabel="Retrying"
                  onClick={() => {
                    void receiptQuery.refetch()
                  }}
                >
                  Retry
                </Button>
              ) : null}
              <Link
                to={fallbackHref}
                className="inline-flex h-9 items-center gap-1.5 rounded-md border border-outline bg-surface-card px-3 font-label text-label-sm text-on-surface transition-colors hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <ArrowBackIcon size={16} />
                <span>{fallbackLabel}</span>
              </Link>
            </div>
          }
        />
      </div>
    )
  }

  const receipt = receiptQuery.data

  return (
    <ReceiptCard
      kind="PAYMENT"
      transactionId={receipt.transactionId}
      createdAt={receipt.createdAt}
      settledAt={receipt.settledAt}
      fromAccountId={receipt.fromAccountId}
      merchantName={receipt.merchantName}
      invoiceReference={receipt.invoiceReference}
      amount={receipt.amount}
      feeAmount={receipt.feeAmount}
      totalAmount={receipt.totalAmount}
      balanceAfter={receipt.balanceAfter}
      status={receipt.status}
      amlFlagged={receipt.amlFlagged}
      idempotentReplayed={isReceiptReplayed(receipt.paymentId)}
    />
  )
}
