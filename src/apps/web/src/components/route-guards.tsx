import { Navigate, Outlet, useLocation } from 'react-router'

import { APP_PATHS } from '@/config/app-paths.js'
import { getDefaultHomePathForRole, useCurrentUser } from '@/hooks/use-auth-session.js'
import { hasAllowedRole } from '@/lib/rbac.js'

import type { Role } from '@/lib/rbac.js'

function SessionLoadingFallback() {
  return (
    <main
      id="main-content"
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

export function ProtectedRoute() {
  const { data, isPending } = useCurrentUser()
  const location = useLocation()

  if (isPending) {
    return <SessionLoadingFallback />
  }

  if (!data) {
    return <Navigate to={APP_PATHS.login} replace state={{ from: location.pathname }} />
  }

  return <Outlet />
}

export function PublicOnlyRoute() {
  const { data, isPending } = useCurrentUser()

  if (isPending) {
    return <SessionLoadingFallback />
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
  const { data, isPending } = useCurrentUser()

  if (isPending) {
    return <SessionLoadingFallback />
  }

  if (!data) {
    return <Navigate to={APP_PATHS.login} replace />
  }

  if (!hasAllowedRole(data.user.role, allowed)) {
    return <Navigate to={APP_PATHS.forbidden} replace />
  }

  return <Outlet />
}
