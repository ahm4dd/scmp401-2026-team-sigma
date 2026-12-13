import { zodResolver } from '@hookform/resolvers/zod'
import { createWithdrawalRequestSchema } from '@workspace/contracts/accounts'
import {
  AlertCircleIcon,
  Badge,
  Button,
  CheckCircleIcon,
  CloseIcon,
  DialogBackdrop,
  DialogDescription,
  DialogPopup,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  HistoryIcon,
  Input,
  Label,
} from '@workspace/ui'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'

import { MoneyText } from '@/components/money-text.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { useWithdrawMutation } from '@/features/accounts/hooks/use-accounts.js'
import { useIdempotencyKey } from '@/hooks/use-idempotency-key.js'
import { asApiProblem } from '@/lib/api-client.js'
import { applyProblemFieldErrors } from '@/lib/apply-problem-field-errors.js'
import { formatUsdAmount } from '@/lib/format-money.js'

import type {
  AccountResponse,
  IdempotentMutationResult,
  WithdrawalResponse,
} from '@/features/accounts/hooks/use-accounts.js'
import type { ApiProblem } from '@/lib/api-client.js'
import type { CreateWithdrawalRequest } from '@workspace/contracts/accounts'

const withdrawFormSchema = z
  .object({
    amount: z.string(),
    referenceNote: z.string(),
  })
  .superRefine((data, ctx) => {
    const trimmedNote = data.referenceNote.trim()
    const payload: CreateWithdrawalRequest = {
      amount: data.amount.trim(),
      ...(trimmedNote.length > 0 ? { referenceNote: trimmedNote } : {}),
    }
    const parsed = createWithdrawalRequestSchema.safeParse(payload)
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({
          code: 'custom',
          path: issue.path,
          message: issue.message,
        })
      }
    }
  })

type WithdrawFormValues = z.infer<typeof withdrawFormSchema>

const POINTER_MAP: Readonly<Record<string, keyof WithdrawFormValues>> = {
  '/amount': 'amount',
  '/referenceNote': 'referenceNote',
}

export interface WithdrawDialogProps {
  readonly account: AccountResponse | null
  readonly onClose: () => void
}

