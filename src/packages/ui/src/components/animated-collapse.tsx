import { cn } from '@/lib/cn.js'

import type { ReactNode } from 'react'

export interface AnimatedCollapseProps {
  readonly open: boolean
  readonly children: ReactNode
  readonly className?: string
  readonly id?: string
}

/**
 * Pure CSS disclosure container (grid-template-rows: 0fr -> 1fr).
 * Uses `invisible` + `inert` when closed so collapsed controls stay out of tab order and AT trees.
 */
export function AnimatedCollapse({ open, children, className, id }: AnimatedCollapseProps) {
  return (
    <div
      id={id}
      data-open={open ? 'true' : 'false'}
      inert={!open}
      className={cn('disclosure-panel', className)}
    >
      <div className={cn('disclosure-inner', !open && 'invisible')}>{children}</div>
    </div>
  )
}
