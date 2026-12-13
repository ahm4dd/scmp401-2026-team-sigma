import { zodResolver } from '@hookform/resolvers/zod'
import { freezeAccountRequestSchema } from '@workspace/contracts/admin'
import {
  AlertCircleIcon,
  AnimatedCollapse,
  Button,
  CloseIcon,
  DialogBackdrop,
  DialogDescription,
  DialogPopup,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  Label,
  RefreshIcon,
} from '@workspace/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { StepUpMfaDialog } from '@/components/step-up-mfa-dialog.js'
import { useFreezeAccountMutation } from '@/features/admin/hooks/use-admin-governance.js'
import { asApiProblem } from '@/lib/api-client.js'
import { applyProblemFieldErrors } from '@/lib/apply-problem-field-errors.js'

import type { StepUpIntent } from '@/components/step-up-mfa-dialog.js'
import type {
  AccountResponse,
  AccountTransitionResult,
} from '@/features/admin/hooks/use-admin-governance.js'
import type { ApiProblem } from '@/lib/api-client.js'
import type { FreezeAccountRequest } from '@workspace/contracts/admin'

const FREEZE_REASON_OPTIONS = [
  'FRAUD_SUSPECTED',
  'AML_COMPLIANCE_HOLD',
  'HIGH_RISK_VELOCITY',
  'CUSTOMER_REQUEST',
] as const

const FREEZE_FIELD_POINTERS: Readonly<Record<string, keyof FreezeAccountRequest>> = {
  '/reasonCode': 'reasonCode',
  '/notes': 'notes',
}

export interface FreezeAccountDialogProps {
  readonly open: boolean
  readonly account: AccountResponse | null
  readonly etag: string
  readonly isReloading: boolean
  readonly onReloadAccount: () => Promise<void>
  readonly onClose: () => void
  readonly onSuccess: (result: AccountTransitionResult) => void
}

interface FreezeAccountSessionProps {
  readonly account: AccountResponse
  readonly etag: string
  readonly isReloading: boolean
  readonly onReloadAccount: () => Promise<void>
  readonly onClose: () => void
  readonly onSuccess: (result: AccountTransitionResult) => void
}

