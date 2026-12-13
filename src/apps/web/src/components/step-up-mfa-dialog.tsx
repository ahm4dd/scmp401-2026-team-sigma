import { useMutation } from '@tanstack/react-query'
import { stepUpMfaRequestSchema, totpCodeSchema } from '@workspace/contracts/auth'
import {
  Button,
  CloseIcon,
  DialogBackdrop,
  DialogDescription,
  DialogPopup,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  Label,
  OtpInputGrid,
} from '@workspace/ui'
import { useEffect, useState } from 'react'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { apiClient, asApiProblem, readCsrfToken, toApiProblem } from '@/lib/api-client.js'
import { formatUsdAmount } from '@/lib/format-money.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type { components } from '@workspace/api-types'
import type { StepUpMfaRequest } from '@workspace/contracts/auth'
import type { FormEvent } from 'react'

type StepUpMfaResponse = components['schemas']['StepUpMfaResponse']

export type StepUpIntent =
  | {
      readonly action: 'TRANSFER'
      readonly fromAccountId: string
      readonly fromAccountLabel: string
      readonly toAccountId?: string
      readonly toAccountNumber?: string
      readonly destinationLabel: string
      readonly amount: string
    }
  | {
      readonly action: 'ACCOUNT_FREEZE'
      readonly accountId: string
      readonly accountLabel: string
      readonly reasonCode: string
    }
  | {
      readonly action: 'ACCOUNT_UNLOCK'
      readonly userId: string
      readonly userLabel: string
      readonly reasonCode: string
    }
  | {
      readonly action: 'MFA_RECOVERY_REFERENCE'
      readonly userId: string
      readonly userLabel: string
      readonly reasonCode: string
    }

export interface StepUpMfaDialogProps {
  readonly open: boolean
  readonly intent: StepUpIntent | null
  readonly onClose: () => void
  readonly onVerified: (proof: { readonly stepUpToken: string; readonly expiresAt: string }) => void
}

const STEP_UP_WINDOW_SECONDS = 5 * 60

function formatTimer(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds)
  const mins = String(Math.floor(clamped / 60)).padStart(2, '0')
  const secs = String(clamped % 60).padStart(2, '0')
  return `${mins}:${secs}`
}

function buildStepUpPayload(intent: StepUpIntent, totpCode: string): StepUpMfaRequest {
  switch (intent.action) {
    case 'TRANSFER': {
      return intent.toAccountNumber
        ? {
            action: 'TRANSFER',
            totpCode,
            fromAccountId: intent.fromAccountId,
            toAccountNumber: intent.toAccountNumber,
            amount: intent.amount,
          }
        : {
            action: 'TRANSFER',
            totpCode,
            fromAccountId: intent.fromAccountId,
            toAccountId: intent.toAccountId,
            amount: intent.amount,
          }
    }
    case 'ACCOUNT_FREEZE': {
      return {
        action: 'ACCOUNT_FREEZE',
        totpCode,
        accountId: intent.accountId,
        reasonCode: intent.reasonCode,
      }
    }
    case 'ACCOUNT_UNLOCK': {
      return {
        action: 'ACCOUNT_UNLOCK',
        totpCode,
        userId: intent.userId,
        reasonCode: intent.reasonCode,
      }
    }
    case 'MFA_RECOVERY_REFERENCE': {
      return {
        action: 'MFA_RECOVERY_REFERENCE',
        totpCode,
        userId: intent.userId,
        reasonCode: intent.reasonCode,
      }
    }
  }
}

