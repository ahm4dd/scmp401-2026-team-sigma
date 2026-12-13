import { zodResolver } from '@hookform/resolvers/zod'
import { staffKycReferenceRequestSchema } from '@workspace/contracts/auth'
import {
  AnimatedCollapse,
  Badge,
  Button,
  CheckIcon,
  CopyIcon,
  Input,
  Label,
  ShieldCheckIcon,
  SpotlightSurface,
} from '@workspace/ui'
import { useEffect, useRef, useState } from 'react'
import { useForm } from 'react-hook-form'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { StepUpMfaDialog } from '@/components/step-up-mfa-dialog.js'
import { useIssueStaffKycReferenceMutation } from '@/features/admin/hooks/use-admin-governance.js'
import { formatUtcTimestamp } from '@/features/admin/lib/admin-format.js'
import { asApiProblem } from '@/lib/api-client.js'
import { applyProblemFieldErrors } from '@/lib/apply-problem-field-errors.js'

import type { StepUpIntent } from '@/components/step-up-mfa-dialog.js'
import type { StaffKycReferenceResponse } from '@/features/admin/hooks/use-admin-governance.js'
import type { ApiProblem } from '@/lib/api-client.js'
import type { StaffKycReferenceRequest } from '@workspace/contracts/auth'

const KYC_REFERENCE_REASON_OPTIONS = [
  'KYC_REVERIFIED_IN_BRANCH',
  'KYC_REVERIFIED_VIDEO_DESK',
  'KYC_REVERIFIED_DOCUMENT_CHECK',
] as const

const SEEDED_USER_CHIPS = [
  {
    label: 'Alice Carter',
    userId: '11111111-1111-4111-8111-111111111111',
  },
  {
    label: 'Bob Mercer',
    userId: '22222222-2222-4222-8222-222222222222',
  },
] as const

const KYC_REF_FIELD_POINTERS: Readonly<Record<string, keyof StaffKycReferenceRequest>> = {
  '/userId': 'userId',
  '/reasonCode': 'reasonCode',
  '/complianceNote': 'complianceNote',
}

export interface StaffKycReferencePanelProps {
  readonly initialUserId?: string
}

/**
 * Staff/Auditor KYC MFA Recovery Reference issuance panel (`POST /api/v1/auth/recover/mfa/staff-reference`).
 * Authorized for `BANK_STAFF` and `ADMIN_AUDITOR` with mandatory `MFA_RECOVERY_REFERENCE` step-up MFA
 * (`SR-1.4`, `UC-08`, `ADR 0013` amendment `#125`, `IA §6 3a`).
 * The single-use `KYC-CLR-…` reference is held strictly in memory and dropped on clear/unmount.
 */
