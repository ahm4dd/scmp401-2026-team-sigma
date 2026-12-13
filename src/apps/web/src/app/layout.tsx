import { ModalDepthStage } from '@workspace/ui'
import { Outlet } from 'react-router'

import { AppShell } from '@/components/app-shell.js'

/**
 * Authenticated application shell with iOS depth-receding viewport stage (`ModalDepthStage`),
 * keyboard skip link, and RBAC-gated sidebar + top bar (`AppShell`).
 */
export function AppLayout() {
  return (
    <ModalDepthStage>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:font-label focus:text-label-sm focus:text-on-primary focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
      >
        Skip to main content
      </a>
      <AppShell>
        <Outlet />
      </AppShell>
    </ModalDepthStage>
  )
}
