const DECIMAL_STRING = /^(-?)(\d+)(?:\.(\d+))?$/u

/**
 * Formats an exact API decimal string (e.g., "1250.0000" or "-200.0000") for USD display
 * without converting to a floating-point number (DR-1, Rule 04).
 */
export function formatUsdAmount(decimalString: string): string {
  const match = DECIMAL_STRING.exec(decimalString.trim())
  if (!match) {
    return decimalString
  }

  const sign = match[1] === '-' ? '-' : ''
  const whole = (match[2] ?? '0').replaceAll(/\B(?=(\d{3})+(?!\d))/gu, ',')
  const fraction = (match[3] ?? '00').slice(0, 2).padEnd(2, '0')
  return `${sign}$${whole}.${fraction}`
}
