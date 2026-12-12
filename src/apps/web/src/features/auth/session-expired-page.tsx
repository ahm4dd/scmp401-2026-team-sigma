import { AlertBanner, Badge, ClockIcon, SigmaLogo } from '@workspace/ui'
import { Link, useLocation } from 'react-router'

import { APP_PATHS } from '@/config/app-paths.js'

import { AuthShell } from './auth-shell.js'

function parseRequestId(state: unknown): string | undefined {
  if (typeof state !== 'object' || state === null) {
    return undefined
  }
  const candidate = state as Record<string, unknown>
  return typeof candidate.requestId === 'string' && candidate.requestId.length > 0
    ? candidate.requestId
    : undefined
}

export function SessionExpiredPage() {
  const location = useLocation()
  const requestId = parseRequestId(location.state)

  return (
    <AuthShell maxWidth="440px">
      <header className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <SigmaLogo />
          <Badge variant="caution" icon={<ClockIcon size={14} />}>
            Session Expired
          </Badge>
        </div>

        <div className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-lg text-on-surface">Your session has ended</h1>
          <p className="text-body-md text-on-surface-muted text-pretty">
            For your protection, SIGMA Bank automatically ends sessions after 15 minutes of
            inactivity, after 8 hours, or when credentials are updated (SR-1.1).
          </p>
        </div>
      </header>

      <AlertBanner variant="caution" title="Session is missing, expired, or has been revoked.">
        <p className="font-mono font-mono-tabular text-mono-sm opacity-85">
          ERR_UNAUTHORIZED_ACCESS{requestId ? ` · ${requestId}` : ''}
        </p>
      </AlertBanner>

      <div className="flex flex-col gap-2.5">
        <Link
          to={APP_PATHS.login}
          className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary px-5 font-label text-label-lg text-on-primary transition-colors duration-tactile ease-tactile hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card"
        >
          Sign In Again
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
