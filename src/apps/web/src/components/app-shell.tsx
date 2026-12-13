import { useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangleIcon,
  AnimatedCollapse,
  Badge,
  Button,
  ClockIcon,
  CloseIcon,
  DialogBackdrop,
  DialogPopup,
  DialogPortal,
  DialogRoot,
  DialogTitle,
  FileTextIcon,
  HistoryIcon,
  HomeIcon,
  LogoutIcon,
  MenuIcon,
  PlusIcon,
  ReceiptIcon,
  ShieldAlertIcon,
  SigmaLogo,
  SlidersIcon,
  SwapHorizIcon,
  WalletIcon,
  cn,
} from '@workspace/ui'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'

import { ProblemDetailsBanner } from '@/components/problem-details-banner.js'
import { RoleGate } from '@/components/role-gate.js'
import { APP_PATHS } from '@/config/app-paths.js'
import { useCurrentUser, useLogout } from '@/hooks/use-auth-session.js'
import { isUnauthorizedProblem } from '@/lib/api-client.js'
import { clearMfaChallenge } from '@/lib/mfa-challenge-store.js'
import { queryKeys } from '@/lib/query-keys.js'
import { ROLES } from '@/lib/rbac.js'
import { clearReplayedReceipts } from '@/lib/receipt-replay-store.js'

import type { Role } from '@/lib/rbac.js'
import type { IconProps } from '@workspace/ui'
import type { ComponentType, ReactNode } from 'react'

interface NavItemConfig {
  readonly id: string
  readonly label: string
  readonly to: string
  readonly icon: ComponentType<IconProps>
  readonly isActive: (pathname: string) => boolean
}

const CUSTOMER_NAV_ITEMS: readonly NavItemConfig[] = [
  {
    id: 'overview',
    label: 'Overview',
    to: APP_PATHS.dashboard,
    icon: HomeIcon,
    isActive: (pathname) => pathname === APP_PATHS.dashboard,
  },
  {
    id: 'accounts',
    label: 'Accounts',
    to: APP_PATHS.accounts,
    icon: WalletIcon,
    isActive: (pathname) => pathname === APP_PATHS.accounts || pathname.startsWith('/accounts/'),
  },
  {
    id: 'transfers',
    label: 'Transfers',
    to: APP_PATHS.transfers,
    icon: SwapHorizIcon,
    isActive: (pathname) =>
      pathname === APP_PATHS.transfers || pathname.startsWith('/receipts/transfer/'),
  },
  {
    id: 'payments',
    label: 'Payments',
    to: APP_PATHS.payments,
    icon: FileTextIcon,
    isActive: (pathname) =>
      pathname === APP_PATHS.payments || pathname.startsWith('/receipts/payment/'),
  },
  {
    id: 'activity',
    label: 'Activity',
    to: APP_PATHS.transactions,
    icon: ReceiptIcon,
    isActive: (pathname) => pathname === APP_PATHS.transactions,
  },
]

const OPERATIONS_NAV_ITEMS: readonly NavItemConfig[] = [
  {
    id: 'risk',
    label: 'Risk & Exposure',
    to: APP_PATHS.adminReportsRisk,
    icon: ShieldAlertIcon,
    isActive: (pathname) => pathname === APP_PATHS.adminReportsRisk || pathname === APP_PATHS.admin,
  },
  {
    id: 'financial',
    label: 'Financial Summary',
    to: APP_PATHS.adminReportsFinance,
    icon: FileTextIcon,
    isActive: (pathname) => pathname === APP_PATHS.adminReportsFinance,
  },
  {
    id: 'audit',
    label: 'Audit Trail',
    to: APP_PATHS.adminReportsAudit,
    icon: HistoryIcon,
    isActive: (pathname) =>
      pathname === APP_PATHS.adminReportsAudit || pathname.startsWith('/receipts/'),
  },
  {
    id: 'governance',
    label: 'Account Governance',
    to: APP_PATHS.adminAccounts,
    icon: SlidersIcon,
    isActive: (pathname) => pathname === APP_PATHS.adminAccounts,
  },
]

