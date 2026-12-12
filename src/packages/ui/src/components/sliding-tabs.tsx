import { useLayoutEffect, useRef, useState } from 'react'

import { cn } from '@/lib/cn.js'

import type { KeyboardEvent } from 'react'

export type SlidingTabsVariant = 'segmented' | 'pills' | 'compact-segmented'

export interface SlidingTabOption<T extends string> {
  readonly value: T
  readonly label: string
  readonly panelId?: string
}

export interface SlidingTabsProps<T extends string> {
  readonly options: readonly SlidingTabOption<T>[]
  readonly value: T
  readonly onChange: (value: T) => void
  readonly ariaLabel: string
  readonly variant?: SlidingTabsVariant
  readonly fullWidth?: boolean
  readonly className?: string
}

interface IndicatorGeometry {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export function SlidingTabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  variant = 'segmented',
  fullWidth = false,
  className,
}: SlidingTabsProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([])
  const [indicator, setIndicator] = useState<IndicatorGeometry | null>(null)

  const activeIndex = options.findIndex((option) => option.value === value)
  const layoutSignature = `${activeIndex}:${variant}:${options.map((option) => option.label).join('\u0000')}`

  useLayoutEffect(() => {
    const measure = () => {
      if (activeIndex < 0 || layoutSignature.length === 0) {
        setIndicator(null)
        return
      }
      const button = buttonRefs.current[activeIndex]
      if (!button || button.offsetWidth === 0) {
        setIndicator(null)
        return
      }
      setIndicator({
        left: button.offsetLeft,
        top: button.offsetTop,
        width: button.offsetWidth,
        height: button.offsetHeight,
      })
    }

    measure()

    let cancelled = false
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) {
          measure()
        }
      })
    }

    if (typeof ResizeObserver === 'undefined' || !containerRef.current) {
      return () => {
        cancelled = true
      }
    }

    const observer = new ResizeObserver(measure)
    observer.observe(containerRef.current)
    return () => {
      cancelled = true
      observer.disconnect()
    }
  }, [activeIndex, layoutSignature])

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (options.length === 0) {
      return
    }

    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') {
      nextIndex = (index + 1) % options.length
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + options.length) % options.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = options.length - 1
    }

    if (nextIndex === null) {
      return
    }

    event.preventDefault()
    const nextOption = options[nextIndex]
    if (nextOption) {
      onChange(nextOption.value)
      buttonRefs.current[nextIndex]?.focus()
    }
  }

  const isPills = variant === 'pills'
  const isCompact = variant === 'compact-segmented'

  const thumbClasses = isPills
    ? 'rounded-full bg-primary'
    : isCompact
      ? 'rounded-sm bg-primary-tint'
      : 'rounded-sm bg-surface-card pill-shadow'

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        'relative',
        isPills
          ? 'flex flex-wrap items-center gap-1.5'
          : cn(
              fullWidth ? 'grid w-full' : 'inline-grid',
              'border border-outline',
              isCompact ? 'rounded-sm bg-surface-card p-0.5' : 'rounded-md bg-surface-recessed p-1',
            ),
        className,
      )}
      style={
        isPills
          ? undefined
          : { gridTemplateColumns: `repeat(${Math.max(1, options.length)}, minmax(0, 1fr))` }
      }
    >
      {indicator ? (
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute top-0 left-0 z-0 transition-[transform,width,height] duration-[260ms] ease-tactile',
            thumbClasses,
          )}
          style={{
            transform: `translate3d(${indicator.left}px, ${indicator.top}px, 0)`,
            width: `${indicator.width}px`,
            height: `${indicator.height}px`,
          }}
        />
      ) : null}

      {options.map((option, index) => {
        const active = option.value === value
        const showStaticFallback = active && indicator === null

        return (
          <button
            key={option.value}
            ref={(element) => {
              buttonRefs.current[index] = element
            }}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={option.panelId}
            tabIndex={active || (activeIndex === -1 && index === 0) ? 0 : -1}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => handleKeyDown(index, event)}
            className={cn(
              'relative z-10 cursor-pointer font-label text-label-sm whitespace-nowrap transition-colors duration-tactile ease-tactile focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              isPills
                ? cn(
                    'rounded-full px-3 py-1',
                    active
                      ? cn('text-on-primary', showStaticFallback && 'bg-primary')
                      : 'bg-surface-recessed text-on-surface-muted hover:text-on-surface',
                  )
                : cn(
                    'rounded-sm',
                    isCompact ? 'px-2.5 py-1' : 'px-3.5 py-1.5',
                    active
                      ? isCompact
                        ? cn('text-on-primary-tint', showStaticFallback && 'bg-primary-tint')
                        : cn('text-on-surface', showStaticFallback && 'bg-surface-card pill-shadow')
                      : 'text-on-surface-muted hover:text-on-surface',
                  ),
            )}
          >
            <span>{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}
