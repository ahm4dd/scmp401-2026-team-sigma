const ISO_DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/u

export function getDefaultUtcMonthRange(): { readonly fromDate: string; readonly toDate: string } {
  const now = new Date()
  const year = now.getUTCFullYear()
  const month = String(now.getUTCMonth() + 1).padStart(2, '0')
  const day = String(now.getUTCDate()).padStart(2, '0')
  return {
    fromDate: `${year}-${month}-01`,
    toDate: `${year}-${month}-${day}`,
  }
}

export function isValidUtcDateInput(dateInput: string): boolean {
  if (!ISO_DATE_ONLY_REGEX.test(dateInput)) {
    return false
  }
  const parsed = Date.parse(`${dateInput}T00:00:00.000Z`)
  return !Number.isNaN(parsed)
}

export function toUtcStartIso(dateInput: string): string | undefined {
  return isValidUtcDateInput(dateInput) ? `${dateInput}T00:00:00.000Z` : undefined
}

export function toUtcEndIso(dateInput: string): string | undefined {
  return isValidUtcDateInput(dateInput) ? `${dateInput}T23:59:59.999Z` : undefined
}

export function formatUtcTimestamp(isoString: string): string {
  const parsed = new Date(isoString)
  if (Number.isNaN(parsed.getTime())) {
    return isoString
  }
  const year = parsed.getUTCFullYear()
  const month = String(parsed.getUTCMonth() + 1).padStart(2, '0')
  const day = String(parsed.getUTCDate()).padStart(2, '0')
  const hours = String(parsed.getUTCHours()).padStart(2, '0')
  const minutes = String(parsed.getUTCMinutes()).padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes} UTC`
}

export function formatUtcDateTimeSeconds(isoString: string): string {
  const parsed = new Date(isoString)
  if (Number.isNaN(parsed.getTime())) {
    return isoString
  }
  const year = parsed.getUTCFullYear()
  const month = String(parsed.getUTCMonth() + 1).padStart(2, '0')
  const day = String(parsed.getUTCDate()).padStart(2, '0')
  const hours = String(parsed.getUTCHours()).padStart(2, '0')
  const minutes = String(parsed.getUTCMinutes()).padStart(2, '0')
  const seconds = String(parsed.getUTCSeconds()).padStart(2, '0')
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}Z`
}

export function truncateId(value: string): string {
  return value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
}