function StepUpMfaContent({
  intent,
  isPending,
  onSubmitPayload,
  onClose,
}: {
  readonly intent: StepUpIntent
  readonly isPending: boolean
  readonly onSubmitPayload: (payload: StepUpMfaRequest) => Promise<void>
  readonly onClose: () => void
}) {
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', ''])
  const [secondsLeft, setSecondsLeft] = useState(STEP_UP_WINDOW_SECONDS)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)
  const [retrySecondsLeft, setRetrySecondsLeft] = useState(0)
  const [isAccountLocked, setIsAccountLocked] = useState(false)
  const [shakeTrigger, setShakeTrigger] = useState(0)

  useEffect(() => {
    const deadlineMs = Date.now() + STEP_UP_WINDOW_SECONDS * 1000
    const intervalId = window.setInterval(() => {
      const next = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000))
      setSecondsLeft(next)
      if (next === 0) {
        window.clearInterval(intervalId)
      }
    }, 1000)
    return () => {
      window.clearInterval(intervalId)
    }
  }, [])

  const isSubmitBlocked = secondsLeft === 0 || isAccountLocked || retrySecondsLeft > 0

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()

    if (isSubmitBlocked) {
      return
    }

    setValidationError(null)
    setApiProblem(null)

    const totpCode = digits.join('')
    const codeCheck = totpCodeSchema.safeParse(totpCode)
    if (!codeCheck.success) {
      setValidationError('Enter all 6 digits from your authenticator app to authorize.')
      setShakeTrigger((count) => count + 1)
      return
    }

    const payload = buildStepUpPayload(intent, totpCode)
    const payloadCheck = stepUpMfaRequestSchema.safeParse(payload)
    if (!payloadCheck.success) {
      setValidationError(
        payloadCheck.error.issues[0]?.message ?? 'Bound step-up payload is invalid.',
      )
      setShakeTrigger((count) => count + 1)
      return
    }

    try {
      await onSubmitPayload(payloadCheck.data)
    } catch (error) {
      const problem = asApiProblem(error)
      setApiProblem(problem)
      if (problem.status === 423) {
        setIsAccountLocked(true)
      }
      setShakeTrigger((count) => count + 1)
    }
  }

  const dialogHeading =
    intent.action === 'TRANSFER'
      ? `Confirm ${formatUsdAmount(intent.amount)} transfer`
      : intent.action === 'ACCOUNT_FREEZE'
        ? 'Authorize account freeze'
        : intent.action === 'ACCOUNT_UNLOCK'
          ? 'Authorize user unlock'
          : 'Authorize KYC recovery reference'

  const dialogDescription =
    intent.action === 'TRANSFER'
      ? 'Enter your 6-digit authenticator code to authorize this high-value transfer.'
      : 'Enter your 6-digit authenticator code to issue a single-use step-up proof.'

  const canDismissBanner = apiProblem !== null && apiProblem.status !== 423

  return (
    <>
      <header className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <DialogTitle className="font-headline text-headline-lg text-on-surface tabular-nums">
            {dialogHeading}
          </DialogTitle>
          <DialogDescription>{dialogDescription}</DialogDescription>
        </div>
        <button
          type="button"
          disabled={isPending}
          onClick={onClose}
          aria-label="Close dialog"
          className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
        >
          <CloseIcon size={18} />
        </button>
      </header>

      {/* Recessed Warm Oat Bound-Payload Summary Block */}
      <div className="flex flex-col gap-2 rounded-md border border-outline bg-surface-recessed p-4">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-mono font-mono-tabular text-mono-md text-on-surface">
            {intent.action === 'TRANSFER'
              ? `${intent.fromAccountLabel} → ${intent.destinationLabel}`
              : intent.action === 'ACCOUNT_FREEZE'
                ? intent.accountLabel
                : intent.userLabel}
          </span>
          <span className="shrink-0 font-mono font-mono-tabular text-mono-sm text-on-surface-muted">
            Expires in{' '}
            <span className="font-medium text-on-surface">{formatTimer(secondsLeft)}</span>
          </span>
        </div>
        <div className="flex items-center justify-between border-t border-outline pt-1.5">
          <span className="text-body-sm text-on-surface-muted">
            {intent.action === 'TRANSFER' ? 'Bound payload amount' : 'Bound reason code'}
          </span>
          <span className="font-mono font-mono-tabular text-mono-md font-semibold text-on-surface">
            {intent.action === 'TRANSFER'
              ? `${formatUsdAmount(intent.amount)} USD`
              : intent.reasonCode}
          </span>
        </div>
      </div>

      <ProblemDetailsBanner
        problem={apiProblem}
        onDismiss={canDismissBanner ? () => setApiProblem(null) : undefined}
        onRetryCountdownChange={setRetrySecondsLeft}
      />

      <form onSubmit={handleSubmit} className="flex flex-col gap-5" noValidate>
        <div className="flex flex-col gap-2">
          <Label htmlFor="stepup-otp-1">6-digit authenticator code</Label>
          <OtpInputGrid
            digits={digits}
            onChange={(nextDigits) => {
              setDigits(nextDigits)
              if (validationError && nextDigits.join('').length === 6) {
                setValidationError(null)
              }
              if (
                apiProblem &&
                apiProblem.status !== 423 &&
                apiProblem.status !== 429 &&
                nextDigits.join('').length === 6
              ) {
                setApiProblem(null)
              }
            }}
            idPrefix="stepup-otp"
            ariaInvalid={Boolean(validationError)}
            ariaDescribedBy={validationError ? 'stepup-otp-error' : undefined}
            shakeTrigger={shakeTrigger}
            disabled={isPending || isAccountLocked}
          />
          {validationError ? (
            <p id="stepup-otp-error" role="alert" className="text-body-sm text-error">
              {validationError}
            </p>
          ) : null}
        </div>

        <footer className="flex items-center justify-end gap-3 border-t border-outline pt-3">
          <Button type="button" variant="ghost" disabled={isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={isPending}
            loadingLabel="Verifying"
            disabled={isSubmitBlocked}
          >
            {intent.action === 'TRANSFER' ? 'Confirm & Send' : 'Authorize'}
          </Button>
        </footer>
      </form>
    </>
  )
}

