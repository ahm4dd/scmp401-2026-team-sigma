import { zodResolver } from '@hookform/resolvers/zod'
import { unlockAccountRequestSchema } from '@workspace/contracts/auth'
import {
  AnimatedCollapse,
  Badge,
  Button,
  CheckCircleIcon,
  Input,
  Label,
  SpotlightSurface,
  UnlockIcon,
} from '@workspace/ui'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { StepUpMfaDialog } from '@/components/step-up-mfa-dialog.js'
import { useUnlockUserMutation } from '@/features/admin/hooks/use-admin-governance.js'
import { asApiProblem } from '@/lib/api-client.js'
import { applyProblemFieldErrors } from '@/lib/apply-problem-field-errors.js'

import type { StepUpIntent } from '@/components/step-up-mfa-dialog.js'
import type { UnlockAccountResponse } from '@/features/admin/hooks/use-admin-governance.js'
import type { ApiProblem } from '@/lib/api-client.js'
import type { UnlockAccountRequest } from '@workspace/contracts/auth'

const UNLOCK_REASON_OPTIONS = [
  'CUSTOMER_KYC_VERIFIED_UNLOCK',
  'LOCKOUT_FALSE_POSITIVE',
  'BRANCH_IDENTITY_CONFIRMED',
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

const UNLOCK_FIELD_POINTERS: Readonly<Record<string, keyof UnlockAccountRequest>> = {
  '/userId': 'userId',
  '/reasonCode': 'reasonCode',
  '/complianceNote': 'complianceNote',
}

export interface EarlyUnlockPanelProps {
  readonly initialUserId?: string
}

/**
 * Staff/Auditor early user lockout recovery panel (`POST /api/v1/auth/recover/unlock`).
 * Available to both `BANK_STAFF` and `ADMIN_AUDITOR` with mandatory `ACCOUNT_UNLOCK` step-up MFA
 * (`SR-1.5`, `UC-08`, `ADR 0013`).
 */
export function EarlyUnlockPanel({ initialUserId }: EarlyUnlockPanelProps) {
  const unlockMutation = useUnlockUserMutation()
  const [stepUpIntent, setStepUpIntent] = useState<StepUpIntent | null>(null)
  const [pendingBody, setPendingBody] = useState<UnlockAccountRequest | null>(null)
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)
  const [receipt, setReceipt] = useState<UnlockAccountResponse | null>(null)

  const {
    register,
    handleSubmit,
    setValue,
    setError,
    formState: { errors },
  } = useForm<UnlockAccountRequest>({
    resolver: zodResolver(unlockAccountRequestSchema),
    defaultValues: {
      userId: initialUserId ?? '',
      reasonCode: 'CUSTOMER_KYC_VERIFIED_UNLOCK',
      complianceNote: undefined,
    },
  })

  useEffect(() => {
    if (initialUserId) {
      setValue('userId', initialUserId, { shouldValidate: true })
    }
  }, [initialUserId, setValue])

  const handleContinueToStepUp = handleSubmit((values) => {
    setApiProblem(null)
    setReceipt(null)
    setPendingBody(values)
    setStepUpIntent({
      action: 'ACCOUNT_UNLOCK',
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
      const response = await unlockMutation.mutateAsync({
        stepUpToken: proof.stepUpToken,
        body: pendingBody,
      })
      setReceipt(response)
      setPendingBody(null)
    } catch (error) {
      const problem = asApiProblem(error)
      setApiProblem(problem)
      applyProblemFieldErrors(problem, setError, UNLOCK_FIELD_POINTERS)
    }
  }

  return (
    <>
      <SpotlightSurface
        as="section"
        aria-label="Early user lockout unlock"
        className="flex flex-col gap-5 rounded-lg border border-outline bg-surface-card p-6 whisper-shadow"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-headline text-headline-md text-on-surface">
                Early User Unlock (Lockout Recovery)
              </h2>
              <Badge variant="accent" icon={<UnlockIcon size={13} />}>
                Step-Up MFA Required · SR-1.5
              </Badge>
            </div>
            <p className="text-body-sm text-on-surface-muted">
              Clears a 15-minute <code className="font-mono">LOCKED</code> authentication status
              back to <code className="font-mono">ACTIVE</code> after staff KYC verification.
              Authorized for <code className="font-mono">BANK_STAFF</code> and{' '}
              <code className="font-mono">ADMIN_AUDITOR</code> (ADR 0013).
            </p>
          </div>
        </div>

        <ProblemDetailsBanner problem={apiProblem} onDismiss={() => setApiProblem(null)} />

        <AnimatedCollapse open={receipt !== null}>
          {receipt ? (
            <div
              role="status"
              aria-live="polite"
              className="flex items-start gap-2.5 rounded-md border border-success-border bg-success-bg px-4 py-3 text-success"
            >
              <CheckCircleIcon size={18} className="mt-0.5 shrink-0" />
              <div className="flex flex-col gap-0.5">
                <p className="font-label text-label-sm text-success">
                  User unlocked · Auth status restored to {receipt.authStatus}
                </p>
                <p className="font-mono font-mono-tabular text-mono-sm text-success/90">
                  User {receipt.userId} · Reason {receipt.reasonCode}
                </p>
              </div>
            </div>
          ) : null}
        </AnimatedCollapse>

        <form onSubmit={handleContinueToStepUp} className="grid grid-cols-12 gap-4" noValidate>
          <div className="col-span-12 flex flex-col gap-1.5 md:col-span-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="unlock-user-id">Target User UUID</Label>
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
              id="unlock-user-id"
              type="text"
              placeholder="22222222-2222-4222-8222-222222222222"
              aria-invalid={Boolean(errors.userId)}
              aria-describedby={errors.userId ? 'unlock-user-id-error' : undefined}
              className="font-mono font-mono-tabular text-mono-md"
              {...register('userId')}
            />
            {errors.userId ? (
              <p id="unlock-user-id-error" role="alert" className="text-body-sm text-error">
                {errors.userId.message}
              </p>
            ) : null}
          </div>

          <div className="col-span-12 flex flex-col gap-1.5 md:col-span-6">
            <Label htmlFor="unlock-reason-code">Unlock Reason Code</Label>
            <select
              id="unlock-reason-code"
              aria-invalid={Boolean(errors.reasonCode)}
              aria-describedby={errors.reasonCode ? 'unlock-reason-code-error' : undefined}
              className="h-11 w-full rounded-md border border-input-border bg-surface-card px-3.5 font-mono font-mono-tabular text-mono-md text-on-surface focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
              {...register('reasonCode')}
            >
              {UNLOCK_REASON_OPTIONS.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
            {errors.reasonCode ? (
              <p id="unlock-reason-code-error" role="alert" className="text-body-sm text-error">
                {errors.reasonCode.message}
              </p>
            ) : null}
          </div>

          <div className="col-span-12 flex flex-col gap-1.5">
            <Label htmlFor="unlock-compliance-note">Compliance Verification Note (optional)</Label>
            <Input
              id="unlock-compliance-note"
              type="text"
              placeholder="Verified government ID via video desk ticket #8841."
              aria-invalid={Boolean(errors.complianceNote)}
              aria-describedby={errors.complianceNote ? 'unlock-compliance-note-error' : undefined}
              {...register('complianceNote', {
                setValueAs: (value: unknown) => {
                  const trimmed = typeof value === 'string' ? value.trim() : ''
                  return trimmed.length > 0 ? trimmed : undefined
                },
              })}
            />
            {errors.complianceNote ? (
              <p id="unlock-compliance-note-error" role="alert" className="text-body-sm text-error">
                {errors.complianceNote.message}
              </p>
            ) : null}
          </div>

          <div className="col-span-12 flex justify-end">
            <Button
              type="submit"
              variant="primary"
              loading={unlockMutation.isPending}
              loadingLabel="Unlocking"
            >
              <UnlockIcon size={16} />
              <span>Authorize Early Unlock</span>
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
