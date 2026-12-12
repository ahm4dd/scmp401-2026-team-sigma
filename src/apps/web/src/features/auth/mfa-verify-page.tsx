import { zodResolver } from '@hookform/resolvers/zod'
import { verifyMfaRequestSchema } from '@workspace/contracts/auth'
import { AlertBanner, Badge, Button, Label, OtpInputGrid, SigmaLogo } from '@workspace/ui'
import { useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useLocation, useNavigate } from 'react-router'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { APP_PATHS } from '@/config/app-paths.js'
import { getDefaultHomePathForRole } from '@/hooks/use-auth-session.js'

import { AuthShell } from './auth-shell.js'
import { useVerifyMfaMutation } from './hooks/use-auth-mutations.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type { VerifyMfaRequest } from '@workspace/contracts/auth'

interface MfaVerifyLocationState {
  readonly challengeToken: string
  readonly challengeExpiresAt: string
  readonly emailHint?: string
}

function parseLocationState(state: unknown): MfaVerifyLocationState | null {
  if (typeof state !== 'object' || state === null) {
    return null
  }
  const candidate = state as Record<string, unknown>
  if (
    typeof candidate.challengeToken !== 'string' ||
    candidate.challengeToken.length === 0 ||
    typeof candidate.challengeExpiresAt !== 'string' ||
    candidate.challengeExpiresAt.length === 0
  ) {
    return null
  }
  return {
    challengeToken: candidate.challengeToken,
    challengeExpiresAt: candidate.challengeExpiresAt,
    emailHint: typeof candidate.emailHint === 'string' ? candidate.emailHint : undefined,
  }
}

function computeSecondsRemaining(expiresAtIso: string): number {
  const expiresMs = Date.parse(expiresAtIso)
  if (Number.isNaN(expiresMs)) {
    return 0
  }
  return Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000))
}

function formatTimer(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds)
  const mins = String(Math.floor(clamped / 60)).padStart(2, '0')
  const secs = String(clamped % 60).padStart(2, '0')
  return `${mins}:${secs}`
}

