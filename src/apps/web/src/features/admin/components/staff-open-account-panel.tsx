import { zodResolver } from '@hookform/resolvers/zod'
import { createAccountRequestSchema } from '@workspace/contracts/accounts'
import { uuidV4Schema } from '@workspace/contracts/common'
import {
  AnimatedCollapse,
  Badge,
  Button,
  CheckCircleIcon,
  Input,
  Label,
  PlusIcon,
  SpotlightSurface,
} from '@workspace/ui'
import { useEffect, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { z } from 'zod'

import { MoneyText } from '@/components/money-text.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { useStaffCreateAccountMutation } from '@/features/admin/hooks/use-admin-governance.js'
import { asApiProblem } from '@/lib/api-client.js'
import { applyProblemFieldErrors } from '@/lib/apply-problem-field-errors.js'
import { compareUsdAmounts, isDecimalMoneyString } from '@/lib/format-money.js'

import type { AccountResponse } from '@/features/admin/hooks/use-admin-governance.js'
import type { ApiProblem } from '@/lib/api-client.js'
import type { CreateAccountRequest } from '@workspace/contracts/accounts'

const staffOpenAccountFormSchema = z
  .object({
    ownerUserId: uuidV4Schema,
    accountType: createAccountRequestSchema.shape.accountType,
    openingDeposit: z.string(),
  })
  .superRefine((data, ctx) => {
    const trimmedDeposit = data.openingDeposit.trim()
    const payload: CreateAccountRequest = {
      ownerUserId: data.ownerUserId,
      accountType: data.accountType,
      ...(trimmedDeposit.length > 0 ? { openingDeposit: trimmedDeposit } : {}),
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
      trimmedDeposit.length > 0 &&
      isDecimalMoneyString(trimmedDeposit) &&
      compareUsdAmounts(trimmedDeposit, '100.00') < 0
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['openingDeposit'],
        message: 'Savings account requires an opening deposit of at least $100.00.',
      })
    }
  })

type StaffOpenAccountFormValues = z.infer<typeof staffOpenAccountFormSchema>

const STAFF_OPEN_FIELD_POINTERS: Readonly<Record<string, keyof StaffOpenAccountFormValues>> = {
  '/ownerUserId': 'ownerUserId',
  '/accountType': 'accountType',
  '/openingDeposit': 'openingDeposit',
}

export interface StaffOpenAccountPanelProps {
  readonly initialUserId?: string
  readonly onAccountCreated?: (account: AccountResponse) => void
}

/**
 * `BANK_STAFF`-only staff-assisted account creation panel (`POST /api/v1/accounts` with `ownerUserId`,
 * `IA §5.3`, `IA §6`, `IA §7 #10`, `ADR 0013`, `SR-2.1`–`SR-2.3`, `UC-02`).
 * Must be mounted strictly inside `<RoleGate allowed={[ROLES.BANK_STAFF]}>`.
 */
