import { zodResolver } from '@hookform/resolvers/zod'
import { createPaymentRequestSchema } from '@workspace/contracts/payments'
import { Button, Input, Label, LockIcon, SlidingTabs, SpotlightSurface } from '@workspace/ui'
import { useEffect, useMemo, useState } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useNavigate } from 'react-router'

import { ConfirmationDialog } from '@/components/confirmation-dialog.js'
import { InsufficientFundsDialog } from '@/components/insufficient-funds-dialog.js'
import { MoneyText } from '@/components/money-text.js'
import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { RollingMoney } from '@/components/rolling-money.js'
import { APP_PATHS, buildPaymentReceiptPath } from '@/config/app-paths.js'
import { useIdempotencyKey } from '@/hooks/use-idempotency-key.js'
import {
  absUsdAmount,
  compareUsdAmounts,
  formatUsdAmount,
  isDecimalMoneyString,
  subtractUsdAmounts,
  sumUsdAmounts,
} from '@/lib/format-money.js'

import {
  useCreatePaymentMutation,
  useMerchantsQuery,
  usePaymentSourceAccounts,
} from './hooks/use-payments.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type { CreatePaymentRequest } from '@workspace/contracts/payments'

interface PendingPaymentIntent {
  readonly payload: CreatePaymentRequest
  readonly fromAccountLabel: string
  readonly merchantName: string
  readonly feeAmount: string
  readonly totalAmount: string
}

