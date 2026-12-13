import { AlertBanner, Badge, ShieldAlertIcon, SigmaLogo } from '@workspace/ui'
import { Link } from 'react-router'

import { APP_PATHS } from '@/config/app-paths.js'
import { getDefaultHomePathForRole, useCurrentUser } from '@/hooks/use-auth-session.js'

import { AuthShell } from './auth-shell.js'

export function ForbiddenPage() {
  const { data } = useCurrentUser()
  const returnPath = data ? getDefaultHomePathForRole(data.user.role) : APP_PATHS.login
  const returnLabel = data ? 'Return to Authorized Workspace' : 'Return to Sign In'

  return (
    <AuthShell maxWidth="440px">
      <header className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <SigmaLogo />
          <Badge variant="danger" icon={<ShieldAlertIcon size={14} />}>
            403 Forbidden
          </Badge>
        </div>

        <div className="flex flex-col gap-1">
          <h1 className="font-headline text-headline-lg text-on-surface">Access not permitted</h1>
          <p className="text-body-md text-on-surface-muted text-pretty">
            Your assigned role does not have permission to view this resource (SR-4.1).
          </p>
        </div>
      </header>

      <AlertBanner
        variant="danger"
        title="Your role is not authorized to perform this administrative operation."
      >
        <p className="font-mono font-mono-tabular text-mono-sm opacity-85">ERR_FORBIDDEN_ROLE</p>
      </AlertBanner>

      <Link
        to={returnPath}
        className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary px-5 font-label text-label-lg text-on-primary transition-colors duration-tactile ease-tactile hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card"
      >
        {returnLabel}
      </Link>
    </AuthShell>
  )
}
