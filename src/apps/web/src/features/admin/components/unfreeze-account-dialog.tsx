import { zodResolver } from '@hookform/resolvers/zod'
import { unfreezeAccountRequestSchema } from '@workspace/contracts/admin'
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
  Input,
  Label,
  RefreshIcon,
} from '@workspace/ui'
import { useState } from 'react'
import { useForm } from 'react-hook-form'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { useUnfreezeAccountMutation } from '@/features/admin/hooks/use-admin-governance.js'
import { asApiProblem } from '@/lib/api-client.js'
import { applyProblemFieldErrors } from '@/lib/apply-problem-field-errors.js'

import type {
  AccountResponse,
  AccountTransitionResult,
} from '@/features/admin/hooks/use-admin-governance.js'
import type { ApiProblem } from '@/lib/api-client.js'
import type { UnfreezeAccountRequest } from '@workspace/contracts/admin'

const UNFREEZE_REASON_OPTIONS = [
  'COMPLIANCE_CLEARED',
  'FRAUD_FALSE_POSITIVE',
  'KYC_REVERIFIED_UNFREEZE',
] as const

const UNFREEZE_FIELD_POINTERS: Readonly<Record<string, keyof UnfreezeAccountRequest>> = {
  '/reasonCode': 'reasonCode',
  '/complianceReference': 'complianceReference',
  '/approverNote': 'approverNote',
}

export interface UnfreezeAccountDialogProps {
  readonly open: boolean
  readonly account: AccountResponse | null
  readonly etag: string
  readonly isReloading: boolean
  readonly onReloadAccount: () => Promise<void>
  readonly onClose: () => void
  readonly onSuccess: (result: AccountTransitionResult) => void
}

interface UnfreezeAccountFormContentProps {
  readonly account: AccountResponse
  readonly etag: string
  readonly isPending: boolean
  readonly isReloading: boolean
  readonly apiProblem: ApiProblem | null
  readonly onClearProblem: () => void
  readonly onReloadEtag: () => Promise<void>
  readonly onSubmitUnfreeze: (values: UnfreezeAccountRequest) => Promise<void>
  readonly onClose: () => void
}

