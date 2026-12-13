import { cn } from '@workspace/ui'

import { formatUsdAmount } from '@/lib/format-money.js'

export interface MoneyTextProps {
  /** Exact API decimal string (e.g. "1250.0000" or "-200.0000"). Never a JS number. */
  readonly amount: string
  readonly prefix?: string
  readonly suffix?: string
  readonly className?: string
}

/**
 * Non-animated inline tabular USD amount renderer backed by pure BigInt formatting (DR-1, Rule 04).
 */
export function MoneyText({ amount, prefix = '', suffix = '', className }: MoneyTextProps) {
  const formatted = `${prefix}${formatUsdAmount(amount)}${suffix}`
  return <span className={cn('font-mono-tabular tabular-nums', className)}>{formatted}</span>
}
