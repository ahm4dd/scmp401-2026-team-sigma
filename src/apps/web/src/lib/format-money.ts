const DECIMAL_STRING = /^(-?)(\d+)(?:\.(\d+))?$/u
const CENTS_PER_DOLLAR = 100n
const SCALE_4DP = 10_000n

function shouldRoundHalfEvenUp(units: bigint, remainder: string): boolean {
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
  return units % 2n !== 0n
}

function parseScaled4dp(decimalString: string): bigint {
  const match = DECIMAL_STRING.exec(decimalString.trim())
  if (!match) {
    throw new RangeError('Invalid decimal money string.')
  }

  const isNegative = match[1] === '-'
  const rawWhole = match[2] ?? '0'
  const rawFraction = match[3] ?? ''

  const fourDigits = rawFraction.slice(0, 4).padEnd(4, '0')
  const remainder = rawFraction.slice(4)

  let scaled = BigInt(`${rawWhole}${fourDigits}`)
  if (shouldRoundHalfEvenUp(scaled, remainder)) {
    scaled += 1n
  }

  return isNegative && scaled > 0n ? -scaled : scaled
}

function formatScaled4dp(scaled: bigint): string {
  const isNegative = scaled < 0n
  const abs = isNegative ? -scaled : scaled
  const whole = (abs / SCALE_4DP).toString()
  const fraction = (abs % SCALE_4DP).toString().padStart(4, '0')
  return `${isNegative ? '-' : ''}${whole}.${fraction}`
}

/**
 * Returns true if the input matches a signed or unsigned base-10 decimal string.
 */
export function isDecimalMoneyString(value: string): boolean {
  return DECIMAL_STRING.test(value.trim())
}

/**
 * Compares two USD decimal strings at exact 4-decimal-place scale (10_000n) using pure BigInt
 * arithmetic (DR-1, ADR 0006, Rule 04). Never converts to floating-point numbers.
 */
export function compareUsdAmounts(a: string, b: string): -1 | 0 | 1 {
  const left = parseScaled4dp(a)
  const right = parseScaled4dp(b)
  if (left < right) {
    return -1
  }
  if (left > right) {
    return 1
  }
  return 0
}

/**
 * Sums USD decimal strings using exact 4-decimal-place BigInt arithmetic, returning a canonical
 * 4-dp string (e.g., "1250.0000").
 */
export function sumUsdAmounts(amounts: readonly string[]): string {
  let total = 0n
  for (const amount of amounts) {
    total += parseScaled4dp(amount)
  }
  return formatScaled4dp(total)
}

/**
 * Subtracts USD decimal string `b` from `a` at exact 4-decimal-place scale.
 * Intended strictly for non-optimistic client preview calculations (never ledger state mutation).
 */
export function subtractUsdAmounts(a: string, b: string): string {
  return formatScaled4dp(parseScaled4dp(a) - parseScaled4dp(b))
}

/**
 * Returns the non-negative absolute value of a USD decimal string formatted to 4 decimal places.
 */
export function absUsdAmount(decimalString: string): string {
  const scaled = parseScaled4dp(decimalString)
  return formatScaled4dp(scaled < 0n ? -scaled : scaled)
}

/**
 * Formats an exact API decimal rate string (e.g., "0.0250") as a percentage string ("2.50%")
 * using pure BigInt arithmetic without floating-point conversion.
 */
export function formatInterestRatePercent(rateDecimalString: string): string {
  if (!isDecimalMoneyString(rateDecimalString)) {
    return rateDecimalString
  }
  const scaled = parseScaled4dp(rateDecimalString)
  const isNegative = scaled < 0n
  const abs = isNegative ? -scaled : scaled
  const whole = (abs / CENTS_PER_DOLLAR).toString()
  const fraction = (abs % CENTS_PER_DOLLAR).toString().padStart(2, '0')
  return `${isNegative && abs > 0n ? '-' : ''}${whole}.${fraction}%`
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
