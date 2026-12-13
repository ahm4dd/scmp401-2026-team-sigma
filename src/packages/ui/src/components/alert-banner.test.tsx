import { fireEvent, render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { describe, expect, it, vi } from 'vitest'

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

  it('uses status role for positive notices and supports dismissal', async () => {
    const onDismiss = vi.fn()
    const { container } = render(
      <AlertBanner
        variant="positive"
        title="Password updated."
        onDismiss={onDismiss}
        dismissLabel="Dismiss update notice"
      >
        <span>All prior sessions were revoked.</span>
      </AlertBanner>,
    )

    expect(screen.getByRole('status')).toHaveTextContent('Password updated.')
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss update notice' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })
})
