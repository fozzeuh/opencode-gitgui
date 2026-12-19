/** Fallback matching GitHub's neutral label gray. */
const FALLBACK_COLOR = "#6e7681"
/** GitHub's own near-black ink for light label backgrounds. */
const DARK_TEXT = "#0d1117"
const LIGHT_TEXT = "#ffffff"

export interface IssueLabelColors {
  /** Pill background, a validated `#rrggbb` colour. */
  readonly background: string
  /** Pill text: black or white — whichever contrasts more, as GitHub chooses. */
  readonly text: string
}

function relativeLuminance(r: number, g: number, b: number): number {
  const channel = (value: number): number => {
    const scaled = value / 255
    return scaled <= 0.04045 ? scaled / 12.92 : Math.pow((scaled + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/**
 * Colours for an issue label pill in GitHub's label colour, with black or
 * white text — whichever contrasts more against the colour, as GitHub
 * itself chooses. Anything that is not a `#rrggbb` colour (the server only
 * ever sends validated hex, but stay defensive) falls back to gray.
 */
export function issueLabelColors(color: string): IssueLabelColors {
  const match = /^#([0-9a-fA-F]{6})$/.exec(color.trim())
  const background = match ? `#${(match[1] ?? "").toLowerCase()}` : FALLBACK_COLOR
  const hex = background.slice(1)
  const luminance = relativeLuminance(
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  )
  // WCAG contrast ratios against black (L = 0) and white (L = 1) text.
  const contrastOnBlack = (luminance + 0.05) / 0.05
  const contrastOnWhite = 1.05 / (luminance + 0.05)
  return { background, text: contrastOnBlack >= contrastOnWhite ? DARK_TEXT : LIGHT_TEXT }
}
