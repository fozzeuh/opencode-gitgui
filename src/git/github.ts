import { repositoryDirectory, runGit } from "./exec"

export type GitHubIssueStateFilter = "open" | "closed"
export type GitHubIssueSort = "created" | "updated" | "comments"

export interface GitHubRepoRef {
  readonly owner: string
  readonly repo: string
}

/** One issue label; `color` is a validated `#rrggbb` value. */
export interface GitHubIssueLabel {
  readonly name: string
  readonly color: string
}

export interface GitHubIssue {
  readonly number: number
  readonly title: string
  readonly url: string
  readonly author: string
  readonly labels: readonly GitHubIssueLabel[]
  /** Seconds since the epoch, like GitCommit timestamps. */
  readonly createdAt: number
  readonly updatedAt: number
  readonly comments: number
}

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/
const REPO_PATTERN = /^[A-Za-z0-9._-]{1,100}$/

/**
 * Parse a GitHub remote URL (`https://…`, `git@github.com:…`, `ssh://…`)
 * into its owner/repo, or null for anything else. The path must be exactly
 * `<owner>/<repo>` (an optional `.git` suffix is stripped).
 */
export function parseGitHubRemoteUrl(remote: string): GitHubRepoRef | null {
  const trimmed = remote.trim()
  if (!trimmed) return null

  let host: string
  let path: string
  const scpLike = /^[^@\s/:]+@([^:\s/]+):(\S+)$/.exec(trimmed)
  if (!trimmed.includes("://") && scpLike) {
    host = scpLike[1] ?? ""
    path = scpLike[2] ?? ""
  } else {
    try {
      const url = new URL(trimmed)
      if (!["http:", "https:", "ssh:", "git:"].includes(url.protocol)) return null
      host = url.hostname
      path = url.pathname
    } catch {
      return null
    }
  }

  if (host.toLowerCase() !== "github.com") return null
  const segments = path.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean)
  if (segments.length !== 2) return null
  const [owner = "", rawRepo = ""] = segments
  const repo = rawRepo.endsWith(".git") ? rawRepo.slice(0, -".git".length) : rawRepo
  if (!OWNER_PATTERN.test(owner) || !REPO_PATTERN.test(repo) || repo === "." || repo === "..") {
    return null
  }
  return { owner, repo }
}

/**
 * Resolve the repository's GitHub remote, preferring `upstream` over
 * `origin` (a fork's own issues are usually empty, while the upstream is
 * where issues and pull requests actually live), then any other GitHub
 * remote in name order. Returns null when no remote points at GitHub.
 */
