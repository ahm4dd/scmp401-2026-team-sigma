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
import { MoneyText } from '@/components/money-text.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { RollingMoney } from '@/components/rolling-money.js'
import { StepUpMfaDialog } from '@/components/step-up-mfa-dialog.js'
import { APP_PATHS, buildTransferReceiptPath } from '@/config/app-paths.js'
import { useIdempotencyKey } from '@/hooks/use-idempotency-key.js'
import { asApiProblem } from '@/lib/api-client.js'
import { applyProblemFieldErrors } from '@/lib/apply-problem-field-errors.js'
import {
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

function normalizeDestinationValue(rawDestination: string): {
  readonly normalized: string
  readonly isAccountNumber: boolean
} {
  const trimmed = rawDestination.trim()
  const upper = trimmed.toUpperCase()
  const isAccountNumber = ACCOUNT_NUMBER_REGEX.test(upper)
  return {
    normalized: isAccountNumber ? upper : trimmed,
    isAccountNumber,
  }
}

function buildTransferPayload(values: TransferFormValues): CreateTransferRequest {
  const { normalized, isAccountNumber } = normalizeDestinationValue(values.destination)
  const trimmedNote = values.referenceNote.trim()

  return {
    fromAccountId: values.fromAccountId,
    ...(isAccountNumber ? { toAccountNumber: normalized } : { toAccountId: normalized }),
    amount: values.amount.trim(),
    ...(trimmedNote.length > 0 ? { referenceNote: trimmedNote } : {}),
  }
}

function computeTransferSignature(values: {
  readonly fromAccountId: string
  readonly destination: string
  readonly amount: string
  readonly referenceNote: string
}): string {
  const { normalized } = normalizeDestinationValue(values.destination)
  return `${values.fromAccountId}|${normalized}|${values.amount.trim()}|${values.referenceNote.trim()}`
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

const POINTER_MAP: Readonly<Record<string, keyof TransferFormValues>> = {
  '/fromAccountId': 'fromAccountId',
  '/toAccountId': 'destination',
  '/toAccountNumber': 'destination',
  '/amount': 'amount',
  '/referenceNote': 'referenceNote',
}

interface PendingTransferIntent {
  readonly signature: string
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
    setError,
    setFocus,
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

  const intentSignature = computeTransferSignature({
    fromAccountId: watchedFromAccountId,
    destination: watchedDestination,
    amount: watchedAmount,
    referenceNote: watchedNote,
  })
  const { getOrCreateKey, resetKey } = useIdempotencyKey(intentSignature)

  const activePendingIntent =
    pendingIntent && pendingIntent.signature === intentSignature ? pendingIntent : null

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

  const exceedsAvailable =
    hasValidPreviewAmount && selectedAccount
      ? compareUsdAmounts(previewAmount, selectedAccount.availableBalance) > 0
      : false
  const usesOverdraft =
    hasValidPreviewAmount &&
    !exceedsAvailable &&
    selectedAccount?.accountType === 'CURRENT' &&
    compareUsdAmounts(subtractUsdAmounts(selectedAccount.balance, previewAmount), '0.0000') < 0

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
    const idempotencyKey = getOrCreateKey(intent.signature)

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

      // Never pass financial receipts or balances through React Router location.state / history.state (Rule 04).
      await navigate(buildTransferReceiptPath(result.data.transferId))
    } catch (error) {
      const problem = asApiProblem(error)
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
      applyProblemFieldErrors(problem, setError, POINTER_MAP)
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
      signature: computeTransferSignature(values),
      payload,
      fromAccountLabel: sourceLabel,
      destinationLabel,
    })
    setConfirmOpen(true)
  })

  const handleConfirmTransfer = () => {
    if (!activePendingIntent) {
      return
    }
    if (compareUsdAmounts(activePendingIntent.payload.amount, STEP_UP_THRESHOLD) > 0) {
      setConfirmOpen(false)
      openStepUpForIntent(activePendingIntent)
      return
    }
    void executeTransfer(activePendingIntent)
  }

  const retryConflictAction =
    apiProblem?.errorCode === 'ERR_CONCURRENT_TX_CONFLICT' && activePendingIntent ? (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        loading={createTransferMutation.isPending}
        loadingLabel="Retrying"
        onClick={() => {
          if (compareUsdAmounts(activePendingIntent.payload.amount, STEP_UP_THRESHOLD) > 0) {
            openStepUpForIntent(activePendingIntent)
          } else {
            void executeTransfer(activePendingIntent)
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

          <ProblemDetailsBanner
            problem={accountsQuery.error ?? null}
            action={
              accountsQuery.error ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={accountsQuery.isFetching}
                  loadingLabel="Retrying"
                  onClick={() => {
                    void accountsQuery.refetch()
                  }}
                >
                  Retry
                </Button>
              ) : undefined
            }
          />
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
                autoComplete="off"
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
                  autoComplete="off"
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

        {/* Right Live Summary Card (5 cols, Warm Oat #F2EEE8 — server-authoritative capacity, zero projected balances) */}
        <SpotlightSurface
          as="aside"
          aria-label="Transfer summary"
          className="col-span-12 flex flex-col gap-5 rounded-lg border border-outline bg-surface-recessed p-7 lg:col-span-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-title text-title-md text-on-surface">Transfer Summary</h2>
            <span className="font-label text-label-sm text-on-surface-muted">Server limits</span>
          </div>

          <dl className="divide-y divide-outline border-y border-outline">
            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-body-sm text-on-surface-muted">From</dt>
              <dd className="font-mono font-mono-tabular text-mono-md text-on-surface">
                {selectedAccount?.accountNumber ?? '—'}
              </dd>
            </div>

            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-body-sm text-on-surface-muted">Available Balance</dt>
              <dd className="text-mono-md text-on-surface">
                {selectedAccount ? <MoneyText amount={selectedAccount.availableBalance} /> : '—'}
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
              <dt className="text-body-sm text-on-surface-muted">
                {selectedAccount?.accountType === 'SAVINGS'
                  ? 'Balance Floor Check'
                  : 'Overdraft Check'}
              </dt>
              <dd
                className={`text-right text-body-sm font-medium tabular-nums ${
                  exceedsAvailable ? 'text-error' : usesOverdraft ? 'text-caution' : 'text-success'
                }`}
              >
                {selectedAccount === undefined || !hasValidPreviewAmount
                  ? '—'
                  : exceedsAvailable
                    ? 'Exceeds available limit'
                    : usesOverdraft
                      ? 'Uses authorized overdraft'
                      : 'Within posted balance'}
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
        open={confirmOpen && activePendingIntent !== null}
        title="Review transfer details"
        description="Verify the recipient and amount before committing this double-entry transfer."
        rows={
          activePendingIntent
            ? [
                {
                  label: 'From Account',
                  value: activePendingIntent.fromAccountLabel,
                  monospace: true,
                },
                {
                  label: 'Destination',
                  value: activePendingIntent.destinationLabel,
                  monospace: true,
                },
                {
                  label: 'Amount',
                  value: `${formatUsdAmount(activePendingIntent.payload.amount)} USD`,
                  monospace: true,
                  emphasize: true,
                },
                { label: 'Fee', value: '$0.00', monospace: true },
                {
                  label: 'Reference Note',
                  value: activePendingIntent.payload.referenceNote ?? '—',
                },
              ]
            : []
        }
        notice={
          activePendingIntent &&
          compareUsdAmounts(activePendingIntent.payload.amount, STEP_UP_THRESHOLD) > 0
            ? 'Transfers above $2,500.00 require 6-digit TOTP step-up verification in the next step.'
            : undefined
        }
        confirmLabel={
          activePendingIntent &&
          compareUsdAmounts(activePendingIntent.payload.amount, STEP_UP_THRESHOLD) > 0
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
          if (activePendingIntent) {
            void executeTransfer(activePendingIntent, proof.stepUpToken)
          }
        }}
      />

      {/* Insufficient Funds Dialog (restores focus to amount input on close, T8) */}
      <InsufficientFundsDialog
        open={insufficientFundsProblem !== null}
        problem={insufficientFundsProblem}
        actionLabel="Edit Transfer Amount"
        onClose={() => {
          setInsufficientFundsProblem(null)
          window.requestAnimationFrame(() => {
            setFocus('amount')
          })
        }}
      />
    </div>
  )
}
