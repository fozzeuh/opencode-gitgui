import { describe, expect, it } from "vitest"
import { formatCommitDateLabel } from "../gui/commit-date"

// Local-time construction keeps the calendar cases identical in any timezone.
const seconds = (date: Date): number => Math.floor(date.getTime() / 1000)
const at = (year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number =>
  seconds(new Date(year, month, day, hour, minute, second))
const NOW = new Date(2026, 11, 11, 12, 0, 0).getTime()
const ago = (ms: number): number => seconds(new Date(NOW - ms))

const MINUTE = 60_000
const HOUR = 60 * MINUTE

describe("formatCommitDateLabel", () => {
  it("shows recent commits as minutes and hours ago", () => {
    expect(formatCommitDateLabel(ago(30_000), NOW)).toBe("just now")
    expect(formatCommitDateLabel(ago(1 * MINUTE), NOW)).toBe("1m ago")
    expect(formatCommitDateLabel(ago(5 * MINUTE), NOW)).toBe("5m ago")
    expect(formatCommitDateLabel(ago(59 * MINUTE), NOW)).toBe("59m ago")
    expect(formatCommitDateLabel(ago(60 * MINUTE), NOW)).toBe("1h ago")
    expect(formatCommitDateLabel(ago(2 * HOUR + 30 * MINUTE), NOW)).toBe("2h ago")
    // 23h ago is still yesterday on the calendar, but the elapsed label wins.
    expect(formatCommitDateLabel(ago(23 * HOUR), NOW)).toBe("23h ago")
  })

  it("keeps minutes-ago across midnight instead of saying Yesterday", () => {
    const justAfterMidnight = new Date(2026, 11, 11, 0, 1, 0).getTime()
    expect(formatCommitDateLabel(at(2026, 11, 10, 23, 59, 0), justAfterMidnight)).toBe("2m ago")
  })

  it("shows Yesterday and 2-3 days ago for the previous calendar days", () => {
    expect(formatCommitDateLabel(at(2026, 11, 10, 11, 0, 0), NOW)).toBe("Yesterday")
    expect(formatCommitDateLabel(at(2026, 11, 10, 0, 30, 0), NOW)).toBe("Yesterday")
    expect(formatCommitDateLabel(at(2026, 11, 9, 13, 0, 0), NOW)).toBe("2 days ago")
    expect(formatCommitDateLabel(at(2026, 11, 8, 1, 0, 0), NOW)).toBe("3 days ago")
  })

  it("falls back to a plain date four or more calendar days ago", () => {
    expect(formatCommitDateLabel(at(2026, 11, 7, 12, 0, 0), NOW)).toBe("Dec 7, 2026")
    expect(formatCommitDateLabel(at(2025, 0, 3, 9, 30, 0), NOW)).toBe("Jan 3, 2025")
  })

  it("treats small future timestamps as clock skew and larger ones plainly", () => {
    expect(formatCommitDateLabel(ago(-30_000), NOW)).toBe("just now")
    expect(formatCommitDateLabel(at(2026, 11, 20, 12, 0, 0), NOW)).toBe("Dec 20, 2026")
  })

  it("returns an empty label for an invalid timestamp", () => {
    expect(formatCommitDateLabel(Number.NaN, NOW)).toBe("")
  })
})
