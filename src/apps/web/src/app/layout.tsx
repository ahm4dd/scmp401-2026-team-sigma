import { ModalDepthStage } from '@workspace/ui'
import { Outlet } from 'react-router'

/**
 * Structural application shell with iOS depth-receding viewport stage.
 * Full authenticated customer/admin shells are added in S3-17 (#39) and S3-18 (#40).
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
      <div className="min-h-screen bg-surface text-on-surface">
        <header className="border-b border-outline bg-surface-card px-page-margin py-4">
          <h1 className="font-title text-title-md text-on-surface">Team SIGMA Banking</h1>
        </header>
        <main id="main-content" tabIndex={-1} className="p-page-margin">
          <Outlet />
        </main>
      </div>
    </ModalDepthStage>
  )
}
