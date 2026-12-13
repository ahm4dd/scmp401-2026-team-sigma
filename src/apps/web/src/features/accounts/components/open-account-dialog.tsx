import { zodResolver } from '@hookform/resolvers/zod'
import { createAccountRequestSchema } from '@workspace/contracts/accounts'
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
import { useNavigate } from 'react-router'
import { z } from 'zod'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { buildAccountDetailPath } from '@/config/app-paths.js'
import { useCreateAccountMutation } from '@/features/accounts/hooks/use-accounts.js'
import { asApiProblem } from '@/lib/api-client.js'
import { applyProblemFieldErrors } from '@/lib/apply-problem-field-errors.js'
import { compareUsdAmounts, isDecimalMoneyString } from '@/lib/format-money.js'

import type { AccountResponse } from '@/features/accounts/hooks/use-accounts.js'
import type { ApiProblem } from '@/lib/api-client.js'
import type { CreateAccountRequest } from '@workspace/contracts/accounts'

const openAccountFormSchema = z
  .object({
    accountType: createAccountRequestSchema.shape.accountType,
    openingDeposit: z.string(),
  })
  .superRefine((data, ctx) => {
    const trimmed = data.openingDeposit.trim()
    const payload: CreateAccountRequest = {
      accountType: data.accountType,
      ...(trimmed.length > 0 ? { openingDeposit: trimmed } : {}),
    }

    const contractResult = createAccountRequestSchema.safeParse(payload)
    if (!contractResult.success) {
      for (const issue of contractResult.error.issues) {
        ctx.addIssue({
          code: 'custom',
          path: issue.path,
          message: issue.message,
        })
      }
      return
    }

    if (
      data.accountType === 'SAVINGS' &&
      trimmed.length > 0 &&
      isDecimalMoneyString(trimmed) &&
      compareUsdAmounts(trimmed, '100.00') < 0
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['openingDeposit'],
        message: 'Savings account requires an opening deposit of at least $100.00.',
      })
    }
  })

type OpenAccountFormValues = z.infer<typeof openAccountFormSchema>

const POINTER_MAP: Readonly<Record<string, keyof OpenAccountFormValues>> = {
  '/accountType': 'accountType',
  '/openingDeposit': 'openingDeposit',
}

export interface OpenAccountDialogProps {
  readonly open: boolean
  readonly onClose: () => void
}

