import { ModalDepthStage } from '@workspace/ui'
import { Outlet } from 'react-router'

/**
 * Structural application shell with iOS depth-receding viewport stage.
 * Full authenticated customer/admin shells are added in S3-17 (#39) and S3-18 (#40).
 */
export function AppLayout() {
  return (
    <ModalDepthStage>
      <div className="min-h-screen bg-surface text-on-surface">
        <header className="border-b border-outline bg-surface-card px-page-margin py-4">
          <h1 className="font-title text-title-md text-on-surface">Team SIGMA Banking</h1>
        </header>
        <main className="p-page-margin">
          <Outlet />
        </main>
      </div>
    </ModalDepthStage>
  )
}
