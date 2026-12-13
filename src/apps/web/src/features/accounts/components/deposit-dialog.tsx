import { zodResolver } from '@hookform/resolvers/zod'
import { createDepositRequestSchema } from '@workspace/contracts/accounts'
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

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { useDepositMutation } from '@/features/accounts/hooks/use-accounts.js'
import { useIdempotencyKey } from '@/hooks/use-idempotency-key.js'
import { formatUsdAmount } from '@/lib/format-money.js'

import type { AccountResponse } from '@/features/accounts/hooks/use-accounts.js'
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
  }) => Promise<void>
  readonly onClose: () => void
}) {
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)

  const {
    register,
    control,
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
      await onSubmitDeposit({
        idempotencyKey: getOrCreateKey(),
        body,
      })
      resetKey()
      onClose()
    } catch (error) {
      setApiProblem(error as ApiProblem)
    }
  })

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
 * Atomic idempotent deposit dialog (`POST /api/v1/accounts/:accountId/deposits`, SR-3.2).
 * Uses `useIdempotencyKey` (UUID v4 reused on retry), `<input type="text" inputMode="decimal" />`,
 * disabled pending submit, and zero optimistic balance updates.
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
              onSubmitDeposit={async ({ idempotencyKey, body }) => {
                await depositMutation.mutateAsync({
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
  )
}
