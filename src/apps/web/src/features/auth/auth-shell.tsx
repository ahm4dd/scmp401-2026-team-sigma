import { ModalDepthStage, SpotlightSurface } from '@workspace/ui'

import type { ReactNode } from 'react'

export interface AuthShellProps {
  readonly maxWidth?: '420px' | '440px' | '480px'
  readonly children: ReactNode
}

export function AuthShell({ maxWidth = '420px', children }: AuthShellProps) {
  return (
    <ModalDepthStage>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:font-label focus:text-label-sm focus:text-on-primary focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-2"
      >
        Skip to main content
      </a>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto grid min-h-screen w-full max-w-screen-2xl grid-cols-12 items-center gap-x-gutter-lg px-page-margin py-section"
      >
        <div className="col-span-12 flex flex-col items-center justify-center gap-4">
          <SpotlightSurface
            as="article"
            style={{ maxWidth }}
            className="animate-workspace-fade-in flex w-full flex-col gap-gutter-lg rounded-lg border border-outline bg-surface-card p-gutter-xl whisper-shadow"
          >
            {children}
          </SpotlightSurface>
        </div>
      </main>
    </ModalDepthStage>
  )
}
