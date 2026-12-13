import { useLocation, useParams } from 'react-router'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { ReceiptCard } from '@/components/receipt-card.js'

import { usePaymentReceipt } from './hooks/use-payments.js'

import type { PaymentResponse } from './hooks/use-payments.js'

interface PaymentReceiptLocationState {
  readonly replayed?: boolean
  readonly receipt?: PaymentResponse
}

export function PaymentReceiptPage() {
  const { paymentId = '' } = useParams<{ paymentId: string }>()
  const location = useLocation()
  const state = (location.state as PaymentReceiptLocationState | null) ?? null

  const receiptQuery = usePaymentReceipt(paymentId, state?.receipt)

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
      <div className="mx-auto w-full max-w-[560px] px-4 py-10 md:px-8">
        <ProblemDetailsBanner problem={receiptQuery.error ?? null} />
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
      idempotentReplayed={Boolean(state?.replayed)}
    />
  )
}
