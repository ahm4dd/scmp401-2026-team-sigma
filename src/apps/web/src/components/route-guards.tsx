import { Button, Card, CardContent, CardHeader, CardTitle, SigmaLogo } from '@workspace/ui'
import { Link, Navigate, Outlet, useLocation } from 'react-router'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { APP_PATHS } from '@/config/app-paths.js'
import { getDefaultHomePathForRole, useCurrentUser } from '@/hooks/use-auth-session.js'
import { hasAllowedRole } from '@/lib/rbac.js'

import type { ApiProblem } from '@/lib/api-client.js'
import type { Role } from '@/lib/rbac.js'

function SessionLoadingFallback() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex min-h-screen items-center justify-center bg-surface px-page-margin"
    >
      <div
        role="status"
        aria-live="polite"
        className="flex items-center gap-3 rounded-md border border-outline bg-surface-card px-5 py-3.5 text-body-md text-on-surface-muted whisper-shadow"
      >
        <svg
          className="spinner-ring h-4 w-4 text-primary"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
        >
          <circle
            className="opacity-25"
            cx="12"
            cy="12"
            r="10"
            stroke="currentColor"
            strokeWidth="3"
          />
          <path
            className="opacity-90"
            fill="currentColor"
            d="M4 12a8 8 0 0 1 8-8v3a5 5 0 0 0-5 5H4Z"
          />
        </svg>
        <span>Verifying session…</span>
      </div>
    </main>
  )
}

function SessionErrorFallback({
  problem,
  onRetry,
  retrying,
}: {
  readonly problem: ApiProblem
  readonly onRetry: () => void
  readonly retrying: boolean
}) {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex min-h-screen items-center justify-center bg-surface px-page-margin py-section"
    >
      <Card className="w-full max-w-[440px]">
        <CardHeader className="gap-3">
          <SigmaLogo />
          <CardTitle>Unable to verify session</CardTitle>
        </CardHeader>
        <CardContent className="pt-4">
          <ProblemDetailsBanner problem={problem} />
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <Button
              type="button"
              fullWidth
              loading={retrying}
              loadingLabel="Retrying"
              onClick={onRetry}
            >
              Retry Session Check
            </Button>
            <Link
              to={APP_PATHS.login}
              className="inline-flex h-11 items-center justify-center rounded-md border border-input-border bg-surface-card px-4 font-label text-label-lg whitespace-nowrap text-on-surface transition-colors duration-tactile ease-tactile hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Sign In
            </Link>
          </div>
        </CardContent>
      </Card>
    </main>
  )
}

export function ProtectedRoute() {
  const { data, isPending, isError, error, isFetching, refetch } = useCurrentUser()
  const location = useLocation()

  if (isPending) {
    return <SessionLoadingFallback />
  }

  if (isError) {
    return (
      <SessionErrorFallback
        problem={error}
        retrying={isFetching}
        onRetry={() => {
          void refetch()
        }}
      />
    )
  }

  if (!data) {
    return <Navigate to={APP_PATHS.login} replace state={{ from: location.pathname }} />
  }

  return <Outlet />
}

export function PublicOnlyRoute() {
  const { data, isPending, isError, error, isFetching, refetch } = useCurrentUser()

  if (isPending) {
    return <SessionLoadingFallback />
  }

  if (isError) {
    return (
      <SessionErrorFallback
        problem={error}
        retrying={isFetching}
        onRetry={() => {
          void refetch()
        }}
      />
    )
  }

  if (data) {
    return <Navigate to={getDefaultHomePathForRole(data.user.role)} replace />
  }

  return <Outlet />
}

export interface RoleRouteProps {
  readonly allowed: readonly Role[]
}

export function RoleRoute({ allowed }: RoleRouteProps) {
  const { data, isPending, isError, error, isFetching, refetch } = useCurrentUser()

  if (isPending) {
    return <SessionLoadingFallback />
  }

  if (isError) {
    return (
      <SessionErrorFallback
        problem={error}
        retrying={isFetching}
        onRetry={() => {
          void refetch()
        }}
      />
    )
  }

  if (!data) {
    return <Navigate to={APP_PATHS.login} replace />
  }

  if (!hasAllowedRole(data.user.role, allowed)) {
    return <Navigate to={APP_PATHS.forbidden} replace />
  }

  return <Outlet />
}