export function StaffOpenAccountPanel({
  initialUserId,
  onAccountCreated,
}: StaffOpenAccountPanelProps) {
  const createAccountMutation = useStaffCreateAccountMutation()
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)
  const [createdAccount, setCreatedAccount] = useState<AccountResponse | null>(null)

  const {
    register,
    control,
    handleSubmit,
    setValue,
    setError,
    resetField,
    formState: { errors },
  } = useForm<StaffOpenAccountFormValues>({
    resolver: zodResolver(staffOpenAccountFormSchema),
    defaultValues: {
      ownerUserId: initialUserId ?? '',
      accountType: 'CURRENT',
      openingDeposit: '',
    },
  })

  useEffect(() => {
    if (initialUserId) {
      setValue('ownerUserId', initialUserId, { shouldValidate: true })
    }
  }, [initialUserId, setValue])

  const selectedType = useWatch({ control, name: 'accountType' })

  const onSubmit = handleSubmit(async (values) => {
    setApiProblem(null)
    setCreatedAccount(null)

    const trimmedDeposit = values.openingDeposit.trim()
    const payload: CreateAccountRequest = {
      ownerUserId: values.ownerUserId,
      accountType: values.accountType,
      ...(trimmedDeposit.length > 0 ? { openingDeposit: trimmedDeposit } : {}),
    }

    try {
      const account = await createAccountMutation.mutateAsync(payload)
      setCreatedAccount(account)
      resetField('openingDeposit')
      onAccountCreated?.(account)
    } catch (error) {
      const problem = asApiProblem(error)
      setApiProblem(problem)
      applyProblemFieldErrors(problem, setError, STAFF_OPEN_FIELD_POINTERS)
    }
  })

  return (
    <SpotlightSurface
      as="section"
      aria-label="Staff-assisted account opening"
      className="flex flex-col gap-5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-headline text-headline-md text-on-surface">
              Staff-Assisted Account Opening
            </h2>
            <Badge variant="accent" icon={<PlusIcon size={13} />}>
              BANK_STAFF Only · UC-02
            </Badge>
          </div>
          <p className="text-body-sm text-on-surface-muted">
            Opens a risk-tiered <code className="font-mono">CURRENT</code> or{' '}
            <code className="font-mono">SAVINGS</code> account on a verified customer&apos;s behalf
            (SR-2.1–SR-2.3, ADR 0013).
          </p>
        </div>
      </div>

      <ProblemDetailsBanner problem={apiProblem} onDismiss={() => setApiProblem(null)} />

      <AnimatedCollapse open={createdAccount !== null}>
        {createdAccount ? (
          <div
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-success-border bg-success-bg px-4 py-3 text-success"
          >
            <div className="flex items-start gap-2.5">
              <CheckCircleIcon size={18} className="mt-0.5 shrink-0" />
              <div className="flex flex-col gap-0.5">
                <p className="font-label text-label-sm text-success">
                  Opened {createdAccount.accountType} account {createdAccount.accountNumber} (Tier{' '}
                  {createdAccount.trustTier})
                </p>
                <p className="font-mono font-mono-tabular text-mono-sm text-success/90">
                  Balance <MoneyText amount={createdAccount.balance} /> · Overdraft{' '}
                  <MoneyText amount={createdAccount.overdraftLimit} />
                </p>
              </div>
            </div>
          </div>
        ) : null}
      </AnimatedCollapse>

      <form onSubmit={onSubmit} className="grid grid-cols-12 gap-4" noValidate>
        <div className="col-span-12 flex flex-col gap-1.5 md:col-span-5">
          <Label htmlFor="staff-open-owner-id">Customer Owner UUID</Label>
          <Input
            id="staff-open-owner-id"
            type="text"
            placeholder="11111111-1111-4111-8111-111111111111"
            aria-invalid={Boolean(errors.ownerUserId)}
            aria-describedby={errors.ownerUserId ? 'staff-open-owner-id-error' : undefined}
            className="font-mono font-mono-tabular text-mono-md"
            {...register('ownerUserId')}
          />
          {errors.ownerUserId ? (
            <p id="staff-open-owner-id-error" role="alert" className="text-body-sm text-error">
              {errors.ownerUserId.message}
            </p>
          ) : null}
        </div>

        <div className="col-span-12 flex flex-col gap-1.5 md:col-span-3">
          <Label htmlFor="staff-open-account-type">Account Type</Label>
          <select
            id="staff-open-account-type"
            aria-invalid={Boolean(errors.accountType)}
            className="h-11 w-full rounded-md border border-input-border bg-surface-card px-3.5 font-mono font-mono-tabular text-mono-md text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
            {...register('accountType')}
          >
            <option value="CURRENT">CURRENT</option>
            <option value="SAVINGS">SAVINGS</option>
          </select>
        </div>

        <div className="col-span-12 flex flex-col gap-1.5 md:col-span-4">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="staff-open-deposit">Opening Deposit (USD)</Label>
            <span className="font-label text-label-sm text-on-surface-muted">
              {selectedType === 'SAVINGS' ? 'Min $100.00' : 'Optional'}
            </span>
          </div>
          <Input
            id="staff-open-deposit"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            placeholder={selectedType === 'SAVINGS' ? '100.00' : '0.00'}
            aria-invalid={Boolean(errors.openingDeposit)}
            aria-describedby={errors.openingDeposit ? 'staff-open-deposit-error' : undefined}
            className="font-mono font-mono-tabular text-mono-md"
            {...register('openingDeposit')}
          />
          {errors.openingDeposit ? (
            <p id="staff-open-deposit-error" role="alert" className="text-body-sm text-error">
              {errors.openingDeposit.message}
            </p>
          ) : null}
        </div>

        <div className="col-span-12 flex justify-end">
          <Button
            type="submit"
            variant="primary"
            loading={createAccountMutation.isPending}
            loadingLabel="Opening Account"
          >
            <PlusIcon size={16} />
            <span>Open Customer Account</span>
          </Button>
        </div>
      </form>
    </SpotlightSurface>
  )
}
