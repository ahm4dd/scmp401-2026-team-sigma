import { QueryClientProvider } from '@tanstack/react-query'
import { ModalDepthProvider } from '@workspace/ui'
import { useMemo } from 'react'

import { createQueryClient } from '@/lib/query-client.js'

import type { ReactNode } from 'react'

export interface AppProvidersProps {
  readonly children: ReactNode
}

export function AppProviders({ children }: AppProvidersProps) {
  const queryClient = useMemo(() => createQueryClient(), [])

  return (
    <QueryClientProvider client={queryClient}>
      <ModalDepthProvider>{children}</ModalDepthProvider>
    </QueryClientProvider>
  )
}