function OpenAccountFormContent({
  isPending,
  onSubmitPayload,
  onSuccessCreated,
  onClose,
}: {
  readonly isPending: boolean
  readonly onSubmitPayload: (payload: CreateAccountRequest) => Promise<AccountResponse>
  readonly onSuccessCreated: (account: AccountResponse) => void
  readonly onClose: () => void
}) {
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)

  const {
    register,
    control,
    setError,
    handleSubmit,
    formState: { errors },
  } = useForm<OpenAccountFormValues>({
    resolver: zodResolver(openAccountFormSchema),
    defaultValues: {
      accountType: 'CURRENT',
      openingDeposit: '',
    },
  })

  const selectedType = useWatch({ control, name: 'accountType' })

  const onSubmit = handleSubmit(async (values) => {
    setApiProblem(null)
    const trimmedDeposit = values.openingDeposit.trim()
    const payload: CreateAccountRequest = {
      accountType: values.accountType,
      ...(trimmedDeposit.length > 0 ? { openingDeposit: trimmedDeposit } : {}),
    }

    try {
      const created = await onSubmitPayload(payload)
      onSuccessCreated(created)
    } catch (error) {
      const problem = asApiProblem(error)
      applyProblemFieldErrors(problem, setError, POINTER_MAP)
      setApiProblem(problem)
    }
  })

  return (
    <>
      <header className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <DialogTitle className="font-headline text-headline-lg text-on-surface">
            Open a new account
          </DialogTitle>
          <DialogDescription>
            Select an account type and opening deposit. Eligibility is evaluated by your server-side
            Trust Tier.
          </DialogDescription>
        </div>
        <button
          type="button"
          disabled={isPending}
          onClick={onClose}
          aria-label="Close modal"
          className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
        >
          <CloseIcon size={18} />
        </button>
      </header>

      <ProblemDetailsBanner problem={apiProblem} onDismiss={() => setApiProblem(null)} />

      <form onSubmit={onSubmit} className="flex flex-col gap-gutter-md" noValidate>
        <fieldset className="flex flex-col gap-2.5">
          <legend className="sr-only">Account type</legend>

          <label
            className={`flex cursor-pointer items-start gap-3 rounded-md border p-4 transition-colors duration-tactile ease-tactile ${
              selectedType === 'CURRENT'
                ? 'border-primary bg-primary-tint/40'
                : 'border-outline bg-surface-card hover:bg-surface-recessed/50'
            }`}
          >
            <input
              type="radio"
              value="CURRENT"
              disabled={isPending}
              className="mt-0.5 border-input-border text-primary focus:ring-primary"
              {...register('accountType')}
            />
            <div className="flex flex-col gap-0.5">
              <span className="font-label text-label-lg text-on-surface">Current Account</span>
              <span className="text-body-sm text-on-surface-muted tabular-nums">
                Everyday spending with risk-tiered overdraft up to $500.00 (Low/Medium Trust Tier)
              </span>
            </div>
          </label>

          <label
            className={`flex cursor-pointer items-start gap-3 rounded-md border p-4 transition-colors duration-tactile ease-tactile ${
              selectedType === 'SAVINGS'
                ? 'border-primary bg-primary-tint/40'
                : 'border-outline bg-surface-card hover:bg-surface-recessed/50'
            }`}
          >
            <input
              type="radio"
              value="SAVINGS"
              disabled={isPending}
              className="mt-0.5 border-input-border text-primary focus:ring-primary"
              {...register('accountType')}
            />
            <div className="flex flex-col gap-0.5">
              <span className="font-label text-label-lg text-on-surface">Savings Account</span>
              <span className="text-body-sm text-on-surface-muted tabular-nums">
                2.50% annual rate (credited monthly) · $100.00 minimum opening deposit &amp; floor
              </span>
            </div>
          </label>
        </fieldset>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <Label htmlFor="opening-deposit-input">Opening Deposit (USD)</Label>
            <span className="font-label text-label-sm text-on-surface-muted">
              {selectedType === 'SAVINGS' ? 'Required · min $100.00' : 'Optional'}
            </span>
          </div>
          <div className="relative flex items-center">
            <span
              className="pointer-events-none absolute left-3.5 font-mono font-mono-tabular text-mono-md text-on-surface-muted"
              aria-hidden="true"
            >
              $
            </span>
            <Input
              id="opening-deposit-input"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              placeholder={selectedType === 'SAVINGS' ? '100.00' : '0.00'}
              disabled={isPending}
              aria-invalid={Boolean(errors.openingDeposit)}
              aria-describedby={
                errors.openingDeposit
                  ? 'opening-deposit-error opening-deposit-helper'
                  : 'opening-deposit-helper'
              }
              className="pl-7 font-mono font-mono-tabular text-mono-md"
              {...register('openingDeposit')}
            />
          </div>
          {errors.openingDeposit?.message ? (
            <p id="opening-deposit-error" role="alert" className="text-body-sm text-error">
              {errors.openingDeposit.message}
            </p>
          ) : null}
          <span
            id="opening-deposit-helper"
            className="text-body-sm text-on-surface-muted tabular-nums"
          >
            Maximum single self-service deposit is $50,000.00 (AML flag at ≥ $10,000.00).
          </span>
        </div>

        <footer className="flex items-center justify-end gap-3 border-t border-outline pt-3">
          <Button type="button" variant="ghost" disabled={isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={isPending} loadingLabel="Opening">
            Open Account
          </Button>
        </footer>
      </form>
    </>
  )
}

/**
 * Accessible Open Account dialog built on `@base-ui/react` `Dialog` and RHF + `createAccountRequestSchema`.
 * Enforces Savings `openingDeposit >= $100.00` (SR-2.3) using pure BigInt comparison, surfaces
 * server risk/floor/ceiling errors, and navigates to `/accounts/:accountId` on `201 Created` (IA §6).
 */
export function OpenAccountDialog({ open, onClose }: OpenAccountDialogProps) {
  const navigate = useNavigate()
  const createAccountMutation = useCreateAccountMutation()

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !createAccountMutation.isPending) {
      onClose()
    }
  }

  return (
    <DialogRoot open={open} onOpenChange={handleOpenChange}>
      <DialogPortal>
        <DialogBackdrop />
        <DialogPopup className="max-w-[480px] gap-gutter-lg">
          {open ? (
            <OpenAccountFormContent
              isPending={createAccountMutation.isPending}
              onSubmitPayload={(payload) => createAccountMutation.mutateAsync(payload)}
              onSuccessCreated={(created) => {
                onClose()
                void navigate(buildAccountDetailPath(created.accountId))
              }}
              onClose={onClose}
            />
          ) : null}
        </DialogPopup>
      </DialogPortal>
    </DialogRoot>
  )
}