function FreezeAccountSession({
  account,
  etag,
  isReloading,
  onReloadAccount,
  onClose,
  onSuccess,
}: FreezeAccountSessionProps) {
  const freezeMutation = useFreezeAccountMutation()
  const [stepUpIntent, setStepUpIntent] = useState<StepUpIntent | null>(null)
  const [pendingBody, setPendingBody] = useState<FreezeAccountRequest | null>(null)
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<FreezeAccountRequest>({
    resolver: zodResolver(freezeAccountRequestSchema),
    defaultValues: {
      reasonCode: 'FRAUD_SUSPECTED',
      notes: undefined,
    },
  })

  const handleContinueToStepUp = handleSubmit((values) => {
    setApiProblem(null)
    setPendingBody(values)
    setStepUpIntent({
      action: 'ACCOUNT_FREEZE',
      accountId: account.accountId,
      accountLabel: `${account.accountNumber} · ${account.accountId}`,
      reasonCode: values.reasonCode,
    })
  })

  const handleStepUpVerified = async (proof: { readonly stepUpToken: string }) => {
    setStepUpIntent(null)
    if (!pendingBody) {
      return
    }

    try {
      const result = await freezeMutation.mutateAsync({
        accountId: account.accountId,
        etag,
        stepUpToken: proof.stepUpToken,
        body: pendingBody,
      })
      setPendingBody(null)
      onSuccess(result)
      onClose()
    } catch (error) {
      const problem = asApiProblem(error)
      setApiProblem(problem)
      applyProblemFieldErrors(problem, setError, FREEZE_FIELD_POINTERS)
    }
  }

  const handleReloadEtag = async () => {
    await onReloadAccount()
    setApiProblem(null)
  }

  const isPreconditionFailed =
    apiProblem !== null &&
    (apiProblem.status === 412 || apiProblem.errorCode === 'ERR_PRECONDITION_FAILED')

  return (
    <>
      <DialogRoot
        open={stepUpIntent === null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !freezeMutation.isPending) {
            onClose()
          }
        }}
      >
        <DialogPortal>
          <DialogBackdrop />
          <DialogPopup className="gap-5">
            <header className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle className="font-headline text-headline-md text-on-surface">
                    Freeze account {account.accountNumber}
                  </DialogTitle>
                  <span className="rounded-sm border border-outline bg-surface-recessed px-2 py-0.5 font-mono font-mono-tabular text-mono-sm text-on-surface-muted">
                    If-Match: {etag}
                  </span>
                </div>
                <DialogDescription>
                  Immediately halts ledger mutations, revokes all active owner sessions, and records
                  a tamper-evident audit event (SR-4.4, ADR 0013).
                </DialogDescription>
              </div>
              <button
                type="button"
                disabled={freezeMutation.isPending}
                onClick={onClose}
                aria-label="Close freeze dialog"
                className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
              >
                <CloseIcon size={18} />
              </button>
            </header>

            {/* Inline 412 ERR_PRECONDITION_FAILED Recovery Banner */}
            <AnimatedCollapse open={isPreconditionFailed}>
              {isPreconditionFailed && apiProblem ? (
                <div
                  role="alert"
                  className="flex items-start justify-between gap-3 rounded-md border border-error-border bg-error-bg p-3.5 text-error"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    <AlertCircleIcon size={18} className="mt-0.5 shrink-0" />
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="text-body-sm font-medium text-error">
                        Account version changed by another operator — reload to get the latest ETag
                        before retrying.
                      </span>
                      <span className="font-mono font-mono-tabular text-mono-sm text-error/85">
                        412 {apiProblem.errorCode} · {apiProblem.requestId}
                      </span>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={isReloading}
                    loadingLabel="Reloading"
                    onClick={() => {
                      void handleReloadEtag()
                    }}
                    className="shrink-0 border-error-border text-error hover:bg-error hover:text-on-primary"
                  >
                    <RefreshIcon size={14} />
                    <span>Reload ETag</span>
                  </Button>
                </div>
              ) : null}
            </AnimatedCollapse>

            {isPreconditionFailed ? null : (
              <ProblemDetailsBanner problem={apiProblem} onDismiss={() => setApiProblem(null)} />
            )}

            <form onSubmit={handleContinueToStepUp} className="flex flex-col gap-4" noValidate>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="freeze-reason-code">Reason Code</Label>
                <select
                  id="freeze-reason-code"
                  aria-invalid={Boolean(errors.reasonCode)}
                  aria-describedby={errors.reasonCode ? 'freeze-reason-code-error' : undefined}
                  className="h-11 w-full rounded-md border border-input-border bg-surface-card px-3.5 font-mono font-mono-tabular text-mono-md text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
                  {...register('reasonCode')}
                >
                  {FREEZE_REASON_OPTIONS.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
                {errors.reasonCode ? (
                  <p id="freeze-reason-code-error" role="alert" className="text-body-sm text-error">
                    {errors.reasonCode.message}
                  </p>
                ) : null}
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="freeze-notes">Investigation Notes (optional)</Label>
                <textarea
                  id="freeze-notes"
                  rows={3}
                  placeholder="Document fraud alert ID, velocity trigger, or compliance case..."
                  aria-invalid={Boolean(errors.notes)}
                  aria-describedby={errors.notes ? 'freeze-notes-error' : undefined}
                  className="w-full rounded-md border border-input-border bg-surface-card px-3.5 py-2.5 text-body-md text-on-surface placeholder:text-on-surface-muted/70 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
                  {...register('notes', {
                    setValueAs: (value: unknown) => {
                      const trimmed = typeof value === 'string' ? value.trim() : ''
                      return trimmed.length > 0 ? trimmed : undefined
                    },
                  })}
                />
                {errors.notes ? (
                  <p id="freeze-notes-error" role="alert" className="text-body-sm text-error">
                    {errors.notes.message}
                  </p>
                ) : null}
              </div>

              <footer className="flex items-center justify-end gap-3 border-t border-outline pt-3">
                <Button
                  type="button"
                  variant="ghost"
                  disabled={freezeMutation.isPending}
                  onClick={onClose}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="danger"
                  loading={freezeMutation.isPending}
                  loadingLabel="Freezing"
                >
                  Continue to Step-Up MFA
                </Button>
              </footer>
            </form>
          </DialogPopup>
        </DialogPortal>
      </DialogRoot>

      <StepUpMfaDialog
        open={stepUpIntent !== null}
        intent={stepUpIntent}
        onClose={() => setStepUpIntent(null)}
        onVerified={(proof) => {
          void handleStepUpVerified(proof)
        }}
      />
    </>
  )
}

export function FreezeAccountDialog({
  open,
  account,
  etag,
  isReloading,
  onReloadAccount,
  onClose,
  onSuccess,
}: FreezeAccountDialogProps) {
  if (!open || !account) {
    return null
  }

  return (
    <FreezeAccountSession
      key={account.accountId}
      account={account}
      etag={etag}
      isReloading={isReloading}
      onReloadAccount={onReloadAccount}
      onClose={onClose}
      onSuccess={onSuccess}
    />
  )
}