export function PaymentPage() {
  const navigate = useNavigate()
  const accountsQuery = usePaymentSourceAccounts()
  const merchantsQuery = useMerchantsQuery()
  const createPaymentMutation = useCreatePaymentMutation()

  const accounts = useMemo(() => accountsQuery.data?.data ?? [], [accountsQuery.data?.data])
  const merchants = useMemo(() => merchantsQuery.data?.data ?? [], [merchantsQuery.data?.data])

  const [pendingIntent, setPendingIntent] = useState<PendingPaymentIntent | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)
  const [insufficientFundsProblem, setInsufficientFundsProblem] = useState<ApiProblem | null>(null)

  const {
    register,
    control,
    setValue,
    handleSubmit,
    formState: { errors },
  } = useForm<CreatePaymentRequest>({
    resolver: zodResolver(createPaymentRequestSchema),
    defaultValues: {
      fromAccountId: '',
      merchantId: '',
      invoiceReference: '',
      amount: '',
    },
  })

  const watchedFromAccountId = useWatch({ control, name: 'fromAccountId' })
  const watchedMerchantId = useWatch({ control, name: 'merchantId' })
  const watchedInvoiceReference = useWatch({ control, name: 'invoiceReference' })
  const watchedAmount = useWatch({ control, name: 'amount' })

  useEffect(() => {
    if (accounts.length > 0 && !accounts.some((acc) => acc.accountId === watchedFromAccountId)) {
      const firstAccount = accounts[0]
      if (firstAccount) {
        setValue('fromAccountId', firstAccount.accountId, { shouldValidate: false })
      }
    }
  }, [accounts, setValue, watchedFromAccountId])

  useEffect(() => {
    if (merchants.length > 0 && !merchants.some((m) => m.merchantId === watchedMerchantId)) {
      const firstMerchant = merchants[0]
      if (firstMerchant) {
        setValue('merchantId', firstMerchant.merchantId, { shouldValidate: false })
      }
    }
  }, [merchants, setValue, watchedMerchantId])

  const intentSignature = `${watchedFromAccountId}|${watchedMerchantId}|${watchedInvoiceReference.trim()}|${watchedAmount.trim()}`
  const { getOrCreateKey, resetKey } = useIdempotencyKey(intentSignature)

  const selectedAccount =
    accounts.find((acc) => acc.accountId === watchedFromAccountId) ?? accounts[0]
  const selectedMerchant = merchants.find((m) => m.merchantId === watchedMerchantId) ?? merchants[0]

  const trimmedAmount = watchedAmount.trim()
  const hasValidAmount =
    trimmedAmount.length > 0 &&
    isDecimalMoneyString(trimmedAmount) &&
    compareUsdAmounts(trimmedAmount, '0.00') > 0
  const previewPrincipal = hasValidAmount ? trimmedAmount : '0.0000'
  const merchantFee = selectedMerchant?.feeAmount ?? '0.0000'
  const previewTotalDebit = hasValidAmount
    ? sumUsdAmounts([previewPrincipal, merchantFee])
    : merchantFee

  const remainingAfter = selectedAccount
    ? subtractUsdAmounts(selectedAccount.balance, previewTotalDebit)
    : '0.0000'
  const exceedsAvailable = selectedAccount
    ? compareUsdAmounts(previewTotalDebit, selectedAccount.availableBalance) > 0
    : false
  const usesOverdraft =
    !exceedsAvailable &&
    selectedAccount?.accountType === 'CURRENT' &&
    compareUsdAmounts(remainingAfter, '0.0000') < 0

  const executePayment = async (intent: PendingPaymentIntent) => {
    setApiProblem(null)
    setInsufficientFundsProblem(null)
    const idempotencyKey = getOrCreateKey()

    try {
      const result = await createPaymentMutation.mutateAsync({
        idempotencyKey,
        body: intent.payload,
      })
      setConfirmOpen(false)
      setPendingIntent(null)
      resetKey()

      await navigate(buildPaymentReceiptPath(result.data.paymentId), {
        state: {
          replayed: result.replayed,
          receipt: result.data,
        },
      })
    } catch (error) {
      const problem = error as ApiProblem
      setConfirmOpen(false)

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

    const fee = selectedMerchant?.feeAmount ?? '0.0000'
    const total = sumUsdAmounts([values.amount.trim(), fee])

    setPendingIntent({
      payload: {
        fromAccountId: values.fromAccountId,
        merchantId: values.merchantId,
        invoiceReference: values.invoiceReference.trim(),
        amount: values.amount.trim(),
      },
      fromAccountLabel: selectedAccount?.accountNumber ?? values.fromAccountId,
      merchantName: selectedMerchant
        ? `${selectedMerchant.name} (${selectedMerchant.merchantCode})`
        : values.merchantId,
      feeAmount: fee,
      totalAmount: total,
    })
    setConfirmOpen(true)
  })

  const recoveryAction =
    apiProblem?.errorCode === 'ERR_PAYMENT_GATEWAY_TIMEOUT' && pendingIntent ? (
      <div className="flex flex-col gap-2">
        <p className="text-body-sm text-error">
          External gateway did not respond within the 5s timeout / circuit breaker window. Any
          pending hold was atomically released with zero debit — safe to retry with the same
          idempotency key.
        </p>
        <div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            loading={createPaymentMutation.isPending}
            loadingLabel="Retrying payment"
            onClick={() => {
              void executePayment(pendingIntent)
            }}
          >
            Retry with same idempotency key
          </Button>
        </div>
      </div>
    ) : apiProblem?.errorCode === 'ERR_PAYMENT_DECLINED' ? (
      <p className="text-body-sm text-error">
        Any pending settlement hold was atomically released with zero balance debit. Verify your
        invoice reference or contact the merchant before resubmitting.
      </p>
    ) : apiProblem?.errorCode === 'ERR_CONCURRENT_TX_CONFLICT' && pendingIntent ? (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        loading={createPaymentMutation.isPending}
        loadingLabel="Retrying payment"
        onClick={() => {
          void executePayment(pendingIntent)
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
          value="merchant"
          onChange={(nextMode) => {
            if (nextMode === 'transfer') {
              void navigate(APP_PATHS.transfers)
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
          aria-label="Merchant payment form"
          className="col-span-12 flex flex-col gap-gutter-md rounded-lg border border-outline bg-surface-card p-7 whisper-shadow lg:col-span-7"
        >
          <h1 className="font-headline text-headline-md text-on-surface">New merchant payment</h1>

          <ProblemDetailsBanner problem={accountsQuery.error ?? merchantsQuery.error ?? null} />
          <ProblemDetailsBanner
            problem={apiProblem}
            onDismiss={() => setApiProblem(null)}
            action={recoveryAction}
          />

          <form onSubmit={onSubmit} className="flex flex-col gap-gutter-md" noValidate>
            {/* From Account */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="payment-from-account">From Account</Label>
              <select
                id="payment-from-account"
                disabled={accountsQuery.isPending || createPaymentMutation.isPending}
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

            {/* Registered Merchant */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="payment-merchant">Registered Merchant / Biller</Label>
              <select
                id="payment-merchant"
                disabled={merchantsQuery.isPending || createPaymentMutation.isPending}
                className="h-11 w-full rounded-md border border-input-border bg-surface-card px-3.5 text-body-md text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25 disabled:opacity-60"
                {...register('merchantId')}
              >
                {merchants.map((merchant) => (
                  <option key={merchant.merchantId} value={merchant.merchantId}>
                    {merchant.name} · {merchant.merchantCode} ({formatUsdAmount(merchant.feeAmount)}{' '}
                    fee)
                  </option>
                ))}
              </select>
              {errors.merchantId?.message ? (
                <p role="alert" className="text-body-sm text-error">
                  {errors.merchantId.message}
                </p>
              ) : null}
            </div>

            {/* Invoice Reference */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="payment-invoice">Invoice Reference</Label>
              <Input
                id="payment-invoice"
                type="text"
                placeholder="INV-2026-12-88412"
                disabled={createPaymentMutation.isPending}
                aria-invalid={Boolean(errors.invoiceReference)}
                aria-describedby={errors.invoiceReference ? 'payment-invoice-error' : undefined}
                className="font-mono font-mono-tabular text-mono-md"
                {...register('invoiceReference')}
              />
              {errors.invoiceReference?.message ? (
                <p id="payment-invoice-error" role="alert" className="text-body-sm text-error">
                  {errors.invoiceReference.message}
                </p>
              ) : null}
            </div>

            {/* Principal Amount (USD) */}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="payment-amount">Principal Amount (USD)</Label>
              <div className="relative flex items-center">
                <span
                  className="pointer-events-none absolute left-3.5 font-mono font-mono-tabular text-headline-md text-on-surface-muted"
                  aria-hidden="true"
                >
                  $
                </span>
                <Input
                  id="payment-amount"
                  type="text"
                  inputMode="decimal"
                  placeholder="0.00"
                  disabled={createPaymentMutation.isPending}
                  aria-invalid={Boolean(errors.amount)}
                  aria-describedby={
                    errors.amount
                      ? 'payment-amount-error payment-amount-helper'
                      : 'payment-amount-helper'
                  }
                  className="h-12 pl-8 font-mono font-mono-tabular text-headline-md"
                  {...register('amount')}
                />
              </div>
              {errors.amount?.message ? (
                <p id="payment-amount-error" role="alert" className="text-body-sm text-error">
                  {errors.amount.message}
                </p>
              ) : null}
              <span
                id="payment-amount-helper"
                className="text-body-sm text-on-surface-muted tabular-nums"
              >
                Total debit equals principal plus merchant processing fee (
                {formatUsdAmount(merchantFee)}). Failed or timed-out gateway holds release
                atomically.
              </span>
            </div>

            <div className="pt-1">
              <Button
                type="submit"
                variant="primary"
                fullWidth
                disabled={accounts.length === 0 || merchants.length === 0}
                loading={createPaymentMutation.isPending}
                loadingLabel="Processing payment"
              >
                Review Payment
              </Button>
            </div>
          </form>
        </SpotlightSurface>

        {/* Right Live Summary Card (5 cols, Warm Oat #F2EEE8) */}
        <SpotlightSurface
          as="aside"
          aria-label="Payment summary"
          className="col-span-12 flex flex-col gap-5 rounded-lg border border-outline bg-surface-recessed p-7 lg:col-span-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="font-title text-title-md text-on-surface">Payment Summary</h2>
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
              <dt className="text-body-sm text-on-surface-muted">Merchant</dt>
              <dd className="text-right text-body-md font-medium text-on-surface">
                {selectedMerchant ? (
                  <span className="flex flex-col items-end">
                    <span>{selectedMerchant.name}</span>
                    <span className="font-mono font-mono-tabular text-mono-sm text-on-surface-muted">
                      {selectedMerchant.merchantCode}
                    </span>
                  </span>
                ) : (
                  '—'
                )}
              </dd>
            </div>

            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-body-sm text-on-surface-muted">Invoice</dt>
              <dd className="text-right font-mono font-mono-tabular text-mono-md text-on-surface">
                {watchedInvoiceReference.trim() || '—'}
              </dd>
            </div>

            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-body-sm text-on-surface-muted">Principal</dt>
              <dd className="font-mono font-mono-tabular text-mono-md text-on-surface">
                <RollingMoney amount={previewPrincipal} suffix=" USD" />
              </dd>
            </div>

            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-body-sm text-on-surface-muted">Merchant Fee</dt>
              <dd className="text-mono-md text-on-surface">
                <MoneyText amount={merchantFee} />
              </dd>
            </div>

            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-body-sm font-medium text-on-surface">Total Debit</dt>
              <dd className="font-mono font-mono-tabular text-mono-md font-semibold text-on-surface">
                <RollingMoney amount={previewTotalDebit} suffix=" USD" />
              </dd>
            </div>

            <div className="flex items-center justify-between gap-3 py-3">
              <dt className="text-body-sm text-on-surface-muted">Balance Impact</dt>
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
        title="Review merchant payment"
        description="Confirm principal, merchant processing fee, and total debit before settlement."
        rows={
          pendingIntent
            ? [
                { label: 'From Account', value: pendingIntent.fromAccountLabel, monospace: true },
                { label: 'Merchant', value: pendingIntent.merchantName },
                {
                  label: 'Invoice Reference',
                  value: pendingIntent.payload.invoiceReference,
                  monospace: true,
                },
                {
                  label: 'Principal Amount',
                  value: `${formatUsdAmount(pendingIntent.payload.amount)} USD`,
                  monospace: true,
                },
                {
                  label: 'Merchant Fee',
                  value: `${formatUsdAmount(pendingIntent.feeAmount)} USD`,
                  monospace: true,
                },
                {
                  label: 'Total Debit',
                  value: `${formatUsdAmount(pendingIntent.totalAmount)} USD`,
                  monospace: true,
                  emphasize: true,
                },
              ]
            : []
        }
        confirmLabel="Confirm & Pay"
        loadingLabel="Settling payment"
        isPending={createPaymentMutation.isPending}
        onConfirm={() => {
          if (pendingIntent) {
            void executePayment(pendingIntent)
          }
        }}
        onCancel={() => setConfirmOpen(false)}
      />

      {/* Insufficient Funds Dialog */}
      <InsufficientFundsDialog
        open={insufficientFundsProblem !== null}
        problem={insufficientFundsProblem}
        actionLabel="Edit Payment Amount"
        onClose={() => setInsufficientFundsProblem(null)}
      />
    </div>
  )
}
