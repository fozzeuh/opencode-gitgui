import { existsSync } from "node:fs"
import { join } from "node:path"
import {
  commitHash,
  NETWORK_TIMEOUT_MS,
  repositoryDirectory,
  runGit,
  validBranchName,
} from "./exec"

export type GitOperation = "merge" | "cherry-pick" | "revert" | "rebase"
export type ResetMode = "soft" | "mixed" | "hard"
/** Operations this plugin starts, and can therefore abort or continue. */
export type ControllableOperation = "cherry-pick" | "revert"
export type OperationAction = "abort" | "continue"

export interface GitStatus {
  /** True when no staged, unstaged, untracked, or conflicted entry exists. */
  readonly clean: boolean
  /** Checked-out branch, or null in detached HEAD state. */
  readonly branch: string | null
  readonly head: string | null
  readonly staged: number
  readonly unstaged: number
  readonly untracked: number
  readonly conflicted: number
  /** A multi-step operation left in progress, for example after a conflict. */
  readonly inProgress: GitOperation | null
  /** Working-tree files, capped (see MAX_STATUS_FILES); counts above stay exact. */
  readonly files: readonly GitStatusFile[]
}

/** One `git status --porcelain=v1` entry, as two single-letter codes. */
export interface GitStatusFile {
  readonly path: string
  /** Original path for rename/copy entries, otherwise null. */
  readonly previousPath: string | null
  /** Index (staged) code such as `M`/`A`/`R`, or "" when nothing is staged. */
  readonly indexStatus: string
  /** Worktree (unstaged) code, or "" when the worktree matches the index. */
  readonly worktreeStatus: string
}

const MAX_STATUS_FILES = 500

interface StatusCounts {
  readonly staged: number
  readonly unstaged: number
  readonly untracked: number
  readonly conflicted: number
}

function isUnmerged(x: string, y: string): boolean {
  return x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")
}

/**
 * Parse `git status --porcelain=v1 -z` entries. Each record starts with a
 * two-letter XY code (index, then worktree; a space becomes ""); rename and
 * copy records are followed by the original path as the next NUL token.
 */
export function parseGitStatusFiles(output: string): GitStatusFile[] {
  const tokens = output.split("\0")
  const files: GitStatusFile[] = []

  for (let index = 0; index < tokens.length; index += 1) {
    const entry = tokens[index]
    if (!entry || entry.length < 3) continue

    const x = entry[0] ?? " "
    const y = entry[1] ?? " "
    if (x === "!" && y === "!") continue

    const path = entry.slice(3)
    // Rename/copy records carry the original path as the next NUL token.
    let previousPath: string | null = null
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      previousPath = tokens[index + 1] ?? null
      index += 1
    }

    files.push({
      path,
      previousPath,
      indexStatus: x === " " ? "" : x,
      worktreeStatus: y === " " ? "" : y,
    })
  }

  return files
}

/** Count `git status --porcelain=v1 -z` entries by staged/unstaged kind. */
export function parseGitStatus(output: string): StatusCounts {
  let staged = 0
  let unstaged = 0
  let untracked = 0
  let conflicted = 0

  for (const file of parseGitStatusFiles(output)) {
    if (file.indexStatus === "?" && file.worktreeStatus === "?") {
      untracked += 1
      continue
    }
    if (isUnmerged(file.indexStatus, file.worktreeStatus)) {
      conflicted += 1
      continue
    }
    if (file.indexStatus !== "") staged += 1
    if (file.worktreeStatus !== "") unstaged += 1
  }

  return { staged, unstaged, untracked, conflicted }
}

function operationInProgress(gitDirectory: string): GitOperation | null {
  if (existsSync(join(gitDirectory, "MERGE_HEAD"))) return "merge"
  if (existsSync(join(gitDirectory, "CHERRY_PICK_HEAD"))) return "cherry-pick"
  if (existsSync(join(gitDirectory, "REVERT_HEAD"))) return "revert"
  if (
    existsSync(join(gitDirectory, "rebase-merge")) ||
    existsSync(join(gitDirectory, "rebase-apply"))
  ) {
    return "rebase"
  }
  return null
}

async function currentBranch(cwd: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const name = (await runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd, signal)).trim()
    return name || null
  } catch (cause) {
    if (signal?.aborted) throw cause
    return null
  }
}

async function currentHead(cwd: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const hash = (await runGit(["rev-parse", "--verify", "HEAD"], cwd, signal)).trim()
    return /^[0-9a-f]{40,64}$/i.test(hash) ? hash : null
  } catch (cause) {
    if (signal?.aborted) throw cause
    return null
  }
}