function resolveHeaderTitle(pathname: string): string {
  if (pathname === APP_PATHS.dashboard) {
    return 'Account Overview'
  }
  if (pathname === APP_PATHS.accounts) {
    return 'Accounts'
  }
  if (pathname.startsWith('/accounts/')) {
    return 'Account Details'
  }
  if (pathname === APP_PATHS.transfers) {
    return 'Account Transfers'
  }
  if (pathname === APP_PATHS.payments) {
    return 'Merchant Payments'
  }
  if (pathname === APP_PATHS.transactions) {
    return 'Transaction Activity'
  }
  if (pathname.startsWith('/receipts/')) {
    return 'Transaction Receipt'
  }
  if (pathname === APP_PATHS.adminReportsRisk || pathname === APP_PATHS.admin) {
    return 'Risk & Exposure Console'
  }
  if (pathname === APP_PATHS.adminReportsFinance) {
    return 'Financial Summary'
  }
  if (pathname === APP_PATHS.adminReportsAudit) {
    return 'Immutable Audit Trail'
  }
  if (pathname === APP_PATHS.adminAccounts) {
    return 'Account Governance'
  }
  return 'Team SIGMA Banking'
}

const MAX_IDLE_MINUTES = 15

function computeIdleMinutes(expiresAtIso: string | undefined, nowMs: number): number {
  if (!expiresAtIso) {
    return MAX_IDLE_MINUTES
  }
  const expiresMs = Date.parse(expiresAtIso)
  if (Number.isNaN(expiresMs)) {
    return MAX_IDLE_MINUTES
  }
  return Math.min(MAX_IDLE_MINUTES, Math.max(0, Math.ceil((expiresMs - nowMs) / 60_000)))
}