function WithdrawFormContent({
  account,
  isPending,
  insufficientFundsProblem,
  onInsufficientFundsChange,
  onSubmitWithdraw,
  onClose,
}: {
  readonly account: AccountResponse
  readonly isPending: boolean
  readonly insufficientFundsProblem: ApiProblem | null
  readonly onInsufficientFundsChange: (problem: ApiProblem | null) => void
  readonly onSubmitWithdraw: (args: {
    readonly idempotencyKey: string
    readonly body: CreateWithdrawalRequest
  }) => Promise<IdempotentMutationResult<WithdrawalResponse>>
  readonly onClose: () => void
}) {
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)
  const [settledReceipt, setSettledReceipt] =
    useState<IdempotentMutationResult<WithdrawalResponse> | null>(null)

  const {
    register,
    control,
    setError,
    setFocus,
    handleSubmit,
    formState: { errors },
  } = useForm<WithdrawFormValues>({
    resolver: zodResolver(withdrawFormSchema),
    defaultValues: {
      amount: '',
      referenceNote: '',
    },
  })

  const watchedAmount = useWatch({ control, name: 'amount' })
  const watchedNote = useWatch({ control, name: 'referenceNote' })
  const intentSignature = `${account.accountId}|${watchedAmount.trim()}|${watchedNote.trim()}`
  const { getOrCreateKey, resetKey } = useIdempotencyKey(intentSignature)

  const onSubmit = handleSubmit(async (values) => {
    setApiProblem(null)
    onInsufficientFundsChange(null)
    const trimmedNote = values.referenceNote.trim()
    const body: CreateWithdrawalRequest = {
      amount: values.amount.trim(),
      ...(trimmedNote.length > 0 ? { referenceNote: trimmedNote } : {}),
    }

    try {
      const result = await onSubmitWithdraw({
        idempotencyKey: getOrCreateKey(
          `${account.accountId}|${body.amount}|${body.referenceNote ?? ''}`,
        ),
        body,
      })
      resetKey()
      setSettledReceipt(result)
    } catch (error) {
      const problem = asApiProblem(error)
      if (problem.errorCode === 'ERR_INSUFFICIENT_FUNDS') {
        onInsufficientFundsChange(problem)
      } else {
        applyProblemFieldErrors(problem, setError, POINTER_MAP)
        setApiProblem(problem)
      }
    }
  })

  if (insufficientFundsProblem) {
    return (
      <>
        <div className="flex items-start gap-3.5">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-error-border bg-error-bg text-error"
            aria-hidden="true"
          >
            <AlertCircleIcon size={20} />
          </div>
          <div className="flex min-w-0 flex-col gap-1.5">
            <DialogTitle>Insufficient funds</DialogTitle>
            <DialogDescription className="text-pretty tabular-nums">
              {insufficientFundsProblem.detail}
            </DialogDescription>
          </div>
        </div>

        <div className="flex items-center justify-between rounded-md border border-error-border bg-error-bg px-3.5 py-2.5">
          <span className="font-mono font-mono-tabular text-mono-sm text-error">
            {insufficientFundsProblem.errorCode} · {insufficientFundsProblem.requestId}
          </span>
        </div>

        <div className="flex justify-end pt-1">
          <Button
            type="button"
            variant="primary"
            fullWidth
            onClick={() => {
              onInsufficientFundsChange(null)
              window.requestAnimationFrame(() => {
                setFocus('amount')
              })
            }}
          >
            Edit Withdrawal Amount
          </Button>
        </div>
      </>
    )
  }

  if (settledReceipt) {
    const receipt = settledReceipt.data
    return (
      <>
        <header className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-success-border bg-success-bg text-success"
              aria-hidden="true"
            >
              <CheckCircleIcon size={20} />
            </div>
            <div className="flex flex-col gap-0.5">
              <DialogTitle className="font-headline text-headline-lg text-on-surface">
                Withdrawal confirmed
              </DialogTitle>
              <DialogDescription className="font-mono font-mono-tabular text-mono-sm">
                {account.accountNumber}
              </DialogDescription>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close withdrawal receipt"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-muted transition-colors hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <CloseIcon size={18} />
          </button>
        </header>

        {settledReceipt.replayed ? (
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="neutral" icon={<HistoryIcon size={14} />}>
              Idempotent Replay
            </Badge>
          </div>
        ) : null}

        <dl className="divide-y divide-outline rounded-md border border-outline bg-surface-recessed px-4">
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-body-sm text-on-surface-muted">Transaction ID</dt>
            <dd className="break-all text-right font-mono font-mono-tabular text-mono-sm text-on-surface">
              {receipt.transactionId}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-body-sm text-on-surface-muted">Amount Withdrawn</dt>
            <dd className="text-right text-mono-md font-semibold text-on-surface">
              <MoneyText amount={receipt.amount} prefix="-" />
            </dd>
          </div>
          <div className="flex items-center justify-between gap-3 py-2.5">
            <dt className="text-body-sm text-on-surface-muted">Balance After</dt>
            <dd className="text-right text-mono-md font-semibold text-on-surface">
              <MoneyText amount={receipt.balanceAfter} />
            </dd>
          </div>
          {receipt.referenceNote ? (
            <div className="flex items-center justify-between gap-3 py-2.5">
              <dt className="text-body-sm text-on-surface-muted">Reference Note</dt>
              <dd className="text-right text-body-sm text-on-surface">{receipt.referenceNote}</dd>
            </div>
          ) : null}
        </dl>

        <footer className="flex justify-end border-t border-outline pt-3">
          <Button type="button" variant="primary" onClick={onClose}>
            Done
          </Button>
        </footer>
      </>
    )
  }

  return (
    <>
      <header className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <DialogTitle className="font-headline text-headline-lg text-on-surface">
            Withdraw funds
          </DialogTitle>
          <DialogDescription className="font-mono font-mono-tabular text-mono-sm">
            {account.accountType === 'CURRENT' ? 'Current Account' : 'Savings Account'} ·{' '}
            {account.accountNumber}
          </DialogDescription>
        </div>
        <button
          type="button"
          disabled={isPending}
          onClick={onClose}
          aria-label="Close withdrawal modal"
          className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-muted transition-colors hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
        >
          <CloseIcon size={18} />
        </button>
      </header>

      <ProblemDetailsBanner problem={apiProblem} onDismiss={() => setApiProblem(null)} />

      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="withdraw-amount-input">Amount (USD)</Label>
          <div className="relative flex items-center">
            <span
              className="pointer-events-none absolute left-3.5 font-mono font-mono-tabular text-mono-md text-on-surface-muted"
              aria-hidden="true"
            >
              $
            </span>
            <Input
              id="withdraw-amount-input"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              disabled={isPending}
              aria-invalid={Boolean(errors.amount)}
              aria-describedby={
                errors.amount
                  ? 'withdraw-amount-error withdraw-amount-helper'
                  : 'withdraw-amount-helper'
              }
              className="pl-7 font-mono font-mono-tabular text-mono-md"
              {...register('amount')}
            />
          </div>
          {errors.amount?.message ? (
            <p id="withdraw-amount-error" role="alert" className="text-body-sm text-error">
              {errors.amount.message}
            </p>
          ) : null}
          <span
            id="withdraw-amount-helper"
            className="text-body-sm text-on-surface-muted tabular-nums"
          >
            Available to withdraw: {formatUsdAmount(account.availableBalance)} · Daily cap $2,000.00
            UTC
            {account.accountType === 'SAVINGS'
              ? ` · Floor ${formatUsdAmount(account.minBalanceFloor)}`
              : ''}
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="withdraw-note-input">
            Reference Note <span className="font-normal text-on-surface-muted">(optional)</span>
          </Label>
          <Input
            id="withdraw-note-input"
            type="text"
            placeholder="Branch or ATM cash memo"
            disabled={isPending}
            aria-invalid={Boolean(errors.referenceNote)}
            {...register('referenceNote')}
          />
          {errors.referenceNote?.message ? (
            <p role="alert" className="text-body-sm text-error">
              {errors.referenceNote.message}
            </p>
          ) : null}
        </div>

        <footer className="flex items-center justify-end gap-3 border-t border-outline pt-3">
          <Button type="button" variant="ghost" disabled={isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={isPending} loadingLabel="Withdrawing">
            Confirm Withdrawal
          </Button>
        </footer>
      </form>
    </>
  )
}