/**
 * Accessible Step-Up MFA verification modal built on `@base-ui/react` `Dialog` and `OtpInputGrid`.
 * Supports high-value transfers (`> $2,500.00`, SR-3.4) and administrative governance actions
 * (`ACCOUNT_FREEZE`, `ACCOUNT_UNLOCK`, `MFA_RECOVERY_REFERENCE`, ADR 0013).
 * Step-up proofs are returned strictly in memory and never persisted to browser storage.
 */
export function StepUpMfaDialog({ open, intent, onClose, onVerified }: StepUpMfaDialogProps) {
  const stepUpMutation = useMutation<StepUpMfaResponse, ApiProblem, StepUpMfaRequest>({
    mutationFn: async (body) => {
      const { data, error, response } = await apiClient.POST('/api/v1/auth/mfa/step-up', {
        params: {
          header: {
            'X-CSRF-Token': readCsrfToken() ?? '',
          },
        },
        body,
      })
      if (error || !data) {
        throw toApiProblem(error, response)
      }
      return data
    },
  })

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !stepUpMutation.isPending) {
      onClose()
    }
  }

  const handleSubmitPayload = async (payload: StepUpMfaRequest) => {
    const result = await stepUpMutation.mutateAsync(payload)
    onVerified({
      stepUpToken: result.stepUpToken,
      expiresAt: result.expiresAt,
    })
  }

  return (
    <DialogRoot open={open && intent !== null} onOpenChange={handleOpenChange}>
      <DialogPortal>
        <DialogBackdrop />
        <DialogPopup className="gap-5">
          {open && intent ? (
            <StepUpMfaContent
              key={JSON.stringify(intent)}
              intent={intent}
              isPending={stepUpMutation.isPending}
              onSubmitPayload={handleSubmitPayload}
              onClose={onClose}
            />
          ) : null}
        </DialogPopup>
      </DialogPortal>
    </DialogRoot>
  )
}
