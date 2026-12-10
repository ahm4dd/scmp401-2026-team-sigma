import { render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { describe, expect, it } from 'vitest'

import { AlertBanner } from './alert-banner.js'

describe('alert banner primitive', () => {
  it('renders an accessible alert landmark with zero axe violations', async () => {
    const { container } = render(
      <AlertBanner title="Request validation failed.">
        <span>ERR_VALIDATION_FAILED</span>
      </AlertBanner>,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('Request validation failed.')
    expect(screen.getByRole('alert')).toHaveTextContent('ERR_VALIDATION_FAILED')

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })
})
