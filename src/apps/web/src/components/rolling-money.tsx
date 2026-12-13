import { cn } from '@workspace/ui'
import { useState } from 'react'

import { compareUsdAmounts, formatUsdAmount, isDecimalMoneyString } from '@/lib/format-money.js'

export interface RollingMoneyProps {
  /** Exact API decimal string (e.g., "1250.0000"). Never a floating-point number (DR-1). */
  readonly amount: string
  readonly prefix?: string
  readonly suffix?: string
  readonly className?: string
}

interface RollState {
  readonly current: string
  readonly direction: 1 | -1
  readonly revision: number
}

/**
 * Zero-float odometer port of `RollingNumber`.
 * Formats via `formatUsdAmount`, determines roll direction via pure BigInt `compareUsdAmounts`,
 * and exposes an accessible `.sr-only` readout paired with an `aria-hidden="true"` visual digit
 * track (WCAG / ARIA 1.2 compliant — avoids prohibited `aria-label` on generic `<span>`).
 */
export function RollingMoney({ amount, prefix = '', suffix = '', className }: RollingMoneyProps) {
  const [rollState, setRollState] = useState<RollState>(() => ({
    current: amount,
    direction: 1,
    revision: 0,
  }))

  if (rollState.current !== amount) {
    let nextDirection: 1 | -1 = rollState.direction
    if (isDecimalMoneyString(rollState.current) && isDecimalMoneyString(amount)) {
      const comparison = compareUsdAmounts(rollState.current, amount)
      if (comparison !== 0) {
        nextDirection = comparison < 0 ? 1 : -1
      }
    }
    setRollState({
      current: amount,
      direction: nextDirection,
      revision: rollState.revision + 1,
    })
  }

  const formatted = `${prefix}${formatUsdAmount(amount)}${suffix}`
  const chars = [...formatted]
  const totalLength = chars.length
  const animationClass =
    rollState.revision === 0
      ? ''
      : rollState.direction > 0
        ? 'animate-digit-roll-up'
        : 'animate-digit-roll-down'

  return (
    <span className={cn('inline-flex items-baseline font-mono-tabular tabular-nums', className)}>
      <span className="sr-only">{formatted}</span>
      <span aria-hidden="true" className="inline-flex items-baseline">
        {chars.map((char, index) => {
          const rightIndex = totalLength - 1 - index
          const isDigit = char >= '0' && char <= '9'

          if (!isDigit) {
            return <span key={`sep-${rightIndex}-${char}`}>{char}</span>
          }

          return (
            <span
              key={`slot-${rightIndex}`}
              className="relative inline-flex h-[1.15em] w-[1ch] justify-center overflow-hidden leading-[1.15em] align-baseline"
            >
              <span
                key={`${char}-${rollState.revision}`}
                className={cn('inline-flex items-center justify-center', animationClass)}
              >
                {char}
              </span>
            </span>
          )
        })}
      </span>
    </span>
  )
}
