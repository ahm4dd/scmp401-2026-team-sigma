import { act, fireEvent, render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { OtpInputGrid } from './otp-input-grid.js'

function ControlledOtpHarness({ initialShake = 0 }: { readonly initialShake?: number }) {
  const [digits, setDigits] = useState<string[]>(['', '', '', '', '', ''])
  const [shakeTrigger, setShakeTrigger] = useState(initialShake)

  return (
    <div>
      <OtpInputGrid
        digits={digits}
        onChange={setDigits}
        idPrefix="test-otp"
        shakeTrigger={shakeTrigger}
      />
      <button type="button" onClick={() => setShakeTrigger((count) => count + 1)}>
        Trigger error shake
      </button>
      <output aria-label="Entered code">{digits.join('')}</output>
    </div>
  )
}

describe('otp input grid primitive', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('supports digit entry, OS autofill maxLength, arrow navigation, backspace, and clean paste overwrite', async () => {
    const { container } = render(<ControlledOtpHarness />)

    const digit1 = screen.getByRole('textbox', { name: 'Digit 1' })
    const digit2 = screen.getByRole('textbox', { name: 'Digit 2' })
    const digit6 = screen.getByRole('textbox', { name: 'Digit 6' })

    expect(digit1).toHaveAttribute('autocomplete', 'one-time-code')
    expect(digit1).toHaveAttribute('maxlength', '6')
    expect(digit1).toHaveAttribute('pattern', '[0-9]*')

    fireEvent.change(digit1, { target: { value: '4' } })
    expect(digit1).toHaveValue('4')
    expect(digit2).toHaveFocus()

    fireEvent.keyDown(digit2, { key: 'ArrowLeft' })
    expect(digit1).toHaveFocus()

    fireEvent.keyDown(digit1, { key: 'ArrowRight' })
    expect(digit2).toHaveFocus()

    fireEvent.keyDown(digit2, { key: 'Backspace' })
    expect(digit1).toHaveFocus()
    expect(digit1).toHaveValue('')

    fireEvent.paste(digit1, {
      clipboardData: {
        getData: () => '482910',
      },
    })

    expect(screen.getByRole('status', { name: 'Entered code' })).toHaveTextContent('482910')
    expect(digit6).toHaveFocus()

    // Shorter paste replaces stale trailing digits cleanly
    fireEvent.paste(digit1, {
      clipboardData: {
        getData: () => '123',
      },
    })
    expect(screen.getByRole('status', { name: 'Entered code' })).toHaveTextContent('123')

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('triggers and clears damped shake state via animationend and reduced-motion fallback timer', () => {
    vi.useFakeTimers()
    render(<ControlledOtpHarness />)

    const group = screen.getByRole('group', { name: '6-digit authenticator code' })
    expect(group).toHaveAttribute('data-shaking', 'false')

    fireEvent.click(screen.getByRole('button', { name: 'Trigger error shake' }))
    expect(group).toHaveAttribute('data-shaking', 'true')

    fireEvent.animationEnd(group)
    expect(group).toHaveAttribute('data-shaking', 'false')

    // Even when reduced-motion suppresses animationend, the fallback timer resets data-shaking
    fireEvent.click(screen.getByRole('button', { name: 'Trigger error shake' }))
    expect(group).toHaveAttribute('data-shaking', 'true')

    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(group).toHaveAttribute('data-shaking', 'false')
  })
})
