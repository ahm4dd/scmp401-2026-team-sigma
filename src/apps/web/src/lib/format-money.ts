const DECIMAL_STRING = /^(-?)(\d+)(?:\.(\d+))?$/u
const CENTS_PER_DOLLAR = 100n

function shouldRoundHalfEvenUp(cents: bigint, remainder: string): boolean {
  const firstDropped = remainder[0]
  if (firstDropped === undefined || firstDropped < '5') {
    return false
  }
  if (firstDropped > '5') {
    return true
  }
  if (/[1-9]/u.test(remainder.slice(1))) {
    return true
  }
  return cents % 2n !== 0n
}

/**
 * Formats an exact API decimal string (e.g., "1250.0000" or "-200.0000") for USD display
 * using pure string + BigInt arithmetic with half-even (banker's) rounding to 2 decimal
 * places (DR-1, ADR 0006, Rule 04). Never converts to floating-point numbers and never
 * emits "-$0.00". Returns malformed inputs unchanged.
 */
export function formatUsdAmount(decimalString: string): string {
  const match = DECIMAL_STRING.exec(decimalString.trim())
  if (!match) {
    return decimalString
  }

  const isNegative = match[1] === '-'
  const rawWhole = match[2] ?? '0'
  const rawFraction = match[3] ?? ''

  const centDigits = rawFraction.slice(0, 2).padEnd(2, '0')
  const remainder = rawFraction.slice(2)

  let cents = BigInt(`${rawWhole}${centDigits}`)
  if (shouldRoundHalfEvenUp(cents, remainder)) {
    cents += 1n
  }

  const sign = isNegative && cents > 0n ? '-' : ''
  const whole = (cents / CENTS_PER_DOLLAR).toString().replaceAll(/\B(?=(\d{3})+(?!\d))/gu, ',')
  const fraction = (cents % CENTS_PER_DOLLAR).toString().padStart(2, '0')
  return `${sign}$${whole}.${fraction}`
}
