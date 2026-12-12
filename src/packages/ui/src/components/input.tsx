import { cn } from '@/lib/cn.js'

import type { InputHTMLAttributes, ReactNode, Ref } from 'react'

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  readonly ref?: Ref<HTMLInputElement>
  readonly tabular?: boolean
  readonly endAdornment?: ReactNode
  readonly wrapperClassName?: string
}

export function Input({
  ref,
  tabular = false,
  endAdornment,
  wrapperClassName,
  className,
  'aria-invalid': ariaInvalid,
  ...props
}: InputProps) {
  const isInvalid = ariaInvalid === true || ariaInvalid === 'true'

  const inputElement = (
    <input
      ref={ref}
      aria-invalid={ariaInvalid}
      className={cn(
        'h-11 w-full rounded-md border bg-surface-card px-3.5 text-body-md text-on-surface placeholder:text-on-surface-muted transition-colors duration-tactile ease-tactile focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:bg-surface-recessed disabled:opacity-70',
        isInvalid
          ? 'border-2 border-error focus:border-error focus:ring-error/30'
          : 'border-input-border focus:border-primary focus:ring-primary/35',
        tabular && 'font-mono font-mono-tabular text-mono-md',
        endAdornment ? 'pr-16' : undefined,
        className,
      )}
      {...props}
    />
  )

  if (!endAdornment) {
    return inputElement
  }

  return (
    <div className={cn('relative flex w-full items-center', wrapperClassName)}>
      {inputElement}
      <div className="absolute right-2 flex items-center">{endAdornment}</div>
    </div>
  )
}