export function StaffKycReferencePanel({ initialUserId }: StaffKycReferencePanelProps) {
  const issueMutation = useIssueStaffKycReferenceMutation()
  const [stepUpIntent, setStepUpIntent] = useState<StepUpIntent | null>(null)
  const [pendingBody, setPendingBody] = useState<StaffKycReferenceRequest | null>(null)
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)
  const [issuedReference, setIssuedReference] = useState<StaffKycReferenceResponse | null>(null)
  const [copiedRef, setCopiedRef] = useState(false)
  const copyTimerRef = useRef<number | null>(null)

  const {
    register,
    handleSubmit,
    setValue,
    setError,
    formState: { errors },
  } = useForm<StaffKycReferenceRequest>({
    resolver: zodResolver(staffKycReferenceRequestSchema),
    defaultValues: {
      userId: initialUserId ?? '',
      reasonCode: 'KYC_REVERIFIED_IN_BRANCH',
      complianceNote: undefined,
    },
  })

  useEffect(() => {
    if (initialUserId) {
      setValue('userId', initialUserId, { shouldValidate: true })
    }
  }, [initialUserId, setValue])

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const handleContinueToStepUp = handleSubmit((values) => {
    setApiProblem(null)
    setIssuedReference(null)
    setCopiedRef(false)
    setPendingBody(values)
    setStepUpIntent({
      action: 'MFA_RECOVERY_REFERENCE',
      userId: values.userId,
      userLabel: values.userId,
      reasonCode: values.reasonCode,
    })
  })

  const handleStepUpVerified = async (proof: { readonly stepUpToken: string }) => {
    setStepUpIntent(null)
    if (!pendingBody) {
      return
    }

    try {
      const response = await issueMutation.mutateAsync({
        stepUpToken: proof.stepUpToken,
        body: pendingBody,
      })
      setIssuedReference(response)
      setPendingBody(null)
    } catch (error) {
      const problem = asApiProblem(error)
      setApiProblem(problem)
      applyProblemFieldErrors(problem, setError, KYC_REF_FIELD_POINTERS)
    }
  }

  const handleCopyReference = (reference: string) => {
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(reference).catch(() => {})
    }
    setCopiedRef(true)
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current)
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedRef(false)
      copyTimerRef.current = null
    }, 1500)
  }

  return (
    <>
      <SpotlightSurface
        as="section"
        aria-label="Issue staff KYC MFA recovery reference"
        className="flex flex-col gap-5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow"
      >
        <div role="status" aria-live="polite" className="sr-only">
          {copiedRef ? 'Copied one-time staff KYC MFA recovery reference.' : ''}
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-headline text-headline-md text-on-surface">
                Issue Staff KYC MFA Recovery Reference
              </h2>
              <Badge variant="accent" icon={<ShieldCheckIcon size={13} />}>
                Step-Up MFA Required · SR-1.4
              </Badge>
            </div>
            <p className="text-body-sm text-on-surface-muted">
              Generates a single-use 15-minute <code className="font-mono">KYC-CLR-…</code>{' '}
              reference for a customer who lost their authenticator device and backup codes.
              Authorized for <code className="font-mono">BANK_STAFF</code> and{' '}
              <code className="font-mono">ADMIN_AUDITOR</code> (ADR 0013; self-issuance prohibited).
            </p>
          </div>
        </div>

        <ProblemDetailsBanner problem={apiProblem} onDismiss={() => setApiProblem(null)} />

        <AnimatedCollapse open={issuedReference !== null}>
          {issuedReference ? (
            <div
              role="status"
              aria-live="polite"
              className="flex flex-col gap-3 rounded-md border border-success-border bg-success-bg px-4 py-3.5 text-success"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2.5">
                  <ShieldCheckIcon size={18} className="mt-0.5 shrink-0" />
                  <div className="flex min-w-0 flex-col gap-1">
                    <p className="font-label text-label-sm text-success">
                      One-time KYC MFA recovery reference issued (expires{' '}
                      {formatUtcTimestamp(issuedReference.expiresAt)})
                    </p>
                    <p className="break-all font-mono font-mono-tabular text-mono-md font-semibold text-success">
                      {issuedReference.staffVerificationReference}
                    </p>
                    <p className="text-body-sm text-success/90">
                      Hand this single-use code directly to the verified customer for{' '}
                      <code className="font-mono">/recover/mfa</code>. Never store, log, or cache
                      it.
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => handleCopyReference(issuedReference.staffVerificationReference)}
                  >
                    {copiedRef ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                    <span>{copiedRef ? 'Copied Reference' : 'Copy Reference'}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setIssuedReference(null)
                      setCopiedRef(false)
                    }}
                  >
                    Clear Reference
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </AnimatedCollapse>

        <form onSubmit={handleContinueToStepUp} className="grid grid-cols-12 gap-4" noValidate>
          <div className="col-span-12 flex flex-col gap-1.5 md:col-span-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="kyc-ref-user-id">Customer User UUID</Label>
              <div className="flex flex-wrap items-center gap-1.5">
                {SEEDED_USER_CHIPS.map((chip) => (
                  <button
                    key={chip.userId}
                    type="button"
                    onClick={() => setValue('userId', chip.userId, { shouldValidate: true })}
                    className="cursor-pointer rounded-full border border-outline bg-surface-recessed px-2.5 py-0.5 font-label text-label-sm text-on-surface-muted transition-colors hover:border-primary/40 hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
            <Input
              id="kyc-ref-user-id"
              type="text"
              placeholder="22222222-2222-4222-8222-222222222222"
              aria-invalid={Boolean(errors.userId)}
              aria-describedby={errors.userId ? 'kyc-ref-user-id-error' : undefined}
              className="font-mono font-mono-tabular text-mono-md"
              {...register('userId')}
            />
            {errors.userId ? (
              <p id="kyc-ref-user-id-error" role="alert" className="text-body-sm text-error">
                {errors.userId.message}
              </p>
            ) : null}
          </div>

          <div className="col-span-12 flex flex-col gap-1.5 md:col-span-6">
            <Label htmlFor="kyc-ref-reason-code">KYC Re-Verification Reason Code</Label>
            <select
              id="kyc-ref-reason-code"
              aria-invalid={Boolean(errors.reasonCode)}
              aria-describedby={errors.reasonCode ? 'kyc-ref-reason-code-error' : undefined}
              className="h-11 w-full rounded-md border border-input-border bg-surface-card px-3.5 font-mono font-mono-tabular text-mono-md text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
              {...register('reasonCode')}
            >
              {KYC_REFERENCE_REASON_OPTIONS.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
            {errors.reasonCode ? (
              <p id="kyc-ref-reason-code-error" role="alert" className="text-body-sm text-error">
                {errors.reasonCode.message}
              </p>
            ) : null}
          </div>

          <div className="col-span-12 flex flex-col gap-1.5">
            <Label htmlFor="kyc-ref-compliance-note">Identity Verification Note (optional)</Label>
            <Input
              id="kyc-ref-compliance-note"
              type="text"
              placeholder="Passport checked in branch desk #4."
              aria-invalid={Boolean(errors.complianceNote)}
              aria-describedby={errors.complianceNote ? 'kyc-ref-compliance-note-error' : undefined}
              {...register('complianceNote', {
                setValueAs: (value: unknown) => {
                  const trimmed = typeof value === 'string' ? value.trim() : ''
                  return trimmed.length > 0 ? trimmed : undefined
                },
              })}
            />
            {errors.complianceNote ? (
              <p
                id="kyc-ref-compliance-note-error"
                role="alert"
                className="text-body-sm text-error"
              >
                {errors.complianceNote.message}
              </p>
            ) : null}
          </div>

          <div className="col-span-12 flex justify-end">
            <Button
              type="submit"
              variant="primary"
              loading={issueMutation.isPending}
              loadingLabel="Issuing"
            >
              <ShieldCheckIcon size={16} />
              <span>Issue KYC Recovery Reference</span>
            </Button>
          </div>
        </form>
      </SpotlightSurface>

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
