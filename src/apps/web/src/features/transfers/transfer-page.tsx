import { zodResolver } from '@hookform/resolvers/zod'
import { ACCOUNT_NUMBER_REGEX } from '@workspace/contracts/common'
import { createTransferRequestSchema } from '@workspace/contracts/transfers'
import {
  AnimatedCollapse,
  Button,
  Input,
  Label,
  LockIcon,
  ShieldCheckIcon,
  SlidingTabs,
  SpotlightSurface,
} from '@workspace/ui'
import { useEffect, useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useNavigate, useSearchParams } from 'react-router'
import { z } from 'zod'

import { ConfirmationDialog } from '@/components/confirmation-dialog.js'
import { InsufficientFundsDialog } from '@/components/insufficient-funds-dialog.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { RollingMoney } from '@/components/rolling-money.js'
import { StepUpMfaDialog } from '@/components/step-up-mfa-dialog.js'
import { APP_PATHS, buildTransferReceiptPath } from '@/config/app-paths.js'
import { useIdempotencyKey } from '@/hooks/use-idempotency-key.js'
import {
  absUsdAmount,
  compareUsdAmounts,
  formatUsdAmount,
  isDecimalMoneyString,
  subtractUsdAmounts,
} from '@/lib/format-money.js'

import { useCreateTransferMutation, useTransferSourceAccounts } from './hooks/use-transfers.js'

import type { StepUpIntent } from '@/components/step-up-mfa-dialog.js'
import type { ApiProblem } from '@/lib/api-client.js'
import type { CreateTransferRequest } from '@workspace/contracts/transfers'

const STEP_UP_THRESHOLD = '2500.00'

function buildTransferPayload(values: TransferFormValues): CreateTransferRequest {
  const trimmedDest = values.destination.trim()
  const normalizedUpper = trimmedDest.toUpperCase()
  const isAccountNumber = ACCOUNT_NUMBER_REGEX.test(normalizedUpper)
  const trimmedNote = values.referenceNote.trim()

  return {
    fromAccountId: values.fromAccountId,
    ...(isAccountNumber ? { toAccountNumber: normalizedUpper } : { toAccountId: trimmedDest }),
    amount: values.amount.trim(),
    ...(trimmedNote.length > 0 ? { referenceNote: trimmedNote } : {}),
  }
}

const transferFormSchema = z
  .object({
    fromAccountId: z.string(),
    destination: z.string(),
    amount: z.string(),
    referenceNote: z.string(),
  })
  .superRefine((values, ctx) => {
    const trimmedDest = values.destination.trim()
    if (trimmedDest.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['destination'],
        message: 'Enter a destination account number (e.g., SIGMA-000002) or account UUID.',
      })
      return
    }

    const payload = buildTransferPayload(values)
    const parsed = createTransferRequestSchema.safeParse(payload)
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const firstPath = issue.path[0]
        const mappedPath =
          firstPath === 'toAccountId' || firstPath === 'toAccountNumber'
            ? ['destination']
            : issue.path
        ctx.addIssue({
          code: 'custom',
          path: mappedPath,
          message: issue.message,
        })
      }
    }
  })

type TransferFormValues = z.infer<typeof transferFormSchema>

interface PendingTransferIntent {
  readonly payload: CreateTransferRequest
  readonly fromAccountLabel: string
  readonly destinationLabel: string
}

