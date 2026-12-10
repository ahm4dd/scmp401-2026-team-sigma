import { Outlet } from 'react-router'

/**
 * Minimal structural app shell (S3-19).
 * Visual design, navigation, and business screens are deferred to UI/UX issues (S3-16–S3-18).
 */
export function AppLayout() {
  return (
    <div className="min-h-screen">
      <header className="border-b p-4">
        <h1 className="text-lg font-semibold">Team SIGMA Banking</h1>
      </header>
      <main className="p-4">
        <Outlet />
      </main>
    </div>
  )
}
