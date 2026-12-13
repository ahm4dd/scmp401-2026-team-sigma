import { cn } from '@/lib/cn.js'

import type { HTMLAttributes, ReactNode } from 'react'

export type BadgeVariant = 'neutral' | 'accent' | 'positive' | 'caution' | 'danger'

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  readonly variant?: BadgeVariant
  readonly icon?: ReactNode
}

const BADGE_STYLES: Record<BadgeVariant, string> = {
  neutral: 'bg-surface-recessed border-outline text-on-surface-muted',
  accent: 'bg-primary-tint border-primary/20 text-on-primary-tint',
  positive: 'bg-success-bg border-success-border text-success',
  caution: 'bg-caution-bg border-caution-border text-caution',
  danger: 'bg-error-bg border-error-border text-error',
}

export function Badge({ variant = 'neutral', icon, className, children, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-label text-label-sm whitespace-nowrap',
        BADGE_STYLES[variant],
        className,
      )}
      {...props}
    >
      {icon ? (
        <span className="inline-flex shrink-0" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <span>{children}</span>
    </span>
  )
}