export function TransferPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const accountsQuery = useTransferSourceAccounts()
  const createTransferMutation = useCreateTransferMutation()

  const accounts = useMemo(() => accountsQuery.data?.data ?? [], [accountsQuery.data?.data])
  const initialFromParam = searchParams.get('fromAccountId') ?? ''

  const [pendingIntent, setPendingIntent] = useState<PendingTransferIntent | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [stepUpIntent, setStepUpIntent] = useState<StepUpIntent | null>(null)
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)
  const [insufficientFundsProblem, setInsufficientFundsProblem] = useState<ApiProblem | null>(null)

  const {
    register,
    control,
    setValue,
    handleSubmit,
    formState: { errors },
  } = useForm<TransferFormValues>({
    resolver: zodResolver(transferFormSchema),
    defaultValues: {
      fromAccountId: initialFromParam,
      destination: '',
      amount: '',
      referenceNote: '',
    },
  })

  const watchedFromAccountId = useWatch({ control, name: 'fromAccountId' })
  const watchedDestination = useWatch({ control, name: 'destination' })
  const watchedAmount = useWatch({ control, name: 'amount' })
  const watchedNote = useWatch({ control, name: 'referenceNote' })

  useEffect(() => {
    if (accounts.length === 0) {
      return
    }
    const matchingExisting = accounts.some((acc) => acc.accountId === watchedFromAccountId)
    if (!matchingExisting) {
      const preferred = accounts.find((acc) => acc.accountId === initialFromParam) ?? accounts[0]
      if (preferred) {
        setValue('fromAccountId', preferred.accountId, { shouldValidate: false })
      }
    }
  }, [accounts, initialFromParam, setValue, watchedFromAccountId])

  const intentSignature = `${watchedFromAccountId}|${watchedDestination.trim()}|${watchedAmount.trim()}|${watchedNote.trim()}`
  const { getOrCreateKey, resetKey } = useIdempotencyKey(intentSignature)

  const selectedAccount =
    accounts.find((acc) => acc.accountId === watchedFromAccountId) ?? accounts[0]

  const trimmedAmount = watchedAmount.trim()
  const hasValidPreviewAmount =
    trimmedAmount.length > 0 &&
    isDecimalMoneyString(trimmedAmount) &&
    compareUsdAmounts(trimmedAmount, '0.00') > 0
  const previewAmount = hasValidPreviewAmount ? trimmedAmount : '0.0000'

  const requiresStepUp =
    hasValidPreviewAmount && compareUsdAmounts(trimmedAmount, STEP_UP_THRESHOLD) > 0

  const remainingAfter = selectedAccount
    ? subtractUsdAmounts(selectedAccount.balance, previewAmount)
    : '0.0000'
  const exceedsAvailable = selectedAccount
    ? compareUsdAmounts(previewAmount, selectedAccount.availableBalance) > 0
    : false
  const usesOverdraft =
    !exceedsAvailable &&
    selectedAccount?.accountType === 'CURRENT' &&
    compareUsdAmounts(remainingAfter, '0.0000') < 0

  const openStepUpForIntent = (intent: PendingTransferIntent) => {
    setStepUpIntent({
      action: 'TRANSFER',
      fromAccountId: intent.payload.fromAccountId,
      fromAccountLabel: intent.fromAccountLabel,
      ...(intent.payload.toAccountNumber
        ? { toAccountNumber: intent.payload.toAccountNumber }
        : { toAccountId: intent.payload.toAccountId }),
      destinationLabel: intent.destinationLabel,
      amount: intent.payload.amount,
    })
  }

  const executeTransfer = async (intent: PendingTransferIntent, stepUpToken?: string) => {
    setApiProblem(null)
    setInsufficientFundsProblem(null)
    const idempotencyKey = getOrCreateKey()

    try {
      const result = await createTransferMutation.mutateAsync({
        idempotencyKey,
        stepUpToken,
        body: intent.payload,
      })
      setConfirmOpen(false)
      setStepUpIntent(null)
      setPendingIntent(null)
      resetKey()

      await navigate(buildTransferReceiptPath(result.data.transferId), {
        state: {
          replayed: result.replayed,
          receipt: result.data,
        },
      })
    } catch (error) {
      const problem = error as ApiProblem
      setConfirmOpen(false)
      setStepUpIntent(null)

      if (problem.errorCode === 'ERR_STEP_UP_MFA_REQUIRED') {
        openStepUpForIntent(intent)
        return
      }
      if (problem.errorCode === 'ERR_INSUFFICIENT_FUNDS') {
        setInsufficientFundsProblem(problem)
        return
      }
      setApiProblem(problem)
    }
  }

  const onSubmit = handleSubmit((values) => {
    setApiProblem(null)
    setInsufficientFundsProblem(null)

    const payload = buildTransferPayload(values)
    const sourceLabel = selectedAccount?.accountNumber ?? values.fromAccountId
    const destinationLabel =
      payload.toAccountNumber ?? payload.toAccountId ?? values.destination.trim()

    setPendingIntent({
      payload,
      fromAccountLabel: sourceLabel,
      destinationLabel,
    })
    setConfirmOpen(true)
  })

  const handleConfirmTransfer = () => {
    if (!pendingIntent) {
      return
    }
    if (compareUsdAmounts(pendingIntent.payload.amount, STEP_UP_THRESHOLD) > 0) {
      setConfirmOpen(false)
      openStepUpForIntent(pendingIntent)
      return
    }
    void executeTransfer(pendingIntent)
  }

  const retryConflictAction =
    apiProblem?.errorCode === 'ERR_CONCURRENT_TX_CONFLICT' && pendingIntent ? (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        loading={createTransferMutation.isPending}
        loadingLabel="Retrying"
        onClick={() => {
          if (compareUsdAmounts(pendingIntent.payload.amount, STEP_UP_THRESHOLD) > 0) {
            openStepUpForIntent(pendingIntent)
          } else {
            void executeTransfer(pendingIntent)
          }
        }}
      >
        Retry with same idempotency key
      </Button>
    ) : undefined

  return (
    <div className="mx-auto flex w-full max-w-screen-xl flex-1 flex-col gap-6 px-4 py-7 md:px-8">
      {/* Top Gliding Segmented Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <SlidingTabs<'transfer' | 'merchant'>
          ariaLabel="Transfer or payment mode"
          value="transfer"
          onChange={(nextMode) => {
            if (nextMode === 'merchant') {
              void navigate(APP_PATHS.payments)
            }
          }}
          options={[
            { value: 'transfer', label: 'Account Transfer' },
            { value: 'merchant', label: 'Merchant Payment' },
          ]}
        />
      </div>

      <div className="grid grid-cols-12 items-start gap-gutter-lg">
        {/* Left Form Card (7 cols) */}
        <SpotlightSurface
          as="section"
          aria-label="Account transfer form"
          className="col-span-12 flex flex-col gap-gutter-md rounded-lg border border-outline bg-surface-card p-7 whisper-shadow lg:col-span-7"
        >
          <h1 className="font-headline text-headline-md text-on-surface">New account transfer</h1>

          <ProblemDetailsBanner problem={accountsQuery.error ?? null} />
          <ProblemDetailsBanner
            problem={apiProblem}
            onDismiss={() => setApiProblem(null)}
            action={retryConflictAction}
          />

          <form onSubmit={onSubmit} className="flex flex-col gap-gutter-md" noValidate>
            {/* From Account */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="transfer-from-account">From Account</Label>
              <select
                id="transfer-from-account"
                disabled={accountsQuery.isPending || createTransferMutation.isPending}
                className="h-11 w-full rounded-md border border-input-border bg-surface-card px-3.5 text-body-md text-on-surface tabular-nums focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25 disabled:opacity-60"
                {...register('fromAccountId')}
              >
                {accounts.map((acc) => (
                  <option key={acc.accountId} value={acc.accountId}>
                    {acc.accountType === 'CURRENT' ? 'Current Account' : 'Savings Account'} ·{' '}
                    {acc.accountNumber} · {formatUsdAmount(acc.availableBalance)} available
                    {acc.accountStatus === 'ACTIVE' ? '' : ` (${acc.accountStatus})`}
                  </option>
                ))}
              </select>
              {errors.fromAccountId?.message ? (
                <p role="alert" className="text-body-sm text-error">
                  {errors.fromAccountId.message}
                </p>
              ) : null}
            </div>

            {/* Destination Account (SIGMA-XXXXXX or UUID v4) */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="transfer-destination">Destination Account</Label>
              <Input
                id="transfer-destination"
                type="text"
                placeholder="SIGMA-000002 or account UUID"
                disabled={createTransferMutation.isPending}
                aria-invalid={Boolean(errors.destination)}
                aria-describedby={
                  errors.destination
                    ? 'transfer-destination-error transfer-destination-helper'
                    : 'transfer-destination-helper'
                }
                className="font-mono font-mono-tabular text-mono-md"
                {...register('destination')}
              />
              {errors.destination?.message ? (
                <p id="transfer-destination-error" role="alert" className="text-body-sm text-error">
                  {errors.destination.message}
                </p>
              ) : null}
              <span id="transfer-destination-helper" className="text-body-sm text-on-surface-muted">
                Enter a SIGMA account number (e.g., SIGMA-000002) or destination account UUID.
              </span>
            </div>

            {/* Amount (USD) */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="transfer-amount">Amount (USD)</Label>
              <div className="relative flex items-center">
                <span
                  className="pointer-events-none absolute left-3.5 font-mono font-mono-tabular text-headline-md text-on-surface-muted"
                  aria-hidden="true"
                >
                  $
                </span>
                <Input
                  id="transfer-amount"
                  type="text"
                  inputMode="decimal"
                  placeholder="0.00"
                  disabled={createTransferMutation.isPending}
                  aria-invalid={Boolean(errors.amount)}
                  aria-describedby={
                    errors.amount
                      ? 'transfer-amount-error transfer-amount-helper'
                      : 'transfer-amount-helper'
                  }
                  className="h-12 pl-8 font-mono font-mono-tabular text-headline-md"
                  {...register('amount')}
                />
              </div>
              {errors.amount?.message ? (
                <p id="transfer-amount-error" role="alert" className="text-body-sm text-error">
                  {errors.amount.message}
                </p>
              ) : null}
              <span
                id="transfer-amount-helper"
                className="text-body-sm text-on-surface-muted tabular-nums"
              >
                Daily transfer cap $5,000.00 UTC · Step-up MFA required above $2,500.00
              </span>
            </div>

            {/* Contextual Step-Up MFA Callout (> $2,500.00) */}
            <AnimatedCollapse open={requiresStepUp}>
              <div
                role="note"
                className="flex items-center gap-2.5 rounded-md border border-success-border bg-primary-tint p-3 text-on-primary-tint"
              >
                <ShieldCheckIcon size={18} className="shrink-0" />
                <span className="text-body-sm text-on-primary-tint tabular-nums">
                  Step-up verification required for transfers above $2,500.00.
                </span>
              </div>
            </AnimatedCollapse>

            {/* Reference Note */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="transfer-note">
                Reference Note <span className="font-normal text-on-surface-muted">(optional)</span>
              </Label>
              <Input
                id="transfer-note"
                type="text"
                placeholder="Add an internal memo"
                disabled={createTransferMutation.isPending}
                aria-invalid={Boolean(errors.referenceNote)}
                {...register('referenceNote')}
              />
              {errors.referenceNote?.message ? (
                <p role="alert" className="text-body-sm text-error">
                  {errors.referenceNote.message}
                </p>
              ) : null}
            </div>

            <div className="pt-1">
              <Button
                type="submit"
                variant="primary"
                fullWidth
                disabled={accounts.length === 0}
                loading={createTransferMutation.isPending}
                loadingLabel="Processing transfer"
              >
                Review Transfer
              </Button>
            </div>
          </form>
        </SpotlightSurface>

        {/* Right Live Summary Card (5 cols, Warm Oat #F2EEE8) */}
        <SpotlightSurface
          as="aside"
          aria-label="Transfer summary"
          className="col-span-12 flex flex-col gap-5 rounded-lg border border-outline bg-surface-recessed p-7 lg:col-span-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-title text-title-md text-on-surface">Transfer Summary</h2>
            <span className="font-label text-label-sm text-on-surface-muted">Live preview</span>
          </div>

          <dl className="divide-y divide-outline border-y border-outline">
            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-body-sm text-on-surface-muted">From</dt>
              <dd className="font-mono font-mono-tabular text-mono-md text-on-surface">
                {selectedAccount?.accountNumber ?? '—'}
              </dd>
            </div>

            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-body-sm text-on-surface-muted">To</dt>
              <dd className="break-all text-right font-mono font-mono-tabular text-mono-md text-on-surface">
                {watchedDestination.trim() || '—'}
              </dd>
            </div>

            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-body-sm text-on-surface-muted">Amount</dt>
              <dd className="font-mono font-mono-tabular text-mono-md font-semibold text-on-surface">
                <RollingMoney amount={previewAmount} suffix=" USD" />
              </dd>
            </div>

            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-body-sm text-on-surface-muted">Fee</dt>
              <dd className="font-mono font-mono-tabular text-mono-md text-on-surface">$0.00</dd>
            </div>

            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-body-sm text-on-surface-muted">Overdraft Impact</dt>
              <dd
                className={`text-right text-body-sm font-medium tabular-nums ${
                  exceedsAvailable ? 'text-error' : usesOverdraft ? 'text-caution' : 'text-success'
                }`}
              >
                {selectedAccount === undefined ? (
                  '—'
                ) : exceedsAvailable ? (
                  'Exceeds available limit'
                ) : usesOverdraft ? (
                  <>
                    Uses <RollingMoney amount={absUsdAmount(remainingAfter)} /> overdraft
                  </>
                ) : (
                  <>
                    None (<RollingMoney amount={remainingAfter} /> remaining)
                  </>
                )}
              </dd>
            </div>
          </dl>

          <div className="flex items-center gap-2 text-on-surface-muted">
            <LockIcon size={16} className="shrink-0 text-primary" />
            <span className="text-body-sm text-on-surface-muted">
              Protected by single-use{' '}
              <code className="font-mono font-mono-tabular text-mono-sm text-on-surface">
                X-Idempotency-Key
              </code>
            </span>
          </div>
        </SpotlightSurface>
      </div>

      {/* Confirmation Dialog */}
      <ConfirmationDialog
        open={confirmOpen && pendingIntent !== null}
        title="Review transfer details"
        description="Verify the recipient and amount before committing this double-entry transfer."
        rows={
          pendingIntent
            ? [
                { label: 'From Account', value: pendingIntent.fromAccountLabel, monospace: true },
                {
                  label: 'Destination',
                  value: pendingIntent.destinationLabel,
                  monospace: true,
                },
                {
                  label: 'Amount',
                  value: `${formatUsdAmount(pendingIntent.payload.amount)} USD`,
                  monospace: true,
                  emphasize: true,
                },
                { label: 'Fee', value: '$0.00', monospace: true },
                {
                  label: 'Reference Note',
                  value: pendingIntent.payload.referenceNote ?? '—',
                },
              ]
            : []
        }
        notice={
          pendingIntent && compareUsdAmounts(pendingIntent.payload.amount, STEP_UP_THRESHOLD) > 0
            ? 'Transfers above $2,500.00 require 6-digit TOTP step-up verification in the next step.'
            : undefined
        }
        confirmLabel={
          pendingIntent && compareUsdAmounts(pendingIntent.payload.amount, STEP_UP_THRESHOLD) > 0
            ? 'Continue to Step-Up MFA'
            : 'Confirm & Send'
        }
        loadingLabel="Sending transfer"
        isPending={createTransferMutation.isPending}
        onConfirm={handleConfirmTransfer}
        onCancel={() => setConfirmOpen(false)}
      />

      {/* Step-Up MFA Dialog (> $2,500.00 or 403 ERR_STEP_UP_MFA_REQUIRED) */}
      <StepUpMfaDialog
        open={stepUpIntent !== null}
        intent={stepUpIntent}
        onClose={() => setStepUpIntent(null)}
        onVerified={(proof) => {
          if (pendingIntent) {
            void executeTransfer(pendingIntent, proof.stepUpToken)
          }
        }}
      />

      {/* Insufficient Funds Dialog */}
      <InsufficientFundsDialog
        open={insufficientFundsProblem !== null}
        problem={insufficientFundsProblem}
        actionLabel="Edit Transfer Amount"
        onClose={() => setInsufficientFundsProblem(null)}
      />
    </div>
  )
}
