import { screen } from '@testing-library/react'
import axe from 'axe-core'
import { Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'

import { renderWithProviders } from '@/testing/render.js'

import { AppLayout } from './layout.js'

describe('web application shell', () => {
  it('renders semantic header and main landmarks with zero axe violations', async () => {
    const { container } = renderWithProviders(
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<p>Ready</p>} />
        </Route>
      </Routes>,
    )

    expect(screen.getByRole('heading', { name: /team sigma banking/iu })).toBeInTheDocument()
    expect(screen.getByRole('main')).toHaveTextContent('Ready')

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })
})