function UnfreezeAccountFormContent({
  account,
  etag,
  isPending,
  isReloading,
  apiProblem,
  onClearProblem,
  onReloadEtag,
  onSubmitUnfreeze,
  onClose,
}: UnfreezeAccountFormContentProps) {
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors },
  } = useForm<UnfreezeAccountRequest>({
    resolver: zodResolver(unfreezeAccountRequestSchema),
    defaultValues: {
      reasonCode: 'COMPLIANCE_CLEARED',
      complianceReference: '',
      approverNote: undefined,
    },
  })

  const [appliedErrorId, setAppliedErrorId] = useState<string | null>(null)
  if (apiProblem && apiProblem.requestId !== appliedErrorId) {
    setAppliedErrorId(apiProblem.requestId)
    applyProblemFieldErrors(apiProblem, setError, UNFREEZE_FIELD_POINTERS)
  }

  const isPreconditionError =
    apiProblem !== null &&
    (apiProblem.status === 412 ||
      apiProblem.status === 428 ||
      apiProblem.errorCode === 'ERR_PRECONDITION_FAILED' ||
      apiProblem.errorCode === 'ERR_PRECONDITION_REQUIRED')

  return (
    <>
      <header className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle className="font-headline text-headline-md text-on-surface">
              Unfreeze account {account.accountNumber}
            </DialogTitle>
            <span className="rounded-sm border border-outline bg-surface-recessed px-2 py-0.5 font-mono font-mono-tabular text-mono-sm text-on-surface-muted">
              If-Match: {etag}
            </span>
          </div>
          <DialogDescription>
            Restores account status to ACTIVE with documented compliance clearance and dual-logged
            audit record (BANK_STAFF only, SR-1.5 / ADR 0013). Per ADR 0015, owner sign-in is
            restored only when no other owned accounts remain FROZEN.
          </DialogDescription>
        </div>
        <button
          type="button"
          disabled={isPending}
          onClick={onClose}
          aria-label="Close unfreeze dialog"
          className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
        >
          <CloseIcon size={18} />
        </button>
      </header>

      {/* Inline 412 / 428 Precondition Recovery Banner */}
      <AnimatedCollapse open={isPreconditionError}>
        {isPreconditionError && apiProblem ? (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-md border border-error-border bg-error-bg p-3.5 text-error"
          >
            <div className="flex min-w-0 items-start gap-2.5">
              <AlertCircleIcon size={18} className="mt-0.5 shrink-0" />
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-body-sm font-medium text-error">
                  Account version changed or precondition missing — reload to get the latest ETag
                  before retrying.
                </span>
                <span className="font-mono font-mono-tabular text-mono-sm text-error/85">
                  {apiProblem.status} {apiProblem.errorCode} · {apiProblem.requestId}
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
                void onReloadEtag()
              }}
              className="shrink-0 border-error-border text-error hover:bg-error hover:text-on-primary"
            >
              <RefreshIcon size={14} />
              <span>Reload ETag</span>
            </Button>
          </div>
        ) : null}
      </AnimatedCollapse>

      {isPreconditionError ? null : (
        <ProblemDetailsBanner problem={apiProblem} onDismiss={onClearProblem} />
      )}

      <form
        onSubmit={handleSubmit((values) => {
          void onSubmitUnfreeze(values)
        })}
        className="flex flex-col gap-4"
        noValidate
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="unfreeze-reason-code">Clearance Reason Code</Label>
          <select
            id="unfreeze-reason-code"
            aria-invalid={Boolean(errors.reasonCode)}
            aria-describedby={errors.reasonCode ? 'unfreeze-reason-code-error' : undefined}
            className="h-11 w-full rounded-md border border-input-border bg-surface-card px-3.5 font-mono font-mono-tabular text-mono-md text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
            {...register('reasonCode')}
          >
            {UNFREEZE_REASON_OPTIONS.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
          {errors.reasonCode ? (
            <p id="unfreeze-reason-code-error" role="alert" className="text-body-sm text-error">
              {errors.reasonCode.message}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="unfreeze-compliance-ref">Compliance Clearance Reference</Label>
          <Input
            id="unfreeze-compliance-ref"
            type="text"
            placeholder="e.g. COMP-2026-99142"
            aria-invalid={Boolean(errors.complianceReference)}
            aria-describedby={
              errors.complianceReference ? 'unfreeze-compliance-ref-error' : undefined
            }
            className="font-mono font-mono-tabular text-mono-md"
            {...register('complianceReference')}
          />
          {errors.complianceReference ? (
            <p id="unfreeze-compliance-ref-error" role="alert" className="text-body-sm text-error">
              {errors.complianceReference.message}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="unfreeze-approver-note">Dual-Approval Note (optional)</Label>
          <textarea
            id="unfreeze-approver-note"
            rows={3}
            placeholder="Secondary reviewer confirmed customer identity and cleared fraud hold..."
            aria-invalid={Boolean(errors.approverNote)}
            aria-describedby={errors.approverNote ? 'unfreeze-approver-note-error' : undefined}
            className="w-full rounded-md border border-input-border bg-surface-card px-3.5 py-2.5 text-body-md text-on-surface placeholder:text-on-surface-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
            {...register('approverNote', {
              setValueAs: (value: unknown) => {
                const trimmed = typeof value === 'string' ? value.trim() : ''
                return trimmed.length > 0 ? trimmed : undefined
              },
            })}
          />
          {errors.approverNote ? (
            <p id="unfreeze-approver-note-error" role="alert" className="text-body-sm text-error">
              {errors.approverNote.message}
            </p>
          ) : null}
        </div>

        <footer className="flex items-center justify-end gap-3 border-t border-outline pt-3">
          <Button type="button" variant="ghost" disabled={isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={isPending} loadingLabel="Unfreezing">
            Confirm Unfreeze
          </Button>
        </footer>
      </form>
    </>
  )
}

/**
 * `BANK_STAFF`-only account unfreeze dialog (`SR-1.5`, `SR-4.4`, `ADR 0013`, `ADR 0015`).
 * Sends strong `If-Match` + `complianceReference` + `reasonCode` with NO `X-Step-Up-Token`.
 */
export function UnfreezeAccountDialog({
  open,
  account,
  etag,
  isReloading,
  onReloadAccount,
  onClose,
  onSuccess,
}: UnfreezeAccountDialogProps) {
  const unfreezeMutation = useUnfreezeAccountMutation()
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)

  const handleClose = () => {
    if (unfreezeMutation.isPending) {
      return
    }
    setApiProblem(null)
    onClose()
  }

  const handleSubmitUnfreeze = async (values: UnfreezeAccountRequest) => {
    if (!account) {
      return
    }
    setApiProblem(null)
    try {
      const result = await unfreezeMutation.mutateAsync({
        accountId: account.accountId,
        etag,
        body: values,
      })
      onSuccess(result)
      onClose()
    } catch (error) {
      setApiProblem(asApiProblem(error))
    }
  }

  const handleReloadEtag = async () => {
    try {
      await onReloadAccount()
      setApiProblem(null)
    } catch (error) {
      setApiProblem(asApiProblem(error))
    }
  }

  return (
    <DialogRoot
      open={open && account !== null}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleClose()
        }
      }}
    >
      <DialogPortal>
        <DialogBackdrop />
        <DialogPopup className="gap-5">
          {open && account ? (
            <UnfreezeAccountFormContent
              key={account.accountId}
              account={account}
              etag={etag}
              isPending={unfreezeMutation.isPending}
              isReloading={isReloading}
              apiProblem={apiProblem}
              onClearProblem={() => setApiProblem(null)}
              onReloadEtag={handleReloadEtag}
              onSubmitUnfreeze={handleSubmitUnfreeze}
              onClose={handleClose}
            />
          ) : null}
        </DialogPopup>
      </DialogPortal>
    </DialogRoot>
  )
}
