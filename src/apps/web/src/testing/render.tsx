import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { ModalDepthProvider } from '@workspace/ui'
import { MemoryRouter } from 'react-router'

import type { RenderOptions } from '@testing-library/react'
import type { ReactElement } from 'react'
import type { InitialEntry } from 'react-router'

export interface RenderWithProvidersOptions extends Omit<RenderOptions, 'wrapper'> {
  readonly initialEntries?: readonly InitialEntry[]
}

export function renderWithProviders(
  ui: ReactElement,
  { initialEntries = ['/'], ...options }: RenderWithProvidersOptions = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: 0,
      },
      mutations: {
        retry: false,
      },
    },
  })

  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <ModalDepthProvider>
          <MemoryRouter initialEntries={[...initialEntries]}>{ui}</MemoryRouter>
        </ModalDepthProvider>
      </QueryClientProvider>,
      options,
    ),
  }
}
