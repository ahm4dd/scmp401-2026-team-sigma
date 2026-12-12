import { cn } from '@/lib/cn.js'

import type { HTMLAttributes, PointerEvent, ReactNode } from 'react'

export type SpotlightTag = 'div' | 'article' | 'section' | 'aside'

export interface SpotlightSurfaceProps extends HTMLAttributes<HTMLElement> {
  readonly as?: SpotlightTag
  readonly children: ReactNode
}

function updateSpotlightCoordinates(event: PointerEvent<HTMLElement>, opacity: '0' | '1'): void {
  const rect = event.currentTarget.getBoundingClientRect()
  const x = event.clientX - rect.left
  const y = event.clientY - rect.top
  event.currentTarget.style.setProperty('--spot-x', `${x}px`)
  event.currentTarget.style.setProperty('--spot-y', `${y}px`)
  event.currentTarget.style.setProperty('--spot-opacity', opacity)
}

export function SpotlightSurface({
  as = 'div',
  className,
  children,
  onPointerMove,
  onPointerEnter,
  onPointerLeave,
  ...props
}: SpotlightSurfaceProps) {
  const handlePointerMove = (event: PointerEvent<HTMLElement>) => {
    updateSpotlightCoordinates(event, '1')
    onPointerMove?.(event)
  }

  const handlePointerEnter = (event: PointerEvent<HTMLElement>) => {
    updateSpotlightCoordinates(event, '1')
    onPointerEnter?.(event)
  }

  const handlePointerLeave = (event: PointerEvent<HTMLElement>) => {
    event.currentTarget.style.setProperty('--spot-opacity', '0')
    onPointerLeave?.(event)
  }

  const sharedProps = {
    onPointerMove: handlePointerMove,
    onPointerEnter: handlePointerEnter,
    onPointerLeave: handlePointerLeave,
    className: cn('spotlight-surface', className),
    ...props,
  }

  if (as === 'article') {
    return <article {...sharedProps}>{children}</article>
  }
  if (as === 'section') {
    return <section {...sharedProps}>{children}</section>
  }
  if (as === 'aside') {
    return <aside {...sharedProps}>{children}</aside>
  }
  return <div {...sharedProps}>{children}</div>
}

export interface CardProps extends HTMLAttributes<HTMLElement> {
  readonly as?: SpotlightTag
  readonly spotlight?: boolean
  readonly children: ReactNode
}

export function Card({ as = 'div', spotlight = true, className, children, ...props }: CardProps) {
  const baseClasses = cn(
    'rounded-lg border border-outline bg-surface-card p-gutter-lg whisper-shadow',
    className,
  )

  if (spotlight) {
    return (
      <SpotlightSurface as={as} className={baseClasses} {...props}>
        {children}
      </SpotlightSurface>
    )
  }

  if (as === 'article') {
    return (
      <article className={baseClasses} {...props}>
        {children}
      </article>
    )
  }
  if (as === 'section') {
    return (
      <section className={baseClasses} {...props}>
        {children}
      </section>
    )
  }
  if (as === 'aside') {
    return (
      <aside className={baseClasses} {...props}>
        {children}
      </aside>
    )
  }
  return (
    <div className={baseClasses} {...props}>
      {children}
    </div>
  )
}

export function CardHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col gap-1.5', className)} {...props} />
}

export function CardTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2 className={cn('font-headline text-headline-md text-on-surface', className)} {...props} />
  )
}

export function CardDescription({ className, ...props }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className={cn('text-body-md text-on-surface-muted', className)} {...props} />
}

export function CardContent({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('flex flex-col gap-gutter-md', className)} {...props} />
}

export function CardFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        'flex items-center justify-between gap-gutter-sm border-t border-outline pt-4',
        className,
      )}
      {...props}
    />
  )
}
