import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { useState } from 'react'

import { cn } from '@/lib/cn.js'

import { useRegisterOpenModal } from './modal-depth.js'

import type { ComponentPropsWithoutRef } from 'react'

export type DialogRootProps = ComponentPropsWithoutRef<typeof BaseDialog.Root>

export function DialogRoot({ open, defaultOpen = false, onOpenChange, ...props }: DialogRootProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const isControlled = open !== undefined
  const isOpen = isControlled ? open : uncontrolledOpen

  useRegisterOpenModal(isOpen)

  const handleOpenChange: DialogRootProps['onOpenChange'] = (nextOpen, eventDetails) => {
    if (!isControlled) {
      setUncontrolledOpen(nextOpen)
    }
    onOpenChange?.(nextOpen, eventDetails)
  }

  return <BaseDialog.Root open={isOpen} onOpenChange={handleOpenChange} {...props} />
}

export const DialogTrigger = BaseDialog.Trigger
export const DialogPortal = BaseDialog.Portal
export const DialogClose = BaseDialog.Close

export interface DialogBackdropProps extends Omit<
  ComponentPropsWithoutRef<typeof BaseDialog.Backdrop>,
  'className'
> {
  readonly className?: string
}

export function DialogBackdrop({ className, ...props }: DialogBackdropProps) {
  return (
    <BaseDialog.Backdrop
      className={cn(
        'fixed inset-0 z-50 bg-[#1C1917]/24 backdrop-blur-[3px] transition-opacity duration-200 ease-tactile data-[starting-style]:opacity-0 data-[ending-style]:opacity-0',
        className,
      )}
      {...props}
    />
  )
}

export interface DialogPopupProps extends Omit<
  ComponentPropsWithoutRef<typeof BaseDialog.Popup>,
  'className' | 'role'
> {
  readonly role?: 'dialog' | 'alertdialog'
  readonly className?: string
}

export function DialogPopup({ role = 'dialog', className, ...props }: DialogPopupProps) {
  return (
    <BaseDialog.Popup
      role={role}
      className={cn(
        'fixed top-1/2 left-1/2 z-50 flex w-[calc(100%-3rem)] max-w-[460px] -translate-x-1/2 -translate-y-1/2 flex-col gap-gutter-md rounded-lg border border-outline bg-surface-card p-gutter-xl whisper-shadow transition-[opacity,transform,filter] duration-[220ms] ease-tactile focus-visible:outline-none data-[starting-style]:scale-95 data-[starting-style]:opacity-0 data-[starting-style]:blur-[3px] data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[ending-style]:blur-[2px]',
        className,
      )}
      {...props}
    />
  )
}

export interface DialogTitleProps extends Omit<
  ComponentPropsWithoutRef<typeof BaseDialog.Title>,
  'className'
> {
  readonly className?: string
}

export function DialogTitle({ className, ...props }: DialogTitleProps) {
  return (
    <BaseDialog.Title
      className={cn('font-headline text-headline-md text-on-surface', className)}
      {...props}
    />
  )
}

export interface DialogDescriptionProps extends Omit<
  ComponentPropsWithoutRef<typeof BaseDialog.Description>,
  'className'
> {
  readonly className?: string
}

export function DialogDescription({ className, ...props }: DialogDescriptionProps) {
  return (
    <BaseDialog.Description
      className={cn('text-body-md text-on-surface-muted', className)}
      {...props}
    />
  )
}
