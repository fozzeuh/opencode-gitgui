const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

/** Calendar days from `date` back to `now` (0 = today, 1 = yesterday), DST-safe. */
function calendarDayDiff(date: Date, now: Date): number {
  return Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS)
}

function plainDate(date: Date): string {
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`
}

/**
 * Compact label for a commit's author timestamp (`timestamp` is in seconds,
 * as returned by Git).
 *
 * Recent commits are relative: "just now", then minutes and hours for the
 * first 24 hours, then "Yesterday" and "2 days ago" / "3 days ago" for the
 * previous calendar days. Anything older — and anything dated in the future
 * beyond a small clock skew — falls back to a plain date such as
 * "Dec 7, 2026". The full exact date/time stays available in the detail card.
 */
export function formatCommitDateLabel(timestamp: number, now: number = Date.now()): string {
  if (!Number.isFinite(timestamp) || !Number.isFinite(now)) return ""

  const date = new Date(timestamp * 1000)
  const current = new Date(now)
  const elapsed = now - timestamp * 1000

  // Small future timestamps are clock skew (rebases, other machines); a date
  // further ahead is not "recent", so show it plainly instead.
  if (elapsed < 0) return elapsed > -MINUTE_MS ? "just now" : plainDate(date)
  if (elapsed < MINUTE_MS) return "just now"
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)}m ago`
  if (elapsed < DAY_MS) return `${Math.floor(elapsed / HOUR_MS)}h ago`

  const days = calendarDayDiff(date, current)
  if (days === 1) return "Yesterday"
  if (days === 2 || days === 3) return `${days} days ago`
  return plainDate(date)
}
