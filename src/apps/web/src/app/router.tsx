import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  SigmaLogo,
} from '@workspace/ui'
import { Navigate, createBrowserRouter } from 'react-router'

import { ProtectedRoute, PublicOnlyRoute, RoleRoute } from '@/components/route-guards.js'
import { APP_PATHS } from '@/config/app-paths.js'
import { ForbiddenPage } from '@/features/auth/forbidden-page.js'
import { LockedPage } from '@/features/auth/locked-page.js'
import { LoginPage } from '@/features/auth/login-page.js'
import { MfaRecoveryPage } from '@/features/auth/mfa-recovery-page.js'
import { MfaVerifyPage } from '@/features/auth/mfa-verify-page.js'
import { OnboardingGuidePage } from '@/features/auth/onboarding-guide-page.js'
import { PasswordRecoveryPage } from '@/features/auth/password-recovery-page.js'
import { SessionExpiredPage } from '@/features/auth/session-expired-page.js'
import { useCurrentUser, useLogout } from '@/hooks/use-auth-session.js'
import { ROLES } from '@/lib/rbac.js'

import { AppLayout } from './layout.js'

function CustomerDashboardPlaceholder() {
  const { data } = useCurrentUser()
  const logoutMutation = useLogout()

  return (
    <Card className="mx-auto max-w-2xl">
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <SigmaLogo />
          <Badge variant="accent">{data?.user.role ?? ROLES.CUSTOMER}</Badge>
        </div>
        <CardTitle>Welcome, {data?.user.fullName ?? 'Private Client'}</CardTitle>
        <CardDescription>
          Customer dashboard, accounts, transfers, and payments modules are wired in S3-17 (#39).
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-4">
        <div className="flex justify-end">
          <Button
            variant="secondary"
            size="sm"
            loading={logoutMutation.isPending}
            loadingLabel="Signing out"
            onClick={() => {
              logoutMutation.mutate()
            }}
          >
            Sign Out
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

function AdminConsolePlaceholder() {
  const { data } = useCurrentUser()
  const logoutMutation = useLogout()

  return (
    <Card className="mx-auto max-w-2xl">
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <SigmaLogo />
          <Badge variant="accent">{data?.user.role ?? ROLES.BANK_STAFF}</Badge>
        </div>
        <CardTitle>Risk &amp; Compliance Operations</CardTitle>
        <CardDescription>
          Admin risk exposure, financial reports, account freeze/unfreeze, and audit console are
          wired in S3-18 (#40).
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-4">
        <div className="flex justify-end">
          <Button
            variant="secondary"
            size="sm"
            loading={logoutMutation.isPending}
            loadingLabel="Signing out"
            onClick={() => {
              logoutMutation.mutate()
            }}
          >
            Sign Out
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

export const router = createBrowserRouter([
  {
    path: APP_PATHS.home,
    element: <Navigate to={APP_PATHS.login} replace />,
  },
  {
    Component: PublicOnlyRoute,
    children: [
      { path: APP_PATHS.login, Component: LoginPage },
      { path: APP_PATHS.mfaVerify, Component: MfaVerifyPage },
      { path: APP_PATHS.locked, Component: LockedPage },
      { path: APP_PATHS.onboarding, Component: OnboardingGuidePage },
      { path: APP_PATHS.recoverPassword, Component: PasswordRecoveryPage },
      { path: APP_PATHS.recoverMfa, Component: MfaRecoveryPage },
    ],
  },
  { path: APP_PATHS.forbidden, Component: ForbiddenPage },
  { path: APP_PATHS.sessionExpired, Component: SessionExpiredPage },
  {
    Component: ProtectedRoute,
    children: [
      {
        Component: AppLayout,
        children: [
          {
            element: <RoleRoute allowed={[ROLES.CUSTOMER]} />,
            children: [{ path: APP_PATHS.dashboard, Component: CustomerDashboardPlaceholder }],
          },
          {
            element: <RoleRoute allowed={[ROLES.BANK_STAFF, ROLES.ADMIN_AUDITOR]} />,
            children: [{ path: APP_PATHS.adminRiskReport, Component: AdminConsolePlaceholder }],
          },
        ],
      },
    ],
  },
])