export async function readGitHubRepo(
  directory: string,
  signal?: AbortSignal,
): Promise<GitHubRepoRef | null> {
  const cwd = repositoryDirectory(directory)
  const names = (await runGit(["remote"], cwd, signal))
    .split("\n")
    .map((name) => name.trim())
    .filter(Boolean)
  const others = names.filter((name) => name !== "upstream" && name !== "origin").sort()
  const ordered = ["upstream", "origin", ...others].filter((name) => names.includes(name))

  for (const name of ordered) {
    let url: string
    try {
      url = (await runGit(["remote", "get-url", name], cwd, signal)).trim()
    } catch (cause) {
      if (signal?.aborted) throw cause
      continue
    }
    const parsed = parseGitHubRemoteUrl(url)
    if (parsed) return parsed
  }
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

/**
 * Map a GitHub issues API payload to plugin issues. Pull requests (which
 * the issues endpoint also returns) and malformed entries are skipped
 * rather than failing the whole list.
 */
export function parseGitHubIssues(payload: unknown): GitHubIssue[] {
  if (!Array.isArray(payload)) {
    throw new Error("GitHub returned an invalid issues response.")
  }

  const issues: GitHubIssue[] = []
  for (const item of payload) {
    if (!isRecord(item) || "pull_request" in item) continue
    const { number, title, html_url: url, user, labels, created_at: created, updated_at: updated, comments } = item
    const createdAt = typeof created === "string" ? Date.parse(created) : Number.NaN
    const updatedAt = typeof updated === "string" ? Date.parse(updated) : Number.NaN
    if (
      typeof number !== "number" ||
      !Number.isInteger(number) ||
      number <= 0 ||
      typeof title !== "string" ||
      typeof url !== "string" ||
      !url.startsWith("https://github.com/") ||
      !isRecord(user) ||
      typeof user.login !== "string" ||
      !user.login ||
      !Number.isFinite(createdAt) ||
      !Number.isFinite(updatedAt)
    ) {
      continue
    }

    const parsedLabels: GitHubIssueLabel[] = []
    if (Array.isArray(labels)) {
      for (const label of labels) {
        // GitHub sends colours as bare 6-hex-digit strings; anything else
        // falls back to GitHub's neutral gray so API input is never passed
        // through to CSS unvalidated.
        const colorOf = (value: unknown): string =>
          typeof value === "string" && /^[0-9a-fA-F]{6}$/.test(value)
            ? `#${value.toLowerCase()}`
            : "#6e7681"
        if (typeof label === "string" && label) {
          parsedLabels.push({ name: label, color: "#6e7681" })
        } else if (isRecord(label) && typeof label.name === "string" && label.name) {
          parsedLabels.push({ name: label.name, color: colorOf(label.color) })
        }
      }
    }

    issues.push({
      number,
      title,
      url,
      author: user.login,
      labels: parsedLabels,
      createdAt: Math.floor(createdAt / 1000),
      updatedAt: Math.floor(updatedAt / 1000),
      comments:
        typeof comments === "number" && Number.isFinite(comments) && comments > 0
          ? Math.floor(comments)
          : 0,
    })
  }
  return issues
}

const REQUEST_TIMEOUT_MS = 10_000

/**
 * Fetch a repository's issues from the public GitHub API, on demand only.
 * Unauthenticated, so this covers public repositories; a private repository
 * surfaces as a "not found" error rather than prompting for credentials.
 */
export interface GitHubIssueCounts {
  readonly open: number | null
  readonly closed: number | null
}

async function fetchGitHubJson(
  url: string,
  repo: GitHubRepoRef,
  signal?: AbortSignal,
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  const onAbort = () => controller.abort()
  signal?.addEventListener("abort", onAbort, { once: true })

  let response: Response
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "opencode-git-graph-gui",
      },
      signal: controller.signal,
    })
  } catch (cause) {
    if (signal?.aborted) throw cause
    throw new Error(`GitHub request failed: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    })
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", onAbort)
  }

  if (!response.ok) {
    if (response.status === 404) {
      throw new Error(
        `GitHub repository ${repo.owner}/${repo.repo} was not found (private repositories are not accessible without sign-in).`,
      )
    }
    if (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0") {
      throw new Error("GitHub API rate limit exceeded; try again later.")
    }
    throw new Error(`GitHub API request failed (HTTP ${response.status}).`)
  }

  try {
    return await response.json()
  } catch {
    throw new Error("GitHub returned an invalid issues response.")
  }
}

/**
 * Exact open/closed issue totals from the search API's `total_count`. The
 * issues list endpoint cannot provide them (it is paginated, and the
 * repository's `open_issues_count` includes pull requests). A failed count
 * lookup degrades to null instead of failing the list beside it.
 */
async function readIssueCounts(
  repo: GitHubRepoRef,
  signal?: AbortSignal,
): Promise<GitHubIssueCounts> {
  const countOf = async (state: GitHubIssueStateFilter): Promise<number | null> => {
    try {
      const query = new URLSearchParams({
        q: `repo:${repo.owner}/${repo.repo} type:issue state:${state}`,
        per_page: "1",
      })
      const payload = await fetchGitHubJson(
        `https://api.github.com/search/issues?${query}`,
        repo,
        signal,
      )
      if (isRecord(payload) && typeof payload.total_count === "number" && Number.isFinite(payload.total_count)) {
        return Math.max(0, Math.floor(payload.total_count))
      }
      return null
    } catch (cause) {
      if (signal?.aborted) throw cause
      return null
    }
  }
  const [open, closed] = await Promise.all([countOf("open"), countOf("closed")])
  return { open, closed }
}

export async function readIssues(
  directory: string,
  state: GitHubIssueStateFilter,
  sort: GitHubIssueSort,
  signal?: AbortSignal,
): Promise<{ repo: GitHubRepoRef | null; issues: GitHubIssue[]; counts: GitHubIssueCounts }> {
  const repo = await readGitHubRepo(directory, signal)
  if (!repo) return { repo: null, issues: [], counts: { open: null, closed: null } }

  const query = new URLSearchParams({
    state,
    sort,
    direction: "desc",
    per_page: "100",
  })
  const payload = await fetchGitHubJson(
    `https://api.github.com/repos/${repo.owner}/${repo.repo}/issues?${query}`,
    repo,
    signal,
  )
  const issues = parseGitHubIssues(payload)
  const counts = await readIssueCounts(repo, signal)
  return { repo, issues, counts }
}
