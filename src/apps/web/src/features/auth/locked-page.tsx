import { AlertBanner, Badge, LockIcon, SigmaLogo } from '@workspace/ui'
import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router'

import { APP_PATHS } from '@/config/app-paths.js'

import { AuthShell } from './auth-shell.js'

interface LockedLocationState {
  readonly retryAfterSeconds?: number
  readonly requestId?: string
  readonly detail?: string
}

function parseLockedState(state: unknown): LockedLocationState {
  if (typeof state !== 'object' || state === null) {
    return {}
  }
  const candidate = state as Record<string, unknown>
  return {
    retryAfterSeconds:
      typeof candidate.retryAfterSeconds === 'number' ? candidate.retryAfterSeconds : undefined,
    requestId: typeof candidate.requestId === 'string' ? candidate.requestId : undefined,
    detail: typeof candidate.detail === 'string' ? candidate.detail : undefined,
  }
}

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds)
  const mins = String(Math.floor(clamped / 60)).padStart(2, '0')
  const secs = String(clamped % 60).padStart(2, '0')
  return `${mins}:${secs}`
}

export function LockedPage() {
  const location = useLocation()
  const state = parseLockedState(location.state)

  const initialSeconds = state.retryAfterSeconds
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(
    initialSeconds === undefined ? null : Math.max(0, initialSeconds),
  )

  useEffect(() => {
    if (initialSeconds === undefined || initialSeconds <= 0) {
      return
    }
    const deadlineMs = Date.now() + Math.max(0, initialSeconds) * 1000
    const intervalId = window.setInterval(() => {
      const next = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000))
      setRemainingSeconds(next)
      if (next === 0) {
        window.clearInterval(intervalId)
      }
    }, 1000)
    return () => {
      window.clearInterval(intervalId)
    }
  }, [initialSeconds])

  return (
    <AuthShell maxWidth="440px">
      <header className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <SigmaLogo />
          <Badge variant="danger" icon={<LockIcon size={14} />}>
            Account Locked
          </Badge>
        </div>

        <div className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-lg text-on-surface">
            Account temporarily locked
          </h1>
          <p className="text-body-md text-on-surface-muted text-pretty">
            After 3 failed sign-in or MFA attempts within 5 minutes, SIGMA Bank applies an automatic
            15-minute lockout to protect your account (SR-1.2).
          </p>
        </div>
      </header>

      <AlertBanner
        variant="danger"
        title={
          state.detail ??
          'Account is temporarily locked for 15 minutes after repeated failed attempts.'
        }
      >
        <div className="flex flex-col gap-1">
          {remainingSeconds === null ? (
            <p className="text-body-sm">
              Wait for the 15-minute lockout period to elapse, or contact Bank Staff for verified
              early unlock.
            </p>
          ) : remainingSeconds > 0 ? (
            <p aria-live="off" className="text-body-sm">
              Automatic unlock in{' '}
              <span className="font-mono font-mono-tabular font-medium">
                {formatCountdown(remainingSeconds)}
              </span>
              .
            </p>
          ) : (
            <p role="status" aria-live="polite" className="text-body-sm">
              Your 15-minute lockout window has elapsed. You may sign in again.
            </p>
          )}
          <p className="font-mono font-mono-tabular text-mono-sm opacity-85">
            ERR_ACCOUNT_LOCKED{state.requestId ? ` · ${state.requestId}` : ''}
          </p>
        </div>
      </AlertBanner>

      <section
        aria-label="Early unlock guidance"
        className="flex flex-col gap-2 rounded-md border border-outline bg-surface-recessed p-4 text-body-sm text-on-surface-muted"
      >
        <h2 className="font-label text-label-lg text-on-surface">Need immediate access?</h2>
        <p className="text-pretty">
          Contact Bank Staff to complete identity verification and authorize a step-up MFA audited
          early account unlock.
        </p>
      </section>

      <div className="flex flex-col gap-2.5">
        <Link
          to={APP_PATHS.login}
          className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary px-5 font-label text-label-lg text-on-primary transition-colors duration-tactile ease-tactile hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card"
        >
          Return to Sign In
        </Link>

        <div className="flex items-center justify-center gap-2 pt-1 text-body-sm text-on-surface-muted">
          <Link
            to={APP_PATHS.recoverPassword}
            className="rounded-sm hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Recover password
          </Link>
          <span aria-hidden="true" className="text-on-surface-muted/50">
            ·
          </span>
          <Link
            to={APP_PATHS.recoverMfa}
            className="rounded-sm hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            Recover MFA device
          </Link>
        </div>
      </div>
    </AuthShell>
  )
}
