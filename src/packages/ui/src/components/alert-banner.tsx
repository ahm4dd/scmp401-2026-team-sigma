import { cn } from '@/lib/cn.js'

import {
  AlertCircleIcon,
  AlertTriangleIcon,
  CheckCircleIcon,
  CloseIcon,
  ShieldAlertIcon,
} from './icons.js'

import type { ReactNode } from 'react'

export type AlertBannerVariant = 'danger' | 'caution' | 'positive' | 'info'

export interface AlertBannerProps {
  readonly title: string
  readonly children?: ReactNode
  readonly variant?: AlertBannerVariant
  readonly role?: 'alert' | 'status'
  readonly onDismiss?: () => void
  readonly dismissLabel?: string
  readonly className?: string
}

const VARIANT_STYLES: Record<AlertBannerVariant, string> = {
  danger: 'bg-error-bg border-error-border text-error',
  caution: 'bg-caution-bg border-caution-border text-caution',
  positive: 'bg-success-bg border-success-border text-success',
  info: 'bg-primary-tint border-primary/20 text-on-primary-tint',
}

function renderVariantIcon(variant: AlertBannerVariant): ReactNode {
  switch (variant) {
    case 'caution': {
      return <ShieldAlertIcon size={18} className="mt-0.5 shrink-0" />
    }
    case 'positive': {
      return <CheckCircleIcon size={18} className="mt-0.5 shrink-0" />
    }
    case 'info': {
      return <AlertTriangleIcon size={18} className="mt-0.5 shrink-0" />
    }
    default: {
      return <AlertCircleIcon size={18} className="mt-0.5 shrink-0" />
    }
  }
}

/**
 * Accessible status/error banner primitive (WCAG 2.1 AA, Rule 04).
 * Uses role="alert" for urgent danger/caution notices and role="status" for calm info/positive updates.
 */
export function AlertBanner({
  title,
  children,
  variant = 'danger',
  role,
  onDismiss,
  dismissLabel = 'Dismiss notice',
  className,
}: AlertBannerProps) {
  const computedRole = role ?? (variant === 'danger' || variant === 'caution' ? 'alert' : 'status')

  return (
    <div
      role={computedRole}
      className={cn(
        'flex items-start justify-between gap-3 rounded-md border p-3.5',
        VARIANT_STYLES[variant],
        className,
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        {renderVariantIcon(variant)}
        <div className="flex min-w-0 flex-col gap-1">
          <p className="font-label text-label-lg leading-snug">{title}</p>
          {children ? <div className="text-body-sm">{children}</div> : null}
        </div>
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={dismissLabel}
          className="shrink-0 rounded-sm p-0.5 opacity-75 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current"
        >
          <CloseIcon size={16} />
        </button>
      ) : null}
    </div>
  )
}
