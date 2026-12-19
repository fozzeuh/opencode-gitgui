import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  parseGitHubIssues,
  parseGitHubRemoteUrl,
  readGitHubRepo,
  readIssues,
} from "../git/github"

const env = {
  ...process.env,
  GIT_AUTHOR_NAME: "Git Graph Test",
  GIT_AUTHOR_EMAIL: "git-graph@example.invalid",
  GIT_COMMITTER_NAME: "Git Graph Test",
  GIT_COMMITTER_EMAIL: "git-graph@example.invalid",
}

const git = (cwd: string, args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "ignore", env })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("GitHub remote URL parsing", () => {
  it("accepts https, ssh, and scp-like GitHub URLs", () => {
    const expected = { owner: "fozzeuh", repo: "opencode-gitgui" }
    expect(parseGitHubRemoteUrl("https://github.com/fozzeuh/opencode-gitgui.git")).toEqual(expected)
    expect(parseGitHubRemoteUrl("https://github.com/fozzeuh/opencode-gitgui")).toEqual(expected)
    expect(parseGitHubRemoteUrl("git@github.com:fozzeuh/opencode-gitgui.git")).toEqual(expected)
    expect(parseGitHubRemoteUrl("ssh://git@github.com/fozzeuh/opencode-gitgui.git")).toEqual(expected)
    expect(parseGitHubRemoteUrl("git://github.com/fozzeuh/opencode-gitgui/")).toEqual(expected)
  })

  it("rejects other hosts and malformed paths", () => {
    expect(parseGitHubRemoteUrl("https://example.com/fozzeuh/opencode-gitgui.git")).toBeNull()
    expect(parseGitHubRemoteUrl("https://github.com/fozzeuh")).toBeNull()
    expect(parseGitHubRemoteUrl("https://github.com/fozzeuh/opencode-gitgui/issues")).toBeNull()
    expect(parseGitHubRemoteUrl("https://github.com/-bad/repo")).toBeNull()
    expect(parseGitHubRemoteUrl("not a url")).toBeNull()
    expect(parseGitHubRemoteUrl("")).toBeNull()
  })
})

describe("GitHub issues parsing", () => {
  it("maps issues, skips pull requests, and drops malformed entries", () => {
    const payload = [
      {
        number: 7,
        title: "Something is broken",
        html_url: "https://github.com/fozzeuh/opencode-gitgui/issues/7",
        user: { login: "ada" },
        labels: [{ name: "bug", color: "d73a4a" }, "ui", { name: "broken", color: "not-a-color" }],
        created_at: "2026-12-01T10:00:00Z",
        updated_at: "2026-12-02T11:30:00Z",
        comments: 3,
      },
      {
        number: 8,
        title: "A pull request, also listed as an issue",
        html_url: "https://github.com/fozzeuh/opencode-gitgui/pull/8",
        pull_request: {},
        user: { login: "ada" },
        labels: [],
        created_at: "2026-12-01T10:00:00Z",
        updated_at: "2026-12-01T10:00:00Z",
        comments: 0,
      },
      { number: "not-a-number", title: "Malformed" },
    ]

    expect(parseGitHubIssues(payload)).toEqual([
      {
        number: 7,
        title: "Something is broken",
        url: "https://github.com/fozzeuh/opencode-gitgui/issues/7",
        author: "ada",
        labels: [
          { name: "bug", color: "#d73a4a" },
          { name: "ui", color: "#6e7681" },
          { name: "broken", color: "#6e7681" },
        ],
        createdAt: Math.floor(Date.parse("2026-12-01T10:00:00Z") / 1000),
        updatedAt: Math.floor(Date.parse("2026-12-02T11:30:00Z") / 1000),
        comments: 3,
      },
    ])
    expect(() => parseGitHubIssues({ message: "nope" })).toThrow("invalid issues response")
  })
})

describe("GitHub repository detection and fetching", () => {
  it("prefers the upstream remote over origin", async () => {
    const directory = mkdtempSync(join(tmpdir(), "git-graph-github-"))
    try {
      git(directory, ["init", "-b", "main"])
      git(directory, ["remote", "add", "origin", "https://github.com/Afnankabiro/opencode-gitgui.git"])
      git(directory, ["remote", "add", "upstream", "git@github.com:fozzeuh/opencode-gitgui.git"])

      await expect(readGitHubRepo(directory)).resolves.toEqual({
        owner: "fozzeuh",
        repo: "opencode-gitgui",
      })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("returns no repository when no remote points at GitHub", async () => {
    const directory = mkdtempSync(join(tmpdir(), "git-graph-github-none-"))
    try {
      git(directory, ["init", "-b", "main"])
      git(directory, ["remote", "add", "origin", "https://example.com/foo/bar.git"])

      await expect(readGitHubRepo(directory)).resolves.toBeNull()
      await expect(readIssues(directory, "open", "created")).resolves.toEqual({
        repo: null,
        issues: [],
        counts: { open: null, closed: null },
      })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("fetches and maps issues through the GitHub API", async () => {
    const directory = mkdtempSync(join(tmpdir(), "git-graph-github-fetch-"))
    const seenUrls: string[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        seenUrls.push(String(url))
        if (String(url).includes("/search/issues")) {
          const total = String(url).includes("state%3Aopen") ? 12 : 34
          return new Response(JSON.stringify({ total_count: total }), { status: 200 })
        }
        return new Response(
          JSON.stringify([
            {
              number: 1,
              title: "First issue",
              html_url: "https://github.com/foo/bar/issues/1",
              user: { login: "ada" },
              labels: [],
              created_at: "2026-12-01T10:00:00Z",
              updated_at: "2026-12-01T10:00:00Z",
              comments: 0,
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        )
      }),
    )

    try {
      git(directory, ["init", "-b", "main"])
      git(directory, ["remote", "add", "origin", "https://github.com/foo/bar.git"])

      const result = await readIssues(directory, "closed", "comments")
      expect(result.repo).toEqual({ owner: "foo", repo: "bar" })
      expect(result.issues).toHaveLength(1)
      expect(result.counts).toEqual({ open: 12, closed: 34 })
      expect(seenUrls[0]).toContain("/repos/foo/bar/issues?")
      expect(seenUrls[0]).toContain("state=closed")
      expect(seenUrls[0]).toContain("sort=comments")
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("reports GitHub rate limiting distinctly", async () => {
    const directory = mkdtempSync(join(tmpdir(), "git-graph-github-limit-"))
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } })),
    )

    try {
      git(directory, ["init", "-b", "main"])
      git(directory, ["remote", "add", "origin", "https://github.com/foo/bar.git"])

      await expect(readIssues(directory, "open", "created")).rejects.toThrow("rate limit")
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
