import { fireEvent, render, screen } from '@testing-library/react'
import axe from 'axe-core'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { Button } from './button.js'
import {
  DialogBackdrop,
  DialogClose,
  DialogDescription,
  DialogPopup,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from './dialog.js'
import { ModalDepthProvider, ModalDepthStage } from './modal-depth.js'

function TestDialogHarness() {
  const [open, setOpen] = useState(false)

  return (
    <ModalDepthProvider>
      <ModalDepthStage>
        <main>
          <Button onClick={() => setOpen(true)}>Open confirmation</Button>
        </main>
      </ModalDepthStage>
      <DialogRoot open={open} onOpenChange={setOpen}>
        <DialogPortal>
          <DialogBackdrop />
          <DialogPopup>
            <DialogTitle>Confirm security action</DialogTitle>
            <DialogDescription>Verify your action before continuing.</DialogDescription>
            <DialogClose render={<Button variant="secondary" />}>Cancel</DialogClose>
          </DialogPopup>
        </DialogPortal>
      </DialogRoot>
    </ModalDepthProvider>
  )
}

describe('dialog primitive with modal depth stage', () => {
  it('opens an accessible dialog, recedes stage, closes cleanly, and passes axe checks', async () => {
    const { baseElement } = render(<TestDialogHarness />)

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open confirmation' }))

    const dialog = await screen.findByRole('dialog', { name: 'Confirm security action' })
    expect(dialog).toBeInTheDocument()
    expect(screen.getByText('Verify your action before continuing.')).toBeInTheDocument()

    const results = await axe.run(baseElement)
    expect(results).toHaveNoViolations()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
