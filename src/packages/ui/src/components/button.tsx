import { Button as BaseButton } from '@base-ui/react/button'

import { cn } from '@/lib/cn.js'

import type { ComponentPropsWithoutRef, ReactNode } from 'react'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md'

export interface ButtonProps extends Omit<
  ComponentPropsWithoutRef<typeof BaseButton>,
  'className'
> {
  readonly variant?: ButtonVariant
  readonly size?: ButtonSize
  readonly loading?: boolean
  readonly loadingLabel?: string
  readonly fullWidth?: boolean
  readonly className?: string
  readonly children?: ReactNode
}

const VARIANT_STYLES: Record<ButtonVariant, string> = {
  primary:
    'bg-primary text-on-primary hover:bg-primary-hover focus-visible:ring-primary disabled:opacity-70',
  secondary:
    'bg-surface-card text-on-surface border border-input-border hover:bg-surface-recessed focus-visible:ring-primary disabled:opacity-60',
  ghost:
    'bg-transparent text-on-surface-muted hover:text-on-surface hover:bg-surface-recessed focus-visible:ring-primary disabled:opacity-60',
  danger: 'bg-error text-on-primary hover:bg-error/90 focus-visible:ring-error disabled:opacity-70',
}

const SIZE_STYLES: Record<ButtonSize, string> = {
  sm: 'h-9 px-3.5 text-label-sm rounded-sm',
  md: 'h-11 px-5 text-label-lg rounded-md',
}

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  loadingLabel,
  fullWidth = false,
  disabled,
  type = 'button',
  className,
  children,
  ...props
}: ButtonProps) {
  const isDisabled = Boolean(disabled || loading)

  return (
    <BaseButton
      type={type}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      className={cn(
        'inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 font-label whitespace-nowrap transition-[background-color,border-color,color,transform] duration-tactile ease-tactile active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-card disabled:pointer-events-none',
        VARIANT_STYLES[variant],
        SIZE_STYLES[size],
        fullWidth && 'w-full',
        className,
      )}
      {...props}
    >
      {loading ? (
        <>
          <svg
            className="spinner-ring h-4 w-4 shrink-0 text-current"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <circle
              className="opacity-25"
              cx="12"
              cy="12"
              r="10"
              stroke="currentColor"
              strokeWidth="3"
            />
            <path
              className="opacity-90"
              fill="currentColor"
              d="M4 12a8 8 0 0 1 8-8v3a5 5 0 0 0-5 5H4Z"
            />
          </svg>
          <span>{loadingLabel ?? children}</span>
        </>
      ) : (
        children
      )}
    </BaseButton>
  )
}