/** Read the working tree state, including any operation left in progress. */
export async function readStatus(
  directory: string,
  signal?: AbortSignal,
): Promise<GitStatus> {
  const cwd = repositoryDirectory(directory)
  const [output, branch, head, gitDirectory] = await Promise.all([
    runGit(["status", "--porcelain=v1", "-z", "--untracked-files=normal"], cwd, signal),
    currentBranch(cwd, signal),
    currentHead(cwd, signal),
    runGit(["rev-parse", "--absolute-git-dir"], cwd, signal).then((value) => value.trim()),
  ])
  const counts = parseGitStatus(output)
  return {
    clean:
      counts.staged === 0 &&
      counts.unstaged === 0 &&
      counts.untracked === 0 &&
      counts.conflicted === 0,
    branch,
    head,
    ...counts,
    inProgress: operationInProgress(gitDirectory),
    files: parseGitStatusFiles(output).slice(0, MAX_STATUS_FILES),
  }
}

export async function readRemotes(
  directory: string,
  signal?: AbortSignal,
): Promise<{ remotes: string[] }> {
  const cwd = repositoryDirectory(directory)
  const output = await runGit(["remote"], cwd, signal)
  return { remotes: output.split("\n").map((name) => name.trim()).filter(Boolean) }
}

/**
 * Check out an existing local branch. The branch must resolve to
 * `refs/heads/<name>`; remote names and revision expressions are refused.
 */
export async function checkoutBranch(
  directory: string,
  branch: string,
  signal?: AbortSignal,
): Promise<void> {
  const cwd = repositoryDirectory(directory)
  const name = validBranchName(branch)
  await runGit(["rev-parse", "--verify", "--quiet", `refs/heads/${name}^{commit}`], cwd, signal)
  await runGit(["checkout", name], cwd, signal)
}

/** Check out a commit in detached HEAD state. */
export async function checkoutCommit(
  directory: string,
  hash: string,
  signal?: AbortSignal,
): Promise<void> {
  const cwd = repositoryDirectory(directory)
  await runGit(["checkout", "--detach", commitHash(hash)], cwd, signal)
}

export async function cherryPick(
  directory: string,
  hash: string,
  signal?: AbortSignal,
): Promise<void> {
  const cwd = repositoryDirectory(directory)
  await runGit(["cherry-pick", commitHash(hash)], cwd, signal)
}

export async function revert(
  directory: string,
  hash: string,
  signal?: AbortSignal,
): Promise<void> {
  const cwd = repositoryDirectory(directory)
  await runGit(["revert", "--no-edit", commitHash(hash)], cwd, signal)
}

/**
 * Abort or continue a cherry-pick or revert left in progress after a conflict.
 * Merge and rebase are refused: this plugin never starts them, so it does not
 * own their recovery. `--no-edit` keeps the continue path from opening an
 * editor that a GUI-spawned process could never close.
 */
export async function controlOperation(
  directory: string,
  operation: ControllableOperation,
  action: OperationAction,
  signal?: AbortSignal,
): Promise<void> {
  if (!CONTROLLABLE_OPERATIONS.includes(operation)) {
    throw new Error("The in-progress operation is not supported.")
  }
  if (!OPERATION_ACTIONS.includes(action)) {
    throw new Error("The operation action is invalid.")
  }
  const cwd = repositoryDirectory(directory)
  const args = [operation, action === "abort" ? "--abort" : "--continue"]
  if (action === "continue") args.push("--no-edit")
  await runGit(args, cwd, signal)
}

const RESET_MODES: readonly ResetMode[] = ["soft", "mixed", "hard"]
const CONTROLLABLE_OPERATIONS: readonly ControllableOperation[] = ["cherry-pick", "revert"]
const OPERATION_ACTIONS: readonly OperationAction[] = ["abort", "continue"]

export async function reset(
  directory: string,
  hash: string,
  mode: ResetMode,
  signal?: AbortSignal,
): Promise<void> {
  if (!RESET_MODES.includes(mode)) {
    throw new Error("The reset mode is invalid.")
  }
  const cwd = repositoryDirectory(directory)
  await runGit(["reset", `--${mode}`, commitHash(hash)], cwd, signal)
}

/**
 * Push a local branch to a configured remote. The remote must appear in
 * `git remote`, and the source and destination are always explicit refs, so
 * the GUI cannot inject a refspec or an option.
 */
export async function push(
  directory: string,
  remote: string,
  branch: string,
  signal?: AbortSignal,
): Promise<void> {
  const cwd = repositoryDirectory(directory)
  const remoteName = remote.trim()
  const branchName = validBranchName(branch)
  if (!remoteName || remoteName.length > 1024 || /[\0\r\n]/.test(remoteName)) {
    throw new Error("The remote name is invalid.")
  }
  const { remotes } = await readRemotes(directory, signal)
  if (!remotes.includes(remoteName)) {
    throw new Error(`Unknown remote: ${remoteName}`)
  }
  await runGit(
    ["push", "--", remoteName, `refs/heads/${branchName}:refs/heads/${branchName}`],
    cwd,
    signal,
    NETWORK_TIMEOUT_MS,
  )
}

/** Fast-forward the current branch from its upstream, without creating a merge. */
export async function pull(directory: string, signal?: AbortSignal): Promise<void> {
  const cwd = repositoryDirectory(directory)
  await runGit(["pull", "--ff-only"], cwd, signal, NETWORK_TIMEOUT_MS)
}
