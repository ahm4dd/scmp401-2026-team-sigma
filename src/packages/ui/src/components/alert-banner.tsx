import { cn } from '@/lib/cn.js'

import type { ReactNode } from 'react'

export interface AlertBannerProps {
  readonly title: string
  readonly children?: ReactNode
  readonly className?: string
}

/**
 * Minimal accessible status/error banner primitive (WCAG 2.1 AA, Rule 04).
 * Visual design system and shadcn/Base UI components will be authored during UI/UX implementation.
 */
export function AlertBanner({ title, children, className }: AlertBannerProps) {
  return (
    <div role="alert" className={cn('rounded border p-3', className)}>
      <p className="font-medium">{title}</p>
      {children ? <div className="mt-1 text-sm">{children}</div> : null}
    </div>
  )
}
