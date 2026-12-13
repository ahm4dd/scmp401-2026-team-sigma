import { fireEvent, render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { describe, expect, it, vi } from 'vitest'

import { Button } from './button.js'

describe('button primitive', () => {
  it('invokes onClick when enabled and passes axe accessibility checks', async () => {
    const onClick = vi.fn()
    const { container } = render(<Button onClick={onClick}>Continue</Button>)

    const button = screen.getByRole('button', { name: 'Continue' })
    expect(button).toBeEnabled()
    fireEvent.click(button)
    expect(onClick).toHaveBeenCalledTimes(1)

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('disables button, sets aria-busy, and renders loadingLabel while pending', async () => {
    const onClick = vi.fn()
    const { container } = render(
      <Button loading loadingLabel="Verifying" onClick={onClick}>
        Continue
      </Button>,
    )

    const button = screen.getByRole('button', { name: 'Verifying' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })
})
