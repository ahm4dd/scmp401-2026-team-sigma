/**
 * Returns the inclusive start and exclusive end timestamps of the UTC calendar day
 * containing `now`, plus its `YYYY-MM-DD` UTC date string (frozen policy #5).
 */
export function getUtcDayBounds(now: Date): {
  readonly utcDayStart: Date
  readonly utcDayEnd: Date
  readonly utcDateString: string
} {
  const year = now.getUTCFullYear()
  const month = now.getUTCMonth()
  const day = now.getUTCDate()

  const utcDayStart = new Date(Date.UTC(year, month, day, 0, 0, 0, 0))
  const utcDayEnd = new Date(Date.UTC(year, month, day + 1, 0, 0, 0, 0))
  const utcDateString = utcDayStart.toISOString().slice(0, 10)

  return { utcDayStart, utcDayEnd, utcDateString }
}
