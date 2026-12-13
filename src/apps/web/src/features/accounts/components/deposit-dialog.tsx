import { zodResolver } from '@hookform/resolvers/zod'
import { createDepositRequestSchema } from '@workspace/contracts/accounts'
import {
  AlertTriangleIcon,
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
import { useDepositMutation } from '@/features/accounts/hooks/use-accounts.js'
import { useIdempotencyKey } from '@/hooks/use-idempotency-key.js'
import { asApiProblem } from '@/lib/api-client.js'
import { applyProblemFieldErrors } from '@/lib/apply-problem-field-errors.js'
import { formatUsdAmount } from '@/lib/format-money.js'

import type {
  AccountResponse,
  DepositResponse,
  IdempotentMutationResult,
} from '@/features/accounts/hooks/use-accounts.js'
import type { ApiProblem } from '@/lib/api-client.js'
import type { CreateDepositRequest } from '@workspace/contracts/accounts'

const depositFormSchema = z
  .object({
    amount: z.string(),
    referenceNote: z.string(),
  })
  .superRefine((data, ctx) => {
    const trimmedNote = data.referenceNote.trim()
    const payload: CreateDepositRequest = {
      amount: data.amount.trim(),
      ...(trimmedNote.length > 0 ? { referenceNote: trimmedNote } : {}),
    }
    const parsed = createDepositRequestSchema.safeParse(payload)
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

type DepositFormValues = z.infer<typeof depositFormSchema>

const POINTER_MAP: Readonly<Record<string, keyof DepositFormValues>> = {
  '/amount': 'amount',
  '/referenceNote': 'referenceNote',
}

export interface DepositDialogProps {
  readonly account: AccountResponse | null
  readonly onClose: () => void
}

function DepositFormContent({
  account,
  isPending,
  onSubmitDeposit,
  onClose,
}: {
  readonly account: AccountResponse
  readonly isPending: boolean
  readonly onSubmitDeposit: (args: {
    readonly idempotencyKey: string
    readonly body: CreateDepositRequest
  }) => Promise<IdempotentMutationResult<DepositResponse>>
  readonly onClose: () => void
}) {
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)
  const [settledReceipt, setSettledReceipt] =
    useState<IdempotentMutationResult<DepositResponse> | null>(null)

  const {
    register,
    control,
    setError,
    handleSubmit,
    formState: { errors },
  } = useForm<DepositFormValues>({
    resolver: zodResolver(depositFormSchema),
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
    const body: CreateDepositRequest = {
      amount: values.amount.trim(),
      ...(trimmedNote.length > 0 ? { referenceNote: trimmedNote } : {}),
    }

    try {
      const result = await onSubmitDeposit({
        idempotencyKey: getOrCreateKey(
          `${account.accountId}|${body.amount}|${body.referenceNote ?? ''}`,
        ),
        body,
      })
      resetKey()
      setSettledReceipt(result)
    } catch (error) {
      const problem = asApiProblem(error)
      applyProblemFieldErrors(problem, setError, POINTER_MAP)
      setApiProblem(problem)
    }
  })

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
                Deposit confirmed
              </DialogTitle>
              <DialogDescription className="font-mono font-mono-tabular text-mono-sm">
                {account.accountNumber}
              </DialogDescription>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close deposit receipt"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-muted transition-colors hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <CloseIcon size={18} />
          </button>
        </header>

        {settledReceipt.replayed || receipt.amlFlagged ? (
          <div className="flex flex-wrap items-center gap-2">
            {settledReceipt.replayed ? (
              <Badge variant="neutral" icon={<HistoryIcon size={14} />}>
                Idempotent Replay
              </Badge>
            ) : null}
            {receipt.amlFlagged ? (
              <Badge variant="caution" icon={<AlertTriangleIcon size={14} />}>
                AML Review Flagged (≥ $10,000)
              </Badge>
            ) : null}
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
            <dt className="text-body-sm text-on-surface-muted">Amount Credited</dt>
            <dd className="text-right text-mono-md font-semibold text-success">
              <MoneyText amount={receipt.amount} prefix="+" />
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
            Deposit funds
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
          aria-label="Close deposit modal"
          className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-muted transition-colors hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
        >
          <CloseIcon size={18} />
        </button>
      </header>

      <ProblemDetailsBanner problem={apiProblem} onDismiss={() => setApiProblem(null)} />

      <form onSubmit={onSubmit} className="flex flex-col gap-4" noValidate>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="deposit-amount-input">Amount (USD)</Label>
          <div className="relative flex items-center">
            <span
              className="pointer-events-none absolute left-3.5 font-mono font-mono-tabular text-mono-md text-on-surface-muted"
              aria-hidden="true"
            >
              $
            </span>
            <Input
              id="deposit-amount-input"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              disabled={isPending}
              aria-invalid={Boolean(errors.amount)}
              aria-describedby={
                errors.amount
                  ? 'deposit-amount-error deposit-amount-helper'
                  : 'deposit-amount-helper'
              }
              className="pl-7 font-mono font-mono-tabular text-mono-md"
              {...register('amount')}
            />
          </div>
          {errors.amount?.message ? (
            <p id="deposit-amount-error" role="alert" className="text-body-sm text-error">
              {errors.amount.message}
            </p>
          ) : null}
          <span
            id="deposit-amount-helper"
            className="text-body-sm text-on-surface-muted tabular-nums"
          >
            Current balance: {formatUsdAmount(account.balance)} · Ceiling: $50,000.00
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="deposit-note-input">
            Reference Note <span className="font-normal text-on-surface-muted">(optional)</span>
          </Label>
          <Input
            id="deposit-note-input"
            type="text"
            placeholder="Payroll or ACH funding memo"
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
          <Button type="submit" variant="primary" loading={isPending} loadingLabel="Depositing">
            Confirm Deposit
          </Button>
        </footer>
      </form>
    </>
  )
}

/**
 * Atomic idempotent deposit dialog (`POST /api/v1/accounts/:accountId/deposits`, SR-3.2, UR-4, UC-05).
 * Uses `useIdempotencyKey` (UUID v4 reused on retry), `<input type="text" inputMode="decimal" autoComplete="off" />`,
 * disabled pending submit, zero optimistic balance updates, and displays a digital receipt summary on `201`.
 */
export function DepositDialog({ account, onClose }: DepositDialogProps) {
  const depositMutation = useDepositMutation()

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !depositMutation.isPending) {
      onClose()
    }
  }

  return (
    <DialogRoot open={account !== null} onOpenChange={handleOpenChange}>
      <DialogPortal>
        <DialogBackdrop />
        <DialogPopup className="max-w-[440px] gap-5">
          {account ? (
            <DepositFormContent
              key={account.accountId}
              account={account}
              isPending={depositMutation.isPending}
              onSubmitDeposit={({ idempotencyKey, body }) =>
                depositMutation.mutateAsync({
                  accountId: account.accountId,
                  idempotencyKey,
                  body,
                })
              }
              onClose={onClose}
            />
          ) : null}
        </DialogPopup>
      </DialogPortal>
    </DialogRoot>
  )
}
