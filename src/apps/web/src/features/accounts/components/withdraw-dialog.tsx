import { zodResolver } from '@hookform/resolvers/zod'
import { createWithdrawalRequestSchema } from '@workspace/contracts/accounts'
import {
  Button,
  CloseIcon,
  DialogBackdrop,
  DialogDescription,
  DialogPopup,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  Input,
  Label,
} from '@workspace/ui'
import { useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'

import { InsufficientFundsDialog } from '@/components/insufficient-funds-dialog.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { useWithdrawMutation } from '@/features/accounts/hooks/use-accounts.js'
import { useIdempotencyKey } from '@/hooks/use-idempotency-key.js'
import { formatUsdAmount } from '@/lib/format-money.js'

import type { AccountResponse } from '@/features/accounts/hooks/use-accounts.js'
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

export interface WithdrawDialogProps {
  readonly account: AccountResponse | null
  readonly onClose: () => void
}

function WithdrawFormContent({
  account,
  isPending,
  onSubmitWithdraw,
  onInsufficientFunds,
  onClose,
}: {
  readonly account: AccountResponse
  readonly isPending: boolean
  readonly onSubmitWithdraw: (args: {
    readonly idempotencyKey: string
    readonly body: CreateWithdrawalRequest
  }) => Promise<void>
  readonly onInsufficientFunds: (problem: ApiProblem) => void
  readonly onClose: () => void
}) {
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)

  const {
    register,
    control,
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
    const trimmedNote = values.referenceNote.trim()
    const body: CreateWithdrawalRequest = {
      amount: values.amount.trim(),
      ...(trimmedNote.length > 0 ? { referenceNote: trimmedNote } : {}),
    }

    try {
      await onSubmitWithdraw({
        idempotencyKey: getOrCreateKey(),
        body,
      })
      resetKey()
      onClose()
    } catch (error) {
      const problem = error as ApiProblem
      if (problem.errorCode === 'ERR_INSUFFICIENT_FUNDS') {
        onInsufficientFunds(problem)
      } else {
        setApiProblem(problem)
      }
    }
  })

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
 * Atomic idempotent withdrawal dialog (`POST /api/v1/accounts/:accountId/withdrawals`, SR-3.1).
 * Works for both Current and Savings accounts, respects Savings `$100.00` floor and `$2,000.00/day`
 * cap, reuses `X-Idempotency-Key` on retry, and opens `InsufficientFundsDialog` on `422 ERR_INSUFFICIENT_FUNDS`.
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
    <>
      <DialogRoot open={account !== null} onOpenChange={handleOpenChange}>
        <DialogPortal>
          <DialogBackdrop />
          <DialogPopup className="max-w-[440px] gap-5">
            {account ? (
              <WithdrawFormContent
                key={account.accountId}
                account={account}
                isPending={withdrawMutation.isPending}
                onInsufficientFunds={setInsufficientFundsProblem}
                onSubmitWithdraw={async ({ idempotencyKey, body }) => {
                  await withdrawMutation.mutateAsync({
                    accountId: account.accountId,
                    idempotencyKey,
                    body,
                  })
                }}
                onClose={onClose}
              />
            ) : null}
          </DialogPopup>
        </DialogPortal>
      </DialogRoot>

      <InsufficientFundsDialog
        open={insufficientFundsProblem !== null}
        problem={insufficientFundsProblem}
        actionLabel="Edit Withdrawal Amount"
        onClose={() => setInsufficientFundsProblem(null)}
      />
    </>
  )
}
