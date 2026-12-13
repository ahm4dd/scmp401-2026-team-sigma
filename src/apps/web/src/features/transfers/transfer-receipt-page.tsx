import { useLocation, useParams } from 'react-router'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { ReceiptCard } from '@/components/receipt-card.js'

import { useTransferReceipt } from './hooks/use-transfers.js'

import type { TransferResponse } from './hooks/use-transfers.js'

interface TransferReceiptLocationState {
  readonly replayed?: boolean
  readonly receipt?: TransferResponse
}

export function TransferReceiptPage() {
  const { transferId = '' } = useParams<{ transferId: string }>()
  const location = useLocation()
  const state = (location.state as TransferReceiptLocationState | null) ?? null

  const receiptQuery = useTransferReceipt(transferId, state?.receipt)

  if (receiptQuery.isPending) {
    return (
      <div className="flex flex-1 items-start justify-center px-4 py-10 md:px-8">
        <div
          role="status"
          aria-live="polite"
          className="h-96 w-full max-w-[560px] animate-pulse rounded-lg border border-outline bg-surface-card"
        >
          <span className="sr-only">Loading transfer receipt</span>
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
      kind="TRANSFER"
      transactionId={receipt.transactionId}
      createdAt={receipt.createdAt}
      fromAccountId={receipt.fromAccountId}
      toAccountId={receipt.toAccountId}
      amount={receipt.amount}
      balanceAfter={receipt.balanceAfter}
      status={receipt.status}
      referenceNote={receipt.referenceNote}
      amlFlagged={receipt.amlFlagged}
      idempotentReplayed={Boolean(state?.replayed)}
    />
  )
}