/**
 * Atomic idempotent withdrawal dialog (`POST /api/v1/accounts/:accountId/withdrawals`, SR-3.1, UC-03).
 * Works for both Current and Savings accounts, avoids stacked dialog portals by transitioning into
 * `role="alertdialog"` in-place on `422 ERR_INSUFFICIENT_FUNDS` (preserving input & restoring focus),
 * and displays a receipt summary on `201`.
 */
export function WithdrawDialog({ account, onClose }: WithdrawDialogProps) {
  const withdrawMutation = useWithdrawMutation()
  const [insufficientFundsProblem, setInsufficientFundsProblem] = useState<ApiProblem | null>(null)

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !withdrawMutation.isPending) {
      setInsufficientFundsProblem(null)
      onClose()
    }
  }

  return (
    <DialogRoot open={account !== null} onOpenChange={handleOpenChange}>
      <DialogPortal>
        <DialogBackdrop />
        <DialogPopup
          role={insufficientFundsProblem ? 'alertdialog' : 'dialog'}
          className="max-w-[440px] gap-5"
        >
          {account ? (
            <WithdrawFormContent
              key={account.accountId}
              account={account}
              isPending={withdrawMutation.isPending}
              insufficientFundsProblem={insufficientFundsProblem}
              onInsufficientFundsChange={setInsufficientFundsProblem}
              onSubmitWithdraw={({ idempotencyKey, body }) =>
                withdrawMutation.mutateAsync({
                  accountId: account.accountId,
                  idempotencyKey,
                  body,
                })
              }
              onClose={() => {
                setInsufficientFundsProblem(null)
                onClose()
              }}
            />
          ) : null}
        </DialogPopup>
      </DialogPortal>
    </DialogRoot>
  )
}
