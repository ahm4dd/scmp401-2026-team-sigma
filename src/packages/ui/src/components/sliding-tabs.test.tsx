import { fireEvent, render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { SlidingTabs } from './sliding-tabs.js'

import type { SlidingTabsVariant } from './sliding-tabs.js'

function SlidingTabsHarness({ variant = 'segmented' }: { readonly variant?: SlidingTabsVariant }) {
  const [value, setValue] = useState<'totp' | 'backup'>('totp')

  return (
    <SlidingTabs
      ariaLabel="Verification method"
      variant={variant}
      value={value}
      onChange={setValue}
      options={[
        { value: 'totp', label: 'Authenticator Code (TOTP)' },
        { value: 'backup', label: 'One-Time Backup Code' },
      ]}
    />
  )
}

describe('sliding tabs primitive', () => {
  it('supports tab selection via click and ArrowRight/ArrowLeft with zero axe violations', async () => {
    const { container } = render(<SlidingTabsHarness />)

    const totpTab = screen.getByRole('tab', { name: 'Authenticator Code (TOTP)' })
    const backupTab = screen.getByRole('tab', { name: 'One-Time Backup Code' })

    expect(totpTab).toHaveAttribute('aria-selected', 'true')
    expect(backupTab).toHaveAttribute('aria-selected', 'false')

    fireEvent.keyDown(totpTab, { key: 'ArrowRight' })
    expect(backupTab).toHaveAttribute('aria-selected', 'true')
    expect(backupTab).toHaveFocus()

    fireEvent.keyDown(backupTab, { key: 'ArrowLeft' })
    expect(totpTab).toHaveAttribute('aria-selected', 'true')
    expect(totpTab).toHaveFocus()

    fireEvent.click(backupTab)
    expect(backupTab).toHaveAttribute('aria-selected', 'true')

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })

  it('renders pills and compact-segmented variants cleanly', async () => {
    const { container } = render(
      <div>
        <SlidingTabsHarness variant="pills" />
        <SlidingTabsHarness variant="compact-segmented" />
      </div>,
    )

    expect(screen.getAllByRole('tablist')).toHaveLength(2)

    const results = await axe.run(container)
    expect(results).toHaveNoViolations()
  })
})
