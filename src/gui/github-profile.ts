// GitHub's noreply commit addresses embed the account username:
// `123456+ada@users.noreply.github.com` (current) or
// `ada@users.noreply.github.com` (legacy). Those are the only commit emails
// that map to a GitHub profile with certainty — a personal address such as
// `ada@example.com` reveals nothing about where (or whether) its owner has
// an account, and guessing from the display name could link to a stranger.
const NOREPLY_PATTERN =
  /^(\d+\+)?([A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38})@users\.noreply\.github\.com$/i

/** The GitHub profile URL for a commit email, or null when it cannot be derived. */
export function gitHubProfileUrl(email: string): string | null {
  const match = NOREPLY_PATTERN.exec(email.trim())
  const prefix = match?.[1]
  const username = match?.[2]
  if (!username) return null
  // A bare number before the domain is a user ID, not a username.
  if (!prefix && /^\d+$/.test(username)) return null
  return `https://github.com/${username}`
}