function formatUtcDateTime(isoString: string): string {
  const parsed = new Date(isoString)
  if (Number.isNaN(parsed.getTime())) {
    return isoString
  }
  const year = parsed.getUTCFullYear()
  const month = String(parsed.getUTCMonth() + 1).padStart(2, '0')
  const day = String(parsed.getUTCDate()).padStart(2, '0')
  const hours = String(parsed.getUTCHours()).padStart(2, '0')
  const minutes = String(parsed.getUTCMinutes()).padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes} UTC`
}

function formatRolePill(role: Role, kycVerified: boolean): string {
  if (role === ROLES.CUSTOMER) {
    return kycVerified ? 'CUSTOMER · KYC Verified' : 'CUSTOMER'
  }
  return role
}

interface ActivePillGeometry {
  readonly top: number
  readonly height: number
}

interface SidebarNavListProps {
  readonly items: readonly NavItemConfig[]
  readonly ariaLabel: string
  readonly pathname: string
  readonly onNavigate?: () => void
  readonly enableGlidingIndicator?: boolean
}

function SidebarNavList({
  items,
  ariaLabel,
  pathname,
  onNavigate,
  enableGlidingIndicator = false,
}: SidebarNavListProps) {
  const navRef = useRef<HTMLElement | null>(null)
  const itemRefs = useRef<(HTMLAnchorElement | null)[]>([])
  const [indicator, setIndicator] = useState<ActivePillGeometry | null>(null)

  const activeIndex = items.findIndex((item) => item.isActive(pathname))

  useLayoutEffect(() => {
    if (!enableGlidingIndicator) {
      return
    }

    const measure = () => {
      if (activeIndex < 0) {
        setIndicator(null)
        return
      }
      const activeElement = itemRefs.current[activeIndex]
      if (!activeElement || activeElement.offsetHeight === 0) {
        setIndicator(null)
        return
      }
      setIndicator({
        top: activeElement.offsetTop,
        height: activeElement.offsetHeight,
      })
    }

    measure()

    if (typeof ResizeObserver === 'undefined' || !navRef.current) {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(navRef.current)
    return () => {
      observer.disconnect()
    }
  }, [activeIndex, enableGlidingIndicator])

  return (
    <nav ref={navRef} aria-label={ariaLabel} className="relative flex flex-col gap-1">
      {enableGlidingIndicator && indicator ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-0 left-0 z-0 rounded-md bg-surface-recessed transition-[transform,height] duration-[280ms] ease-tactile"
          style={{
            transform: `translate3d(0, ${indicator.top}px, 0)`,
            height: `${indicator.height}px`,
          }}
        />
      ) : null}

      {items.map((item, index) => {
        const active = item.isActive(pathname)
        const Icon = item.icon
        const showStaticActiveBg = active && (!enableGlidingIndicator || indicator === null)

        return (
          <Link
            key={item.id}
            ref={(element) => {
              itemRefs.current[index] = element
            }}
            to={item.to}
            onClick={onNavigate}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'relative z-10 flex items-center gap-2.5 rounded-md px-3 py-2 font-label text-label-lg whitespace-nowrap transition-[color,background-color,transform] duration-tactile ease-tactile active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              active
                ? cn('text-on-surface', showStaticActiveBg && 'bg-surface-recessed')
                : 'text-on-surface-muted hover:bg-surface-recessed/50 hover:text-on-surface',
            )}
          >
            <Icon
              size={18}
              className={cn(
                'shrink-0 transition-colors duration-tactile',
                active ? 'text-primary' : 'text-current',
              )}
            />
            <span>{item.label}</span>
          </Link>
        )
      })}
    </nav>
  )
}

export interface AppShellProps {
  readonly children: ReactNode
}

/**
 * RBAC-aware production application shell porting `CustomerShell` and `OpsShell`.
 * - 232px serene left sidebar (`hidden lg:flex`, `no-print`) with gliding active nav pill
 * - `@base-ui/react` `Dialog` mobile navigation drawer (focus trap, Escape, focus restore)
 * - Global Customer 24h MFA Recovery Cooldown banner (`$200.00/day` cap, SR-1.4, IA §5.2)
 * - Global `401 ERR_UNAUTHORIZED_ACCESS` session-expiry redirect to `/session-expired` (IA §4, ADR 0015)
 * - ZERO role switchers
 */
export function AppShell({ children }: AppShellProps) {
  const queryClient = useQueryClient()
  const { data: session } = useCurrentUser()
  const logoutMutation = useLogout()
  const location = useLocation()
  const navigate = useNavigate()

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const redirectingExpiryRef = useRef(false)

  const headerTitle = resolveHeaderTitle(location.pathname)
  const user = session?.user
  const role = user?.role
  const idleMinutes = computeIdleMinutes(session?.sessionIdleExpiresAt, nowMs)

  const recoveryCooldownUntil = user?.recoveryCooldownUntil ?? null
  const isCooldownActive =
    role === ROLES.CUSTOMER &&
    recoveryCooldownUntil !== null &&
    !Number.isNaN(Date.parse(recoveryCooldownUntil)) &&
    Date.parse(recoveryCooldownUntil) > nowMs

  useEffect(() => {
    const handleUnauthorized = () => {
      if (redirectingExpiryRef.current) {
        return
      }
      redirectingExpiryRef.current = true
      clearMfaChallenge()
      clearReplayedReceipts()
      queryClient.clear()
      queryClient.setQueryData(queryKeys.auth.me(), null)
      void navigate(APP_PATHS.sessionExpired, { replace: true })
    }

    const unsubscribeQueries = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'error') {
        const keyRoot = event.query.queryKey[0]
        if (keyRoot !== 'auth' && isUnauthorizedProblem(event.action.error)) {
          handleUnauthorized()
        }
      }
    })

    const unsubscribeMutations = queryClient.getMutationCache().subscribe((event) => {
      if (
        event.type === 'updated' &&
        event.action.type === 'error' &&
        isUnauthorizedProblem(event.action.error)
      ) {
        handleUnauthorized()
      }
    })

    return () => {
      unsubscribeQueries()
      unsubscribeMutations()
    }
  }, [navigate, queryClient])

  useEffect(() => {
    const intervalId = window.setInterval(() => {
      setNowMs(Date.now())
    }, 30_000)
    return () => {
      window.clearInterval(intervalId)
    }
  }, [])

  const handleOpenAccountAction = () => {
    const targetPath =
      location.pathname === APP_PATHS.dashboard ? APP_PATHS.dashboard : APP_PATHS.accounts
    void navigate(`${targetPath}?openAccount=1`)
  }

  const renderProfileCard = (onSignOut?: () => void) => (
    <div className="flex flex-col gap-2.5 border-t border-outline px-1 pt-4">
      {user ? (
        <div className="flex flex-col gap-1.5">
          <span className="truncate font-label text-label-lg text-on-surface">{user.fullName}</span>
          <Badge
            variant={user.role === ROLES.ADMIN_AUDITOR ? 'neutral' : 'accent'}
            className={cn(
              'w-fit',
              user.role !== ROLES.CUSTOMER && 'font-mono font-mono-tabular text-mono-sm',
            )}
          >
            {formatRolePill(user.role, user.kycVerified)}
          </Badge>
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5 pt-1">
        <button
          type="button"
          disabled={logoutMutation.isPending}
          onClick={() => {
            onSignOut?.()
            logoutMutation.mutate()
          }}
          className="inline-flex w-fit cursor-pointer items-center gap-1.5 rounded-sm text-body-sm text-on-surface-muted transition-colors duration-tactile ease-tactile hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60"
        >
          <LogoutIcon size={16} />
          <span>{logoutMutation.isPending ? 'Signing out…' : 'Sign out'}</span>
        </button>
      </div>
    </div>
  )

  return (
    <div className="flex min-h-screen w-full bg-surface text-on-surface">
      {/* Desktop Serene 232px Left Sidebar */}
      <aside className="no-print sticky top-0 hidden h-screen min-h-screen w-[232px] shrink-0 flex-col justify-between border-r border-outline bg-surface p-5 lg:flex">
        <div className="flex flex-col gap-7">
          <div className="px-2 pt-1">
            <SigmaLogo />
          </div>

          <RoleGate allowed={[ROLES.CUSTOMER]} role={role}>
            <SidebarNavList
              items={CUSTOMER_NAV_ITEMS}
              ariaLabel="Primary navigation"
              pathname={location.pathname}
              enableGlidingIndicator
            />
          </RoleGate>

          <RoleGate allowed={[ROLES.BANK_STAFF, ROLES.ADMIN_AUDITOR]} role={role}>
            <div className="flex flex-col gap-2">
              <span className="px-3 font-label text-label-sm text-on-surface-muted">
                Operations &amp; Compliance
              </span>
              <SidebarNavList
                items={OPERATIONS_NAV_ITEMS}
                ariaLabel="Operations and compliance navigation"
                pathname={location.pathname}
                enableGlidingIndicator
              />
            </div>
          </RoleGate>
        </div>

        {renderProfileCard()}
      </aside>

      {/* Accessible Base UI Mobile Navigation Drawer (focus trap, Escape, focus restore) */}
      <DialogRoot open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <DialogPortal>
          <DialogBackdrop className="no-print lg:hidden" />
          <DialogPopup
            aria-label="Mobile navigation drawer"
            className="no-print top-0 left-0 h-screen w-64 max-w-[260px] translate-x-0 translate-y-0 justify-between rounded-none border-y-0 border-r border-l-0 border-outline bg-surface p-5 transition-[transform,opacity] duration-[280ms] ease-tactile data-[ending-style]:-translate-x-full data-[ending-style]:scale-100 data-[ending-style]:opacity-100 data-[ending-style]:blur-none data-[starting-style]:-translate-x-full data-[starting-style]:scale-100 data-[starting-style]:opacity-100 data-[starting-style]:blur-none lg:hidden"
          >
            <DialogTitle className="sr-only">Navigation menu</DialogTitle>
            <div className="flex flex-col gap-6">
              <div className="flex items-center justify-between">
                <SigmaLogo />
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close navigation"
                  className="inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-md text-on-surface-muted transition-colors hover:bg-surface-recessed hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <CloseIcon size={18} />
                </button>
              </div>

              <RoleGate allowed={[ROLES.CUSTOMER]} role={role}>
                <SidebarNavList
                  items={CUSTOMER_NAV_ITEMS}
                  ariaLabel="Mobile primary navigation"
                  pathname={location.pathname}
                  onNavigate={() => setMobileMenuOpen(false)}
                />
              </RoleGate>

              <RoleGate allowed={[ROLES.BANK_STAFF, ROLES.ADMIN_AUDITOR]} role={role}>
                <div className="flex flex-col gap-2">
                  <span className="px-3 font-label text-label-sm text-on-surface-muted">
                    Operations &amp; Compliance
                  </span>
                  <SidebarNavList
                    items={OPERATIONS_NAV_ITEMS}
                    ariaLabel="Mobile operations navigation"
                    pathname={location.pathname}
                    onNavigate={() => setMobileMenuOpen(false)}
                  />
                </div>
              </RoleGate>
            </div>

            {renderProfileCard(() => setMobileMenuOpen(false))}
          </DialogPopup>
        </DialogPortal>
      </DialogRoot>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-30 flex h-16 shrink-0 items-center justify-between gap-4 border-b border-outline bg-surface/95 px-4 backdrop-blur-sm md:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              aria-expanded={mobileMenuOpen}
              className="inline-flex h-11 w-11 cursor-pointer items-center justify-center rounded-md text-on-surface transition-colors hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary lg:hidden"
            >
              <MenuIcon size={20} />
            </button>
            <p
              key={headerTitle}
              className="animate-workspace-fade-in truncate font-title text-title-md text-on-surface"
            >
              {headerTitle}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-3">
            <span className="hidden items-center gap-1.5 rounded-full border border-outline bg-surface-recessed px-3 py-1 font-label text-label-sm whitespace-nowrap text-on-surface-muted tabular-nums sm:inline-flex">
              <ClockIcon size={15} />
              <span>Idle timeout · {idleMinutes}m</span>
            </span>

            <RoleGate allowed={[ROLES.CUSTOMER]} role={role}>
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={handleOpenAccountAction}
                className="gap-1.5"
              >
                <PlusIcon size={15} />
                <span>Open Account</span>
              </Button>
            </RoleGate>
          </div>
        </header>

        {/* Global Customer 24-Hour MFA Recovery Cooldown Banner (SR-1.4, IA §5.2) */}
        <AnimatedCollapse open={isCooldownActive} className="no-print">
          {isCooldownActive && recoveryCooldownUntil ? (
            <div className="mx-auto w-full max-w-screen-xl px-4 pt-4 md:px-8">
              <div
                role="status"
                className="flex w-full items-center gap-2.5 rounded-full border border-caution-border bg-caution-bg px-4 py-2.5 text-caution"
              >
                <AlertTriangleIcon size={18} className="shrink-0" />
                <p className="text-body-sm text-caution tabular-nums">
                  Recovery cooldown active · Outbound transfers &amp; payments limited to{' '}
                  <span className="font-mono font-mono-tabular font-medium">$200.00/day</span> until{' '}
                  <span className="font-mono font-mono-tabular font-medium">
                    {formatUtcDateTime(recoveryCooldownUntil)}
                  </span>
                  .
                </p>
              </div>
            </div>
          ) : null}
        </AnimatedCollapse>

        {logoutMutation.error ? (
          <div className="no-print mx-auto w-full max-w-screen-xl px-4 pt-4 md:px-8">
            <ProblemDetailsBanner
              problem={logoutMutation.error}
              onDismiss={() => logoutMutation.reset()}
            />
          </div>
        ) : null}

        <main id="main-content" tabIndex={-1} className="min-w-0 flex-1">
          {children}
        </main>
      </div>
    </div>
  )
}
