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
import { Link, Navigate, createBrowserRouter } from 'react-router'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { ProtectedRoute, PublicOnlyRoute, RoleRoute } from '@/components/route-guards.js'
import { APP_PATHS } from '@/config/app-paths.js'
import { getDefaultHomePathForRole, useCurrentUser, useLogout } from '@/hooks/use-auth-session.js'
import { ROLES } from '@/lib/rbac.js'

import { AppLayout } from './layout.js'

function AdminConsolePlaceholder() {
  const { data } = useCurrentUser()
  const logoutMutation = useLogout()

  return (
    <div className="mx-auto w-full max-w-screen-xl px-4 py-7 md:px-8">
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
          <ProblemDetailsBanner
            problem={logoutMutation.error}
            onDismiss={() => logoutMutation.reset()}
          />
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
    </div>
  )
}

function NotFoundFallback() {
  const { data } = useCurrentUser()
  const destination = data ? getDefaultHomePathForRole(data.user.role) : APP_PATHS.login
  const ctaLabel = data ? 'Return to Workspace' : 'Return to Sign In'

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex min-h-screen items-center justify-center bg-surface px-page-margin py-section"
    >
      <Card className="w-full max-w-[440px]">
        <CardHeader className="gap-3">
          <SigmaLogo />
          <CardTitle>Page not found</CardTitle>
          <CardDescription>
            The requested address does not match a valid SIGMA Bank route.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4">
          <Link
            to={destination}
            className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary px-5 font-label text-label-lg text-on-primary transition-colors duration-tactile ease-tactile hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card"
          >
            {ctaLabel}
          </Link>
        </CardContent>
      </Card>
    </main>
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
      {
        path: APP_PATHS.login,
        lazy: async () => ({
          Component: (await import('@/features/auth/login-page.js')).LoginPage,
        }),
      },
      {
        path: APP_PATHS.mfaVerify,
        lazy: async () => ({
          Component: (await import('@/features/auth/mfa-verify-page.js')).MfaVerifyPage,
        }),
      },
      {
        path: APP_PATHS.locked,
        lazy: async () => ({
          Component: (await import('@/features/auth/locked-page.js')).LockedPage,
        }),
      },
      {
        path: APP_PATHS.onboarding,
        lazy: async () => ({
          Component: (await import('@/features/auth/onboarding-guide-page.js')).OnboardingGuidePage,
        }),
      },
      {
        path: APP_PATHS.recoverPassword,
        lazy: async () => ({
          Component: (await import('@/features/auth/password-recovery-page.js'))
            .PasswordRecoveryPage,
        }),
      },
      {
        path: APP_PATHS.recoverMfa,
        lazy: async () => ({
          Component: (await import('@/features/auth/mfa-recovery-page.js')).MfaRecoveryPage,
        }),
      },
      {
        path: APP_PATHS.sessionExpired,
        lazy: async () => ({
          Component: (await import('@/features/auth/session-expired-page.js')).SessionExpiredPage,
        }),
      },
    ],
  },
  {
    Component: ProtectedRoute,
    children: [
      {
        path: APP_PATHS.forbidden,
        lazy: async () => ({
          Component: (await import('@/features/auth/forbidden-page.js')).ForbiddenPage,
        }),
      },
      {
        Component: AppLayout,
        children: [
          {
            element: <RoleRoute allowed={[ROLES.CUSTOMER]} />,
            children: [
              {
                path: APP_PATHS.dashboard,
                lazy: async () => ({
                  Component: (await import('@/features/accounts/dashboard-page.js')).DashboardPage,
                }),
              },
              {
                path: APP_PATHS.accounts,
                lazy: async () => ({
                  Component: (await import('@/features/accounts/accounts-page.js')).AccountsPage,
                }),
              },
              {
                path: APP_PATHS.accountDetail,
                lazy: async () => ({
                  Component: (await import('@/features/accounts/account-detail-page.js'))
                    .AccountDetailPage,
                }),
              },
              {
                path: APP_PATHS.transactions,
                lazy: async () => ({
                  Component: (await import('@/features/accounts/transactions-page.js'))
                    .TransactionsPage,
                }),
              },
              {
                path: APP_PATHS.transfers,
                lazy: async () => ({
                  Component: (await import('@/features/transfers/transfer-page.js')).TransferPage,
                }),
              },
              {
                path: APP_PATHS.transferReceipt,
                lazy: async () => ({
                  Component: (await import('@/features/transfers/transfer-receipt-page.js'))
                    .TransferReceiptPage,
                }),
              },
              {
                path: APP_PATHS.payments,
                lazy: async () => ({
                  Component: (await import('@/features/payments/payment-page.js')).PaymentPage,
                }),
              },
              {
                path: APP_PATHS.paymentReceipt,
                lazy: async () => ({
                  Component: (await import('@/features/payments/payment-receipt-page.js'))
                    .PaymentReceiptPage,
                }),
              },
            ],
          },
          {
            element: <RoleRoute allowed={[ROLES.BANK_STAFF, ROLES.ADMIN_AUDITOR]} />,
            children: [
              {
                path: APP_PATHS.admin,
                element: <Navigate to={APP_PATHS.adminReportsRisk} replace />,
              },
              { path: APP_PATHS.adminReportsRisk, Component: AdminConsolePlaceholder },
              { path: APP_PATHS.adminReportsFinance, Component: AdminConsolePlaceholder },
              { path: APP_PATHS.adminReportsAudit, Component: AdminConsolePlaceholder },
              { path: APP_PATHS.adminAccounts, Component: AdminConsolePlaceholder },
            ],
          },
        ],
      },
    ],
  },
  {
    path: '*',
    Component: NotFoundFallback,
  },
])