export function MfaVerifyPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const verifyMfaMutation = useVerifyMfaMutation()

  const challengeState = parseLocationState(location.state)

  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', ''])
  const [shakeTrigger, setShakeTrigger] = useState(0)
  const [apiProblem, setApiProblem] = useState<ApiProblem | null>(null)
  const [secondsLeft, setSecondsLeft] = useState(() =>
    challengeState ? computeSecondsRemaining(challengeState.challengeExpiresAt) : 0,
  )

  const {
    handleSubmit,
    setValue,
    formState: { errors },
  } = useForm<VerifyMfaRequest>({
    resolver: zodResolver(verifyMfaRequestSchema),
    defaultValues: {
      challengeToken: challengeState?.challengeToken ?? '',
      totpCode: '',
    },
  })

  useEffect(() => {
    if (!challengeState) {
      return
    }
    const expiresAt = challengeState.challengeExpiresAt
    const intervalId = window.setInterval(() => {
      setSecondsLeft(computeSecondsRemaining(expiresAt))
    }, 1000)
    return () => {
      window.clearInterval(intervalId)
    }
  }, [challengeState])

  if (!challengeState) {
    return (
      <AuthShell maxWidth="440px">
        <header className="flex flex-col gap-3">
          <SigmaLogo />
          <div className="flex flex-col gap-1">
            <h1 className="font-headline text-headline-lg text-on-surface">
              Verification challenge expired
            </h1>
            <p className="text-body-md text-on-surface-muted">
              Your multi-factor challenge token is kept only in memory for security and is cleared
              when this page is opened directly or reloaded.
            </p>
          </div>
        </header>

        <AlertBanner variant="caution" title="Start a new sign-in session">
          Return to the sign-in screen to enter your credentials and receive a fresh verification
          challenge.
        </AlertBanner>

        <Link
          to={APP_PATHS.login}
          className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary px-5 font-label text-label-lg text-on-primary transition-colors duration-tactile ease-tactile hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card"
        >
          Return to Sign In
        </Link>
      </AuthShell>
    )
  }

  const onSubmit = handleSubmit(
    async (values) => {
      setApiProblem(null)
      try {
        const result = await verifyMfaMutation.mutateAsync(values)
        await navigate(getDefaultHomePathForRole(result.user.role), { replace: true })
      } catch (error) {
        const problem = error as ApiProblem
        setApiProblem(problem)
        setShakeTrigger((count) => count + 1)
      }
    },
    () => {
      setShakeTrigger((count) => count + 1)
    },
  )

  const lockoutLink =
    apiProblem?.status === 423 ? (
      <Link
        to={APP_PATHS.locked}
        state={{
          retryAfterSeconds: apiProblem.retryAfterSeconds,
          requestId: apiProblem.requestId,
          detail: apiProblem.detail,
        }}
        className="rounded-sm font-label text-label-sm text-error underline underline-offset-2 hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error"
      >
        View lockout recovery options
      </Link>
    ) : undefined

  return (
    <AuthShell maxWidth="440px">
      <header className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <SigmaLogo />
          <Badge variant="neutral">Step 2 of 2 · Verification</Badge>
        </div>

        <div className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-lg text-on-surface">
            Enter authenticator code
          </h1>
          <p className="text-body-md text-on-surface-muted text-pretty">
            Open your authenticator app and enter the 6-digit code
            {challengeState.emailHint ? (
              <>
                {' '}
                for <span className="font-medium text-on-surface">{challengeState.emailHint}</span>
              </>
            ) : null}
            .
          </p>
        </div>
      </header>

      <ProblemDetailsBanner
        problem={apiProblem}
        onDismiss={() => setApiProblem(null)}
        action={lockoutLink}
      />

      <form onSubmit={onSubmit} className="flex flex-col gap-gutter-md" noValidate>
        <div className="flex flex-col gap-2">
          <Label htmlFor="mfa-otp-1">6-digit authenticator code</Label>
          <OtpInputGrid
            digits={digits}
            onChange={(nextDigits) => {
              setDigits(nextDigits)
              const joined = nextDigits.join('')
              setValue('totpCode', joined, { shouldValidate: false })
              if (apiProblem && joined.length === 6) {
                setApiProblem(null)
              }
            }}
            idPrefix="mfa-otp"
            shakeTrigger={shakeTrigger}
            disabled={verifyMfaMutation.isPending}
          />
          {errors.totpCode?.message ? (
            <p role="alert" className="text-body-sm text-error">
              {errors.totpCode.message}
            </p>
          ) : null}

          <div className="flex items-center justify-between pt-0.5">
            <span className="text-body-sm text-on-surface-muted">
              {secondsLeft > 0 ? (
                <>
                  Challenge expires in{' '}
                  <span className="font-mono font-mono-tabular font-medium text-on-surface">
                    {formatTimer(secondsLeft)}
                  </span>
                </>
              ) : (
                'Challenge expired. Please sign in again.'
              )}
            </span>
            <Link
              to={APP_PATHS.login}
              className="rounded-sm text-body-sm text-on-surface-muted transition-colors hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Back to sign in
            </Link>
          </div>
        </div>

        <div className="pt-1">
          <Button
            type="submit"
            fullWidth
            loading={verifyMfaMutation.isPending}
            loadingLabel="Verifying"
            disabled={secondsLeft === 0 || apiProblem?.status === 423}
          >
            Verify &amp; Sign In
          </Button>
        </div>
      </form>

      <footer className="flex items-center justify-center border-t border-outline pt-3">
        <Link
          to={APP_PATHS.recoverMfa}
          className="rounded-sm font-body text-body-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          Lost your authenticator?{' '}
          <span className="font-label text-primary hover:underline">Recover MFA</span>
        </Link>
      </footer>
    </AuthShell>
  )
}
