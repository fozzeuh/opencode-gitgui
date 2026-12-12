import type { MountedSession, UiMenuEntry } from "@opencode/plugin/gui"
import { usePlugin } from "@opencode/plugin/gui"
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js"
import { Portal } from "solid-js/web"
import type {
  ControllableOperation,
  GitOperation,
  GitStatus,
  GitStatusFile,
  ResetMode,
} from "../git/actions"
import type { GitBranch, GitCommit, GitFileChange, GitFileStatus, GitTag } from "../git/reader"
import { layoutGraph } from "../graph/layout"
import { edgePath } from "../graph/render"
import { GitGraphRpc } from "../rpc"
import { combineBranchRefs, countLogicalBranches, type BranchLabel } from "../shared/branches"
import { BranchPill } from "./branch-pill"
import { formatCommitDateLabel } from "./commit-date"
import { gitHubProfileUrl } from "./github-profile"
import { TagPill } from "./tag-pill"
import type { DiffLineKind, HighlightedLine, TokenKind } from "./highlight"
import { highlightPatch } from "./highlight"
import {
  assignGraphColors,
  branchColorMap,
  colorIndex,
  edgeColorKey,
  fallbackBranchColor,
  GRAPH_COLORS,
  laneColor,
} from "./colors"

const INITIAL_PAGE_SIZE = 300
const PAGE_SIZE = 100
const MIN_SEARCH_LENGTH = 2
const SEARCH_DEBOUNCE_MS = 300
const ROW_HEIGHT = 50
const PREVIEW_DELAY_MS = 1_000
const LANE_WIDTH = 14
const FILE_STATUS_LABELS: Record<GitFileStatus, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  copied: "C",
  "type-changed": "T",
  unknown: "?",
}
const FILE_STATUS_COLORS: Record<GitFileStatus, string> = {
  added: "#42be65",
  modified: "#78a9ff",
  deleted: "#da1e28",
  renamed: "#be95ff",
  copied: "#33b1ff",
  "type-changed": "#f1c21b",
  unknown: "#8d8d8d",
}
const RESET_LABEL_KEYS: Record<ResetMode, string> = {
  soft: "panel.resetSoft",
  mixed: "panel.resetMixed",
  hard: "panel.resetHard",
}
const RESET_DESCRIPTION_KEYS: Record<ResetMode, string> = {
  soft: "panel.resetSoftDescription",
  mixed: "panel.resetMixedDescription",
  hard: "panel.resetHardDescription",
}

/** Whether the in-progress operation is one this panel can abort or continue. */
function isControllable(operation: GitOperation): operation is ControllableOperation {
  return operation === "cherry-pick" || operation === "revert"
}

const STATUS_CODE_COLORS: Record<string, string> = {
  A: "#42be65",
  M: "#78a9ff",
  D: "#da1e28",
  R: "#be95ff",
  C: "#33b1ff",
  T: "#f1c21b",
  U: "#da1e28",
  "?": "#8d8d8d",
  "!": "#da1e28",
}

/** Mirror of the server-side unmerged check for one status entry. */
function isConflictedStatus(file: GitStatusFile): boolean {
  return (
    file.indexStatus === "U" ||
    file.worktreeStatus === "U" ||
    (file.indexStatus === "A" && file.worktreeStatus === "A") ||
    (file.indexStatus === "D" && file.worktreeStatus === "D")
  )
}

function statusBadge(code: string, label: string) {
  return (
    <span
      title={label}
      style={{
        color: STATUS_CODE_COLORS[code] ?? "#8d8d8d",
        "background-color": "rgba(127, 127, 127, 0.18)",
        "border-radius": "3px",
        padding: "0 4px",
        "min-width": "14px",
        "text-align": "center",
        "font-size": "9px",
        "font-weight": 700,
        "line-height": "14px",
      }}
    >
      {code}
    </span>
  )
}
const TOKEN_COLORS: Record<TokenKind, string | undefined> = {
  plain: undefined,
  comment: "#8d8d8d",
  string: "#a8e05f",
  number: "#33b1ff",
  keyword: "#ff7eb6",
  type: "#f1c21b",
  function: "#78a9ff",
}

function diffLineStyle(kind: DiffLineKind) {
  switch (kind) {
    case "meta":
      return { opacity: 0.6 }
    case "hunk":
      return { color: "#78a9ff", "background-color": "rgba(120, 169, 255, 0.10)" }
    case "add":
      return { "background-color": "rgba(66, 190, 101, 0.10)" }
    case "remove":
      return { "background-color": "rgba(218, 30, 40, 0.10)" }
    default:
      return {}
  }
}

function diffPrefixStyle(kind: DiffLineKind) {
  if (kind === "add") return { color: "#42be65" }
  if (kind === "remove") return { color: "#da1e28" }
  return {}
}

interface DiffViewProps {
  readonly title: string
  readonly lines: readonly HighlightedLine[]
  readonly binary: boolean
  readonly truncated: boolean
  readonly loading: boolean
  readonly error: string
  onClose(): void
}

/** One framed diff viewer, shared by the per-file and whole-commit views. */
function DiffView(props: DiffViewProps) {
  const ctx = usePlugin()

  return (
    <div
      style={{
        display: "flex",
        "flex-direction": "column",
        "border-radius": "4px",
        border: "1px solid rgba(127, 127, 127, 0.25)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "flex",
          "align-items": "center",
          gap: "6px",
          padding: "4px 6px",
          "background-color": "rgba(127, 127, 127, 0.12)",
          "font-size": "11px",
        }}
      >
        <strong
          style={{
            flex: 1,
            "text-overflow": "ellipsis",
            "white-space": "nowrap",
            overflow: "hidden",
          }}
        >
          {props.title}
        </strong>
        <button
          type="button"
          onClick={props.onClose}
          style={{
            padding: 0,
            border: "none",
            background: "none",
            color: "inherit",
            cursor: "pointer",
            "font-size": "11px",
            opacity: 0.7,
          }}
        >
          {ctx.t("panel.closeDiff")}
        </button>
      </div>
      <Show
        when={!props.loading}
        fallback={
          <span style={{ padding: "6px", "font-size": "11px", opacity: 0.65 }}>
            {ctx.t("panel.loadingDiff")}
          </span>
        }
      >
        <Show
          when={!props.error}
          fallback={
            <span role="alert" style={{ padding: "6px", "font-size": "11px", color: "#da1e28" }}>
              {props.error}
            </span>
          }
        >
          <Show
            when={!props.binary}
            fallback={
              <span style={{ padding: "6px", "font-size": "11px", opacity: 0.65 }}>
                {ctx.t("panel.binaryDiff")}
              </span>
            }
          >
            <Show
              when={props.lines.length > 0}
              fallback={
                <span style={{ padding: "6px", "font-size": "11px", opacity: 0.65 }}>
                  {ctx.t("panel.noDiff")}
                </span>
              }
            >
              <div
                style={{
                  "max-height": "320px",
                  overflow: "auto",
                  "font-family": "ui-monospace, SFMono-Regular, Menlo, monospace",
                  "font-size": "10px",
                  "line-height": 1.45,
                  "tab-size": 2,
                }}
              >
                <For each={props.lines}>
                  {(line) => (
                    <div
                      style={{
                        padding: "0 6px",
                        "white-space": "pre",
                        ...diffLineStyle(line.kind),
                      }}
                    >
                      <Show when={line.prefix.length > 0}>
                        <span style={diffPrefixStyle(line.kind)}>{line.prefix}</span>
                      </Show>
                      <For each={line.tokens}>
                        {(token) => (
                          <span
                            style={{
                              color: TOKEN_COLORS[token.kind],
                              "font-style": token.kind === "comment" ? "italic" : undefined,
                            }}
                          >
                            {token.text}
                          </span>
                        )}
                      </For>
                      <Show when={line.tokens.length === 0}>{"\u00a0"}</Show>
                    </div>
                  )}
                </For>
              </div>
              <Show when={props.truncated}>
                <span style={{ padding: "4px 6px", "font-size": "10px", opacity: 0.65 }}>
                  {ctx.t("panel.diffTruncated")}
                </span>
              </Show>
            </Show>
          </Show>
        </Show>
      </Show>
    </div>
  )
}

/**
 * An author or committer name, linked to their GitHub profile in the system
 * browser when their commit email is a GitHub noreply address (the only
 * case that maps to a username with certainty); plain text otherwise.
 */
function AuthorLink(props: { readonly name: string; readonly email: string }) {
  const ctx = usePlugin()
  const url = gitHubProfileUrl(props.email)
  if (!url) return <>{props.name || props.email}</>
  return (
    <a
      href={url}
      title={url}
      onClick={(event) => {
        event.preventDefault()
        ctx.system.openExternal(url)
      }}
      style={{ color: "inherit", "text-decoration": "underline", cursor: "pointer" }}
    >
      {props.name || props.email}
    </a>
  )
}

export function GitGraphPanel(props: { readonly session: MountedSession }) {
  const ctx = usePlugin()
  const [root, setRoot] = createSignal("")
  const [commits, setCommits] = createSignal<GitCommit[]>([])
  const [branches, setBranches] = createSignal<GitBranch[]>([])
  const [tags, setTags] = createSignal<GitTag[]>([])
  const [containingBranches, setContainingBranches] = createSignal<GitBranch[]>([])
  const [currentBranch, setCurrentBranch] = createSignal<string | null>(null)
  const [headHash, setHeadHash] = createSignal<string | null>(null)
  const [searchInput, setSearchInput] = createSignal("")
  const [appliedQuery, setAppliedQuery] = createSignal("")
  const [branchFilter, setBranchFilter] = createSignal<string | null>(null)
  const [selected, setSelected] = createSignal<string | null>(null)
  const [offset, setOffset] = createSignal(0)
  const [hasMore, setHasMore] = createSignal(false)
  const [loading, setLoading] = createSignal(true)
  const [fetching, setFetching] = createSignal(false)
  const [fetchMessage, setFetchMessage] = createSignal("")
  const [fetchError, setFetchError] = createSignal("")
  const [status, setStatus] = createSignal<GitStatus | null>(null)
  const [remotes, setRemotes] = createSignal<string[]>([])
  const [actionBusy, setActionBusy] = createSignal<string | null>(null)
  const [actionMessage, setActionMessage] = createSignal("")
  const [actionError, setActionError] = createSignal("")
  const [loadingMore, setLoadingMore] = createSignal(false)
  const [loadingContainingBranches, setLoadingContainingBranches] = createSignal(false)
  const [containingBranchesError, setContainingBranchesError] = createSignal("")
  const [files, setFiles] = createSignal<GitFileChange[]>([])
  const [filesTruncated, setFilesTruncated] = createSignal(false)
  const [loadingFiles, setLoadingFiles] = createSignal(false)
  const [filesError, setFilesError] = createSignal("")
  const [selectedFile, setSelectedFile] = createSignal<string | null>(null)
  const [diff, setDiff] = createSignal("")
  const [diffBinary, setDiffBinary] = createSignal(false)
  const [diffTruncated, setDiffTruncated] = createSignal(false)
  const [loadingDiff, setLoadingDiff] = createSignal(false)
  const [diffError, setDiffError] = createSignal("")
  const [patchMode, setPatchMode] = createSignal(false)
  const [patch, setPatch] = createSignal("")
  const [patchTruncated, setPatchTruncated] = createSignal(false)
  const [loadingPatch, setLoadingPatch] = createSignal(false)
  const [patchError, setPatchError] = createSignal("")
  const [detailHeight, setDetailHeight] = createSignal(0)
  const [error, setError] = createSignal("")
  // Re-rendered once a minute so relative commit ages do not go stale while
  // the panel stays open.
  const [now, setNow] = createSignal(Date.now())
  const [preview, setPreview] = createSignal<GitCommit | null>(null)
  const [previewTop, setPreviewTop] = createSignal(8)
  const [previewLeft, setPreviewLeft] = createSignal(8)
  const [previewWidth, setPreviewWidth] = createSignal(340)
  const [previewBody, setPreviewBody] = createSignal("")
  const [previewLoading, setPreviewLoading] = createSignal(false)
  const [previewError, setPreviewError] = createSignal("")
  const [previewBranches, setPreviewBranches] = createSignal<GitBranch[]>([])
  const [previewBranchesLoading, setPreviewBranchesLoading] = createSignal(false)
  const [previewBranchesError, setPreviewBranchesError] = createSignal("")
  const [copied, setCopied] = createSignal<string | null>(null)
  let generation = 0
  let branchRequest = 0
  let filesRequest = 0
  let diffRequest = 0
  let patchRequest = 0
  let detailObserver: ResizeObserver | undefined
  let panelEl: HTMLDivElement | undefined
  let previewTimer: ReturnType<typeof setTimeout> | undefined
  let previewHideTimer: ReturnType<typeof setTimeout> | undefined
  let previewRequest = 0
  let pointerOnPreview = false
  const ageTimer = setInterval(() => setNow(Date.now()), 60_000)

  const graph = createMemo(() => layoutGraph(commits()))
  const laneCount = createMemo(() => Math.max(1, ...graph().map((row) => row.lane + 1)))
  const graphWidth = createMemo(() => 16 + laneCount() * LANE_WIDTH)
  const branchLabels = createMemo(() => combineBranchRefs(branches()))
  const containingBranchLabels = createMemo(() => combineBranchRefs(containingBranches()))
  const previewBranchLabels = createMemo(() => combineBranchRefs(previewBranches()))
  const branchColors = createMemo(() => branchColorMap(branchLabels().map((branch) => branch.name)))
  const branchesByHash = createMemo(() => {
    const groups = new Map<string, BranchLabel[]>()
    for (const branch of branchLabels()) {
      const list = groups.get(branch.hash)
      if (list) list.push(branch)
      else groups.set(branch.hash, [branch])
    }
    return groups
  })
  const tagsByHash = createMemo(() => {
    const groups = new Map<string, GitTag[]>()
    for (const tag of tags()) {
      const list = groups.get(tag.hash)
      if (list) list.push(tag)
      else groups.set(tag.hash, [tag])
    }
    return groups
  })
  const branchCount = createMemo(() => countLogicalBranches(branches()))
  const branchFilterItems = createMemo(() => [
    {
      label: ctx.t("panel.allBranches"),
      onSelect: () => chooseBranch(null),
    },
    ...branchLabels().map((branch) => ({
      label: branch.name,
      onSelect: () => chooseBranch(branch.name),
    })),
  ])
  const localBranches = createMemo(() => branches().filter((branch) => !branch.remote))
  const otherLocalBranches = createMemo(() => localBranches().filter((branch) => !branch.current))
  const actionItems = createMemo<UiMenuEntry[]>(() => [
    {
      label: ctx.t("panel.push"),
      disabled: !currentBranch() || remotes().length === 0,
      onSelect: () => void pushAction(),
    },
    {
      label: ctx.t("panel.pull"),
      disabled: !currentBranch(),
      onSelect: () => void pullAction(),
    },
    { type: "separator" },
    {
      label: ctx.t("panel.checkoutBranchAction"),
      disabled: otherLocalBranches().length === 0,
      onSelect: () => void chooseCheckoutBranch(),
    },
  ])
  const indexByHash = createMemo(() => new Map(commits().map((commit, index) => [commit.hash, index])))
  const selectedCommit = createMemo(() => commits().find((commit) => commit.hash === selected()))
  const selectedIndex = createMemo(() => commits().findIndex((commit) => commit.hash === selected()))
  const rowTop = (index: number) => index * ROW_HEIGHT + (selectedIndex() >= 0 && selectedIndex() < index ? detailHeight() : 0)
  const colorForBranch = (branch: BranchLabel) =>
    branchColors().get(branch.name) ?? fallbackBranchColor(branch.name)
  const branchColorByHash = createMemo(() => {
    const colors = new Map<string, string>()
    for (const branch of branchLabels()) {
      if (!colors.has(branch.hash)) colors.set(branch.hash, colorForBranch(branch))
    }
    return colors
  })
  const graphColors = createMemo(() =>
    assignGraphColors(graph(), branchColorByHash(), laneColor),
  )
  const fileStats = createMemo(() => {
    let additions = 0
    let deletions = 0
    for (const file of files()) {
      additions += file.additions ?? 0
      deletions += file.deletions ?? 0
    }
    return { additions, deletions }
  })
  const selectedFileChange = createMemo(
    () => files().find((file) => file.path === selectedFile()) ?? null,
  )
  const diffLines = createMemo(() => highlightPatch(diff(), selectedFileChange()?.path ?? ""))
  const patchLines = createMemo(() => highlightPatch(patch(), ""))

  function observeDetail(element: HTMLElement) {
    detailObserver?.disconnect()
    setDetailHeight(element.getBoundingClientRect().height)
    detailObserver = new ResizeObserver(() => setDetailHeight(element.getBoundingClientRect().height))
    detailObserver.observe(element)
  }

  onCleanup(() => detailObserver?.disconnect())
  onCleanup(() => clearInterval(ageTimer))
  onCleanup(() => {
    clearTimeout(previewTimer)
    clearTimeout(previewHideTimer)
  })

  async function refresh(directory: string) {
    const request = ++generation
    setLoading(true)
    setLoadingMore(false)
    setError("")
    setSelected(null)
    hidePreview()
    try {
      const client = ctx.client.rpc(GitGraphRpc)
      const query = appliedQuery()
      const branch = branchFilter()
      const [history, branchInfo, tagInfo, statusInfo, remoteInfo] = await Promise.all([
        client.history({ directory, limit: INITIAL_PAGE_SIZE, offset: 0, query, branch }),
        client.branches({ directory }),
        client.tags({ directory }),
        client.status({ directory }),
        client.remotes({ directory }),
      ])
      if (request !== generation) return
      setRoot(history.root)
      setCommits([...history.commits])
      setBranches([...branchInfo.branches])
      setCurrentBranch(branchInfo.current)
      setHeadHash(branchInfo.head)
      setTags([...tagInfo.tags])
      setStatus(statusInfo)
      setRemotes([...remoteInfo.remotes])
      setOffset(history.commits.length)
      setHasMore(history.commits.length === INITIAL_PAGE_SIZE)
    } catch (cause) {
      if (request === generation) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (request === generation) setLoading(false)
    }
  }

  async function fetchAll() {
    if (fetching()) return
    const directory = props.session.directory
    setFetching(true)
    setFetchMessage("")
    setFetchError("")
    try {
      await ctx.client.rpc(GitGraphRpc).fetchAll({ directory })
      setFetchMessage(ctx.t("panel.fetchComplete"))
      await refresh(directory)
    } catch (cause) {
      setFetchError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setFetching(false)
    }
  }

  function operationLabel(operation: GitOperation): string {
    switch (operation) {
      case "merge":
        return ctx.t("panel.inProgressMerge")
      case "cherry-pick":
        return ctx.t("panel.inProgressCherryPick")
      case "revert":
        return ctx.t("panel.inProgressRevert")
      case "rebase":
        return ctx.t("panel.inProgressRebase")
    }
  }

  async function refreshStatus() {
    await ctx.client.rpc(GitGraphRpc)
      .status({ directory: props.session.directory })
      .then(setStatus)
      .catch(() => undefined)
  }

  async function runAction(id: string, message: string, action: () => Promise<void>) {
    if (actionBusy()) return
    setActionBusy(id)
    setActionMessage("")
    setActionError("")
    try {
      await action()
      setActionMessage(message)
      await refresh(props.session.directory)
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause))
      await refreshStatus()
    } finally {
      setActionBusy(null)
    }
  }

  async function checkoutBranchAction(name: string) {
    const current = status()
    const dirty = current ? !current.clean : false
    const confirmed = await ctx.dialogs.confirm({
      title: `${ctx.t("panel.checkoutBranchAction")} ${name}`,
      description: dirty ? ctx.t("panel.checkoutDirty") : ctx.t("panel.checkoutDescription"),
      confirm: ctx.t("panel.checkout"),
      danger: dirty,
    })
    if (!confirmed) return
    await runAction("checkout-branch", `${ctx.t("panel.checkout")} ${name}`, async () => {
      await ctx.client.rpc(GitGraphRpc).checkoutBranch({
        directory: props.session.directory,
        branch: name,
      })
    })
  }

  async function chooseCheckoutBranch() {
    const options = otherLocalBranches().map((branch) => ({
      title: branch.name,
      value: branch.name,
    }))
    if (options.length === 0) {
      await ctx.dialogs.alert({
        title: ctx.t("panel.checkoutBranchAction"),
        description: ctx.t("panel.noLocalBranches"),
      })
      return
    }
    const branch = await ctx.dialogs.select({
      title: ctx.t("panel.checkoutBranchAction"),
      options,
    })
    if (branch) await checkoutBranchAction(branch)
  }

  async function checkoutCommitAction(commit: GitCommit) {
    const confirmed = await ctx.dialogs.confirm({
      title: `${ctx.t("panel.checkoutCommit")} ${shortHash(commit.hash)}`,
      description: `${commit.subject}\n${ctx.t("panel.checkoutCommitDescription")}`,
      confirm: ctx.t("panel.checkout"),
      danger: true,
    })
    if (!confirmed) return
    await runAction("checkout-commit", `${ctx.t("panel.checkout")} ${shortHash(commit.hash)}`, async () => {
      await ctx.client.rpc(GitGraphRpc).checkoutCommit({
        directory: props.session.directory,
        hash: commit.hash,
      })
    })
  }

  async function cherryPickAction(commit: GitCommit) {
    const confirmed = await ctx.dialogs.confirm({
      title: `${ctx.t("panel.cherryPick")} ${shortHash(commit.hash)}`,
      description: `${commit.subject}\n${ctx.t("panel.cherryPickDescription")}`,
      confirm: ctx.t("panel.cherryPick"),
    })
    if (!confirmed) return
    await runAction("cherry-pick", `${ctx.t("panel.cherryPick")} ${shortHash(commit.hash)}`, async () => {
      await ctx.client.rpc(GitGraphRpc).cherryPick({
        directory: props.session.directory,
        hash: commit.hash,
      })
    })
  }

  async function revertAction(commit: GitCommit) {
    const confirmed = await ctx.dialogs.confirm({
      title: `${ctx.t("panel.revert")} ${shortHash(commit.hash)}`,
      description: `${commit.subject}\n${ctx.t("panel.revertDescription")}`,
      confirm: ctx.t("panel.revert"),
    })
    if (!confirmed) return
    await runAction("revert", `${ctx.t("panel.revert")} ${shortHash(commit.hash)}`, async () => {
      await ctx.client.rpc(GitGraphRpc).revert({
        directory: props.session.directory,
        hash: commit.hash,
      })
    })
  }

  async function resetAction(commit: GitCommit) {
    const modes = Object.keys(RESET_LABEL_KEYS) as ResetMode[]
    const mode = await ctx.dialogs.select<ResetMode>({
      title: ctx.t("panel.resetTitle"),
      options: modes.map((value) => ({
        title: ctx.t(RESET_LABEL_KEYS[value]),
        value,
        description: ctx.t(RESET_DESCRIPTION_KEYS[value]),
      })),
    })
    if (!mode) return
    const hard = mode === "hard"
    const branch = status()?.branch ?? ctx.t("panel.detached")
    const confirmed = await ctx.dialogs.confirm({
      title: `${ctx.t("panel.reset")} ${ctx.t(RESET_LABEL_KEYS[mode])}`,
      description: `${branch} → ${shortHash(commit.hash)} ${commit.subject}\n${
        hard ? ctx.t("panel.resetHardWarning") : ctx.t(RESET_DESCRIPTION_KEYS[mode])
      }`,
      confirm: hard ? ctx.t("panel.resetHardConfirm") : ctx.t("panel.reset"),
      danger: hard,
    })
    if (!confirmed) return
    await runAction("reset", `${ctx.t("panel.reset")} ${ctx.t(RESET_LABEL_KEYS[mode])}`, async () => {
      await ctx.client.rpc(GitGraphRpc).reset({
        directory: props.session.directory,
        hash: commit.hash,
        mode,
      })
    })
  }

  async function pushAction() {
    const branch = currentBranch()
    if (!branch) {
      await ctx.dialogs.alert({
        title: ctx.t("panel.push"),
        description: ctx.t("panel.pushNeedsBranch"),
      })
      return
    }
    const list = remotes()
    if (list.length === 0) {
      await ctx.dialogs.alert({
        title: ctx.t("panel.push"),
        description: ctx.t("panel.pushNoRemotes"),
      })
      return
    }
    const [first] = list
    const remote =
      first && list.length === 1
        ? first
        : await ctx.dialogs.select({
            title: ctx.t("panel.pushSelectRemote"),
            options: list.map((name) => ({ title: name, value: name })),
          })
    if (!remote) return
    const confirmed = await ctx.dialogs.confirm({
      title: ctx.t("panel.push"),
      description: `${branch} → ${remote}\n${ctx.t("panel.pushDescription")}`,
      confirm: ctx.t("panel.push"),
    })
    if (!confirmed) return
    await runAction("push", `${ctx.t("panel.push")} ${branch} → ${remote}`, async () => {
      await ctx.client.rpc(GitGraphRpc).push({
        directory: props.session.directory,
        remote,
        branch,
      })
    })
  }

  async function pullAction() {
    const confirmed = await ctx.dialogs.confirm({
      title: ctx.t("panel.pull"),
      description: `${currentBranch() ?? ctx.t("panel.detached")}\n${ctx.t("panel.pullDescription")}`,
      confirm: ctx.t("panel.pull"),
    })
    if (!confirmed) return
    await runAction("pull", ctx.t("panel.pull"), async () => {
      await ctx.client.rpc(GitGraphRpc).pull({ directory: props.session.directory })
    })
  }

  async function continueOperationAction(operation: GitOperation) {
    if (!isControllable(operation)) return
    const confirmed = await ctx.dialogs.confirm({
      title: `${ctx.t("panel.continueOperation")} · ${operationLabel(operation)}`,
      description: ctx.t("panel.continueDescription"),
      confirm: ctx.t("panel.continueOperation"),
    })
    if (!confirmed) return
    await runAction(
      "continue-operation",
      `${ctx.t("panel.continueOperation")} ${operationLabel(operation)}`,
      async () => {
        await ctx.client.rpc(GitGraphRpc).controlOperation({
          directory: props.session.directory,
          operation,
          action: "continue",
        })
      },
    )
  }

  async function abortOperationAction(operation: GitOperation) {
    if (!isControllable(operation)) return
    const confirmed = await ctx.dialogs.confirm({
      title: `${ctx.t("panel.abortOperation")} · ${operationLabel(operation)}`,
      description: ctx.t("panel.abortDescription"),
      confirm: ctx.t("panel.abortConfirm"),
      danger: true,
    })
    if (!confirmed) return
    await runAction(
      "abort-operation",
      `${ctx.t("panel.abortOperation")} ${operationLabel(operation)}`,
      async () => {
        await ctx.client.rpc(GitGraphRpc).controlOperation({
          directory: props.session.directory,
          operation,
          action: "abort",
        })
      },
    )
  }

  async function loadMore() {
    if (loadingMore() || !hasMore()) return
    const request = generation
    const directory = props.session.directory
    setLoadingMore(true)
    setError("")
    try {
      const page = await ctx.client.rpc(GitGraphRpc).history({
        directory,
        limit: PAGE_SIZE,
        offset: offset(),
        query: appliedQuery(),
        branch: branchFilter(),
      })
      if (request !== generation) return
      setCommits((current) => {
        const known = new Set(current.map((commit) => commit.hash))
        return [...current, ...page.commits.filter((commit) => !known.has(commit.hash))]
      })
      setOffset((current) => current + page.commits.length)
      setHasMore(page.commits.length === PAGE_SIZE)
    } catch (cause) {
      if (request === generation) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (request === generation) setLoadingMore(false)
    }
  }

  function submittedQuery(): string {
    const input = searchInput().trim()
    return input.length >= MIN_SEARCH_LENGTH ? input : ""
  }

  function submitSearch() {
    const next = submittedQuery()
    if (next === appliedQuery()) void refresh(props.session.directory)
    else setAppliedQuery(next)
  }

  function chooseBranch(name: string | null) {
    if (name === branchFilter()) void refresh(props.session.directory)
    else setBranchFilter(name)
  }

  // Apply live search after a short pause, so typing does not trigger one Git
  // request per keystroke. Below the minimum length the full history returns.
  createEffect(() => {
    const next = submittedQuery()
    if (next === appliedQuery()) return
    if (next === "") {
      setAppliedQuery("")
      return
    }
    const timer = setTimeout(() => setAppliedQuery(next), SEARCH_DEBOUNCE_MS)
    onCleanup(() => clearTimeout(timer))
  })

  createEffect(() => {
    const directory = props.session.directory
    appliedQuery()
    branchFilter()
    void refresh(directory)
  })

  createEffect(() => {
    const commit = selectedCommit()
    const directory = props.session.directory
    const request = ++branchRequest

    setContainingBranches([])
    setContainingBranchesError("")
    setLoadingContainingBranches(!!commit)
    if (!commit) return

    void ctx.client.rpc(GitGraphRpc)
      .branchesContaining({ directory, hash: commit.hash })
      .then((result) => {
        if (request === branchRequest) setContainingBranches([...result.branches])
      })
      .catch((cause: unknown) => {
        if (request === branchRequest) {
          setContainingBranchesError(cause instanceof Error ? cause.message : String(cause))
        }
      })
      .finally(() => {
        if (request === branchRequest) setLoadingContainingBranches(false)
      })
  })

  createEffect(() => {
    const commit = selectedCommit()
    const directory = props.session.directory
    const request = ++filesRequest

    setFiles([])
    setFilesTruncated(false)
    setFilesError("")
    setSelectedFile(null)
    setLoadingFiles(!!commit)
    if (!commit) return

    void ctx.client.rpc(GitGraphRpc)
      .commitFiles({ directory, hash: commit.hash })
      .then((result) => {
        if (request !== filesRequest) return
        setFiles([...result.files])
        setFilesTruncated(result.truncated)
      })
      .catch((cause: unknown) => {
        if (request === filesRequest) {
          setFilesError(cause instanceof Error ? cause.message : String(cause))
        }
      })
      .finally(() => {
        if (request === filesRequest) setLoadingFiles(false)
      })
  })

  createEffect(() => {
    const commit = selectedCommit()
    const file = selectedFileChange()
    const directory = props.session.directory
    const request = ++diffRequest

    setDiff("")
    setDiffBinary(false)
    setDiffTruncated(false)
    setDiffError("")
    if (!commit || !file) {
      setLoadingDiff(false)
      return
    }
    if (file.binary) {
      setDiffBinary(true)
      setLoadingDiff(false)
      return
    }

    setLoadingDiff(true)
    void ctx.client.rpc(GitGraphRpc)
      .commitFileDiff({
        directory,
        hash: commit.hash,
        path: file.path,
        previousPath: file.previousPath,
      })
      .then((result) => {
        if (request !== diffRequest) return
        setDiff(result.patch)
        setDiffBinary(result.binary)
        setDiffTruncated(result.truncated)
      })
      .catch((cause: unknown) => {
        if (request === diffRequest) {
          setDiffError(cause instanceof Error ? cause.message : String(cause))
        }
      })
      .finally(() => {
        if (request === diffRequest) setLoadingDiff(false)
      })
  })

  createEffect(() => {
    const commit = selectedCommit()
    const directory = props.session.directory
    const full = patchMode()
    const request = ++patchRequest

    setPatch("")
    setPatchTruncated(false)
    setPatchError("")
    if (!commit || !full) {
      setLoadingPatch(false)
      return
    }

    setLoadingPatch(true)
    void ctx.client.rpc(GitGraphRpc)
      .commitPatch({ directory, hash: commit.hash })
      .then((result) => {
        if (request !== patchRequest) return
        setPatch(result.patch)
        setPatchTruncated(result.truncated)
      })
      .catch((cause: unknown) => {
        if (request === patchRequest) {
          setPatchError(cause instanceof Error ? cause.message : String(cause))
        }
      })
      .finally(() => {
        if (request === patchRequest) setLoadingPatch(false)
      })
  })

  const shortHash = (hash: string) => hash.slice(0, 7)
  const commitDate = (timestamp: number) => new Date(timestamp * 1000).toLocaleString()

  function hidePreview() {
    clearTimeout(previewTimer)
    clearTimeout(previewHideTimer)
    previewRequest += 1
    pointerOnPreview = false
    setPreview(null)
    setPreviewBody("")
    setPreviewError("")
    setPreviewBranches([])
    setPreviewBranchesError("")
    setCopied(null)
  }

  function schedulePreview(commit: GitCommit, event: MouseEvent) {
    clearTimeout(previewTimer)
    clearTimeout(previewHideTimer)
    pointerOnPreview = false
    // A preview for a different commit goes away as soon as another row is
    // hovered; it is replaced only after the hover delay below.
    if (preview() && preview()?.hash !== commit.hash) hidePreview()
    const top = (event.currentTarget as HTMLElement).getBoundingClientRect().top
    previewTimer = setTimeout(() => {
      void showPreview(commit, top)
    }, PREVIEW_DELAY_MS)
  }

  async function showPreview(commit: GitCommit, top: number) {
    const request = ++previewRequest
    setCopied(null)
    setPreviewError("")
    setPreviewTop(Math.max(8, Math.min(top, window.innerHeight - 488)))
    // Prefer the space beside the panel (over the main session area) so the
    // preview does not cover the history rows it describes; fall back to the
    // panel's right edge when the window is too narrow for that. The preview
    // renders through a Portal on document.body, so these viewport
    // coordinates are not offset or clipped by panel ancestors.
    const panelLeft = panelEl?.getBoundingClientRect().left ?? window.innerWidth
    const besideWidth = Math.min(440, panelLeft - 20)
    if (besideWidth >= 300) {
      setPreviewWidth(besideWidth)
      setPreviewLeft(panelLeft - besideWidth - 12)
    } else {
      const width = Math.min(340, window.innerWidth - 24)
      setPreviewWidth(width)
      setPreviewLeft(window.innerWidth - width - 12)
    }
    setPreview(commit)
    setPreviewBody("")
    setPreviewLoading(true)
    setPreviewBranches([])
    setPreviewBranchesError("")
    setPreviewBranchesLoading(true)
    // Fetched in parallel with the body below, with the same request guard,
    // so a preview that is hidden or replaced mid-flight cannot be updated
    // by the stale response.
    void ctx.client.rpc(GitGraphRpc)
      .branchesContaining({ directory: props.session.directory, hash: commit.hash })
      .then((result) => {
        if (request === previewRequest) setPreviewBranches([...result.branches])
      })
      .catch((cause: unknown) => {
        if (request === previewRequest) {
          setPreviewBranchesError(cause instanceof Error ? cause.message : String(cause))
        }
      })
      .finally(() => {
        if (request === previewRequest) setPreviewBranchesLoading(false)
      })
    try {
      const result = await ctx.client.rpc(GitGraphRpc).commitBody({
        directory: props.session.directory,
        hash: commit.hash,
      })
      if (request === previewRequest) setPreviewBody(result.body)
    } catch (cause) {
      if (request === previewRequest) {
        setPreviewError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      if (request === previewRequest) setPreviewLoading(false)
    }
  }

  function leaveCommit() {
    clearTimeout(previewTimer)
    // Grace period so the pointer can travel from the row (across the panel
    // edge) onto the popup beside the panel.
    if (preview()) {
      previewHideTimer = setTimeout(() => {
        if (!pointerOnPreview) hidePreview()
      }, 400)
    }
  }

  async function copyText(kind: string, text: string) {
    try {
      await ctx.system.copy(text)
      setCopied(kind)
      setTimeout(() => {
        if (copied() === kind) setCopied(null)
      }, 2_000)
    } catch {
      setPreviewError(ctx.t("panel.copyFailed"))
    }
  }

  function activateCommit(commit: GitCommit) {
    hidePreview()
    setSelected((current) => (current === commit.hash ? null : commit.hash))
  }

  function activateFile(file: GitFileChange) {
    setPatchMode(false)
    setSelectedFile((current) => (current === file.path ? null : file.path))
  }

  function onFileKeyDown(event: KeyboardEvent, file: GitFileChange) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      activateFile(file)
    }
  }

  function onCommitKeyDown(event: KeyboardEvent, commit: GitCommit) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      activateCommit(commit)
    }
  }

  return (
    <div
      ref={(el) => {
        panelEl = el
      }}
      onScroll={() => hidePreview()}
      style={{
        display: "flex",
        "flex-direction": "column",
        gap: "12px",
        height: "100%",
        padding: "12px",
        overflow: "auto",
      }}
    >
      <header style={{ display: "flex", "align-items": "center", gap: "8px" }}>
        <ctx.ui.Icon name="branch" />
        <strong style={{ "font-size": "13px", "font-weight": 600, flex: 1 }}>{ctx.t("panel.title")}</strong>
        <ctx.ui.Button icon="refresh" size="small" busy={loading()} onClick={() => void refresh(props.session.directory)}>
          {ctx.t("panel.refresh")}
        </ctx.ui.Button>
        <ctx.ui.Button size="small" busy={fetching()} onClick={() => void fetchAll()}>
          {ctx.t("panel.fetchAll")}
        </ctx.ui.Button>
        <ctx.ui.Menu
          trigger="button"
          label={ctx.t("panel.actions")}
          disabled={actionBusy() !== null}
          items={actionItems()}
        />
      </header>

      <section style={{ display: "flex", "flex-direction": "column", gap: "6px" }}>
        <div style={{ display: "flex" }}>
          <div style={{ flex: 1, "min-width": 0 }}>
            <ctx.ui.TextInput
              type="search"
              label={ctx.t("panel.search")}
              placeholder={ctx.t("panel.searchPlaceholder")}
              value={searchInput()}
              onInput={setSearchInput}
              onSubmit={submitSearch}
            />
          </div>
        </div>
        <div style={{ display: "flex", gap: "6px", "align-items": "center", "font-size": "11px" }}>
          <ctx.ui.Menu
            trigger="button"
            icon="branch"
            label={`${ctx.t("panel.branchFilter")}: ${branchFilter() ?? ctx.t("panel.allBranches")}`}
            items={branchFilterItems()}
          />
          <Show when={searchInput().trim().length > 0 && searchInput().trim().length < MIN_SEARCH_LENGTH}>
            <span style={{ opacity: 0.65 }}>{ctx.t("panel.searchMin")}</span>
          </Show>
          <Show when={appliedQuery()}>
            <span style={{ opacity: 0.65 }}>
              {ctx.t("panel.searchResults")}: “{appliedQuery()}”
            </span>
          </Show>
        </div>
      </section>

      <Show when={fetchError()}>
        <div role="alert" style={{ "font-size": "11px", "line-height": 1.5, color: "#da1e28" }}>
          {ctx.t("panel.fetchError")}: {fetchError()}
        </div>
      </Show>
      <Show when={fetching()}>
        <div role="status" style={{ "font-size": "11px", "line-height": 1.5, opacity: 0.7 }}>
          {ctx.t("panel.fetching")}
        </div>
      </Show>
      <Show when={fetchMessage() && !fetching()}>
        <div role="status" style={{ "font-size": "11px", "line-height": 1.5, color: "#42be65" }}>
          {fetchMessage()}
        </div>
      </Show>
      <Show when={actionError()}>
        <div role="alert" style={{ "font-size": "11px", "line-height": 1.5, color: "#da1e28" }}>
          {ctx.t("panel.actionFailed")}: {actionError()}
        </div>
      </Show>
      <Show when={actionMessage() && actionBusy() === null}>
        <div role="status" style={{ "font-size": "11px", "line-height": 1.5, color: "#42be65" }}>
          {ctx.t("panel.actionComplete")}: {actionMessage()}
        </div>
      </Show>

      <section style={{ display: "flex", "flex-direction": "column", gap: "5px" }}>
        <span style={{ "font-size": "11px", opacity: 0.65 }}>{ctx.t("panel.repository")}</span>
        <code
          title={root() || props.session.directory}
          style={{
            display: "block",
            "font-family": "inherit",
            "font-size": "11px",
            "line-height": 1.5,
            opacity: 0.85,
            "word-break": "break-all",
          }}
        >
          {root() || props.session.directory}
        </code>
      </section>

      <Show when={currentBranch() || branches().length > 0}>
        <section style={{ display: "flex", "flex-direction": "column", gap: "6px" }}>
          <div style={{ display: "flex", "align-items": "center", gap: "6px", "font-size": "11px" }}>
            <ctx.ui.Icon name="branch" size="small" />
            <span>
              {currentBranch() ||
                (headHash() ? `${ctx.t("panel.detached")} · ${shortHash(headHash() ?? "")}` : ctx.t("panel.detached"))}
            </span>
            <span style={{ opacity: 0.6 }}>· {branchCount()} {ctx.t("panel.branches")}</span>
          </div>
          <Show when={status()}>
            {(current) => (
              <div style={{ display: "flex", "flex-direction": "column", gap: "6px" }}>
              <div style={{ display: "flex", gap: "6px", "font-size": "11px", opacity: 0.8 }}>
                <span style={{ color: current().conflicted > 0 ? "#da1e28" : undefined }}>
                  {current().clean
                    ? ctx.t("panel.workingTreeClean")
                    : `${current().staged + current().unstaged + current().untracked + current().conflicted} ${ctx.t("panel.uncommittedChanges")}`}
                </span>
                <Show when={current().conflicted > 0}>
                  <span style={{ color: "#da1e28" }}>
                    · {current().conflicted} {ctx.t("panel.conflicts")}
                  </span>
                </Show>
                <Show when={current().inProgress}>
                  {(operation) => (
                    <>
                      <span style={{ color: "#f1c21b" }}>· {operationLabel(operation())}</span>
                      <Show when={isControllable(operation()) ? operation() : null}>
                        {(controllable) => (
                          <>
                            <ctx.ui.Button
                              size="small"
                              disabled={actionBusy() !== null}
                              busy={actionBusy() === "continue-operation"}
                              onClick={() => void continueOperationAction(controllable())}
                            >
                              {ctx.t("panel.continueOperation")}
                            </ctx.ui.Button>
                            <ctx.ui.Button
                              size="small"
                              disabled={actionBusy() !== null}
                              busy={actionBusy() === "abort-operation"}
                              onClick={() => void abortOperationAction(controllable())}
                            >
                              {ctx.t("panel.abortOperation")}
                            </ctx.ui.Button>
                          </>
                        )}
                      </Show>
                    </>
                  )}
                </Show>
              </div>
              <Show when={current().files.length > 0}>
                <div
                  style={{
                    display: "flex",
                    "flex-direction": "column",
                    gap: "3px",
                    "max-height": "180px",
                    overflow: "auto",
                    padding: "6px",
                    "border-radius": "4px",
                    border: "1px solid rgba(127, 127, 127, 0.25)",
                    "font-size": "11px",
                  }}
                >
                  <For each={current().files}>
                    {(file) => (
                      <div
                        title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
                        style={{ display: "flex", "align-items": "center", gap: "6px", "min-width": 0 }}
                      >
                        <span style={{ display: "flex", gap: "2px", "flex-shrink": 0 }}>
                          <Show
                            when={isConflictedStatus(file)}
                            fallback={
                              file.indexStatus === "?" && file.worktreeStatus === "?" ? (
                                statusBadge("?", ctx.t("panel.untracked"))
                              ) : (
                                <>
                                  <Show when={file.indexStatus}>
                                    {(code) => statusBadge(code(), `${ctx.t("panel.staged")}: ${code()}`)}
                                  </Show>
                                  <Show when={file.worktreeStatus}>
                                    {(code) => statusBadge(code(), `${ctx.t("panel.unstaged")}: ${code()}`)}
                                  </Show>
                                </>
                              )
                            }
                          >
                            {statusBadge("!", ctx.t("panel.conflicted"))}
                          </Show>
                        </span>
                        <span
                          style={{
                            "text-overflow": "ellipsis",
                            "white-space": "nowrap",
                            overflow: "hidden",
                          }}
                        >
                          {file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
                        </span>
                      </div>
                    )}
                  </For>
                  <Show when={current().files.length >= 500}>
                    <span style={{ opacity: 0.65 }}>{ctx.t("panel.statusFilesTruncated")}</span>
                  </Show>
                </div>
              </Show>
              </div>
            )}
          </Show>
          <div style={{ display: "flex", gap: "5px", "flex-wrap": "wrap" }}>
            <For each={branchLabels().slice(0, 8)}>
              {(branch) => (
                <BranchPill
                  name={branch.name}
                  remotes={branch.remotes}
                  hash={branch.hash}
                  color={colorForBranch(branch)}
                  current={branch.current}
                  muted={!branch.current}
                />
              )}
            </For>
            <Show when={branchLabels().length > 8}>
              <span style={{ "font-size": "10px", opacity: 0.6 }}>+{branchLabels().length - 8}</span>
            </Show>
          </div>
        </section>
      </Show>

      <Show when={error()}>
        <div role="alert" style={{ "font-size": "11px", "line-height": 1.5, color: "#da1e28" }}>
          <ctx.ui.Icon name="circle-exclamation" size="small" /> {error()}
        </div>
      </Show>

      <Show when={!loading()} fallback={<span style={{ "font-size": "12px", opacity: 0.65 }}>{ctx.t("panel.loading")}</span>}>
        <Show
          when={commits().length > 0}
          fallback={
            <span style={{ "font-size": "12px", opacity: 0.65 }}>
              {appliedQuery() || branchFilter() ? ctx.t("panel.noResults") : ctx.t("panel.empty")}
            </span>
          }
        >
          <div style={{ display: "grid", "grid-template-columns": `${graphWidth()}px minmax(0, 1fr)`, "align-items": "start" }}>
            <svg
              width={graphWidth()}
              height={commits().length * ROW_HEIGHT + (selectedCommit() ? detailHeight() : 0)}
              viewBox={`0 0 ${graphWidth()} ${commits().length * ROW_HEIGHT + (selectedCommit() ? detailHeight() : 0)}`}
              aria-hidden="true"
              style={{ overflow: "visible" }}
            >
              <defs>
                <For each={GRAPH_COLORS}>
                  {(color, colorIndex) => (
                    <marker
                      id={`git-graph-merge-${colorIndex()}`}
                      viewBox="0 0 7 7"
                      refX="7"
                      refY="3.5"
                      markerWidth="7"
                      markerHeight="7"
                      markerUnits="userSpaceOnUse"
                      orient="auto"
                    >
                      <path d="M 0 0 L 7 3.5 L 0 7 Z" fill={color} />
                    </marker>
                  )}
                </For>
              </defs>
              <For each={graph()}>
                {(row, index) => {
                  const y = rowTop(index()) + ROW_HEIGHT / 2
                  const x = 8 + row.lane * LANE_WIDTH
                  return (
                    <>
                      <For each={row.edges}>
                        {(edge) => {
                          const parentIndex = indexByHash().get(edge.parent)
                          if (parentIndex === undefined) return null
                          const parentY = rowTop(parentIndex) + ROW_HEIGHT / 2
                          const parentX = 8 + edge.toLane * LANE_WIDTH
                          const color =
                            graphColors().edges.get(edgeColorKey(row.hash, edge.parent)) ??
                            laneColor(edge.merge ? edge.toLane : edge.fromLane)
                          // Merge edges stop just below the merge node so their arrow
                          // points up into it; regular edges run down to the parent.
                          const path = edgePath(
                            { fromX: x, fromY: y, toX: parentX, toY: parentY },
                            edge.merge,
                          )
                          return (
                            <path
                              d={path}
                              fill="none"
                              stroke={color}
                              stroke-width={edge.merge ? 1.75 : 2}
                              stroke-dasharray={edge.merge ? "5 3" : undefined}
                              marker-end={
                                edge.merge ? `url(#git-graph-merge-${colorIndex(color)})` : undefined
                              }
                            />
                          )
                        }}
                      </For>
                      <circle
                        cx={x}
                        cy={y}
                        r={4}
                        fill={graphColors().rows.get(row.hash) ?? laneColor(row.lane)}
                        stroke="currentColor"
                        stroke-width="1"
                      />
                      <Show when={row.merge}>
                        <circle
                          cx={x}
                          cy={y}
                          r={7.5}
                          fill="none"
                          stroke={graphColors().rows.get(row.hash) ?? laneColor(row.lane)}
                          stroke-width="1.5"
                          opacity="0.85"
                        >
                          <title>{ctx.t("panel.mergeCommit")}</title>
                        </circle>
                      </Show>
                    </>
                  )
                }}
              </For>
            </svg>

            <div>
              <For each={commits()}>
                {(commit) => {
                  const active = () => selected() === commit.hash
                  return (
                    <>
                      <div
                        role="button"
                        tabindex="0"
                        aria-pressed={active()}
                        onClick={() => activateCommit(commit)}
                        onKeyDown={(event) => onCommitKeyDown(event, commit)}
                        onMouseEnter={(event) => schedulePreview(commit, event)}
                        onMouseLeave={() => leaveCommit()}
                        style={{
                          display: "flex",
                          "flex-direction": "column",
                          "justify-content": "center",
                          gap: "3px",
                          height: `${ROW_HEIGHT}px`,
                          padding: "0 6px",
                          overflow: "hidden",
                          cursor: "pointer",
                          "border-radius": "4px",
                          background: active() ? "rgba(120, 169, 255, 0.14)" : "transparent",
                        }}
                      >
                        <span
                          style={{ "font-size": "11px", "font-weight": 550, "text-overflow": "ellipsis", "white-space": "nowrap", overflow: "hidden" }}
                        >
                          {commit.subject || ctx.t("panel.noSubject")}
                        </span>
                        <span style={{ display: "flex", "align-items": "center", gap: "5px", "font-size": "10px", "white-space": "nowrap", overflow: "hidden" }}>
                          <code style={{ opacity: 0.62 }}>{shortHash(commit.hash)}</code>
                          <Show when={commit.hash === headHash()}>
                            <span
                              title={ctx.t("panel.headTitle")}
                              style={{
                                padding: "0 4px",
                                "border-radius": "3px",
                                "background-color": "rgba(120, 169, 255, 0.20)",
                                "font-size": "9px",
                                "font-weight": 600,
                                "line-height": "14px",
                                color: "#78a9ff",
                              }}
                            >
                              {ctx.t("panel.head")}
                            </span>
                          </Show>
                          <Show when={commit.parents.length > 1}>
                            <span
                              title={ctx.t("panel.mergeCommit")}
                              style={{
                                padding: "0 4px",
                                "border-radius": "3px",
                                "background-color": "rgba(127, 127, 127, 0.20)",
                                "font-size": "9px",
                                "line-height": "14px",
                                opacity: 0.8,
                              }}
                            >
                              {ctx.t("panel.merge")}
                            </span>
                          </Show>
                          <span style={{ opacity: 0.62, "text-overflow": "ellipsis", overflow: "hidden" }}>{commit.author}</span>
                          <span style={{ opacity: 0.62, "flex-shrink": 0 }}>
                            {formatCommitDateLabel(commit.timestamp, now())}
                          </span>
                          <For each={branchesByHash().get(commit.hash) ?? []}>
                            {(branch) => (
                              <BranchPill
                                name={branch.name}
                                remotes={branch.remotes}
                                color={colorForBranch(branch)}
                                current={branch.current}
                                compact
                              />
                            )}
                          </For>
                          <For each={tagsByHash().get(commit.hash) ?? []}>
                            {(tag) => <TagPill name={tag.name} hash={tag.hash} compact />}
                          </For>
                          <Show
                            when={
                              (branchesByHash().get(commit.hash) ?? []).length === 0 &&
                              (tagsByHash().get(commit.hash) ?? []).length === 0 &&
                              commit.decorations
                            }
                          >
                            <span title={commit.decorations} style={{ opacity: 0.72 }}>{commit.decorations}</span>
                          </Show>
                        </span>
                      </div>

                      <Show when={active()}>
                        <section
                          ref={observeDetail}
                          style={{
                            display: "flex",
                            "flex-direction": "column",
                            "justify-content": "center",
                            gap: "7px",
                            "box-sizing": "border-box",
                            padding: "12px",
                            "border-radius": "5px",
                            "background-color": "rgba(127, 127, 127, 0.10)",
                            "font-size": "13px",
                            "line-height": 1.4,
                          }}
                        >
                          <strong style={{ "font-size": "14px", "line-height": 1.4 }}>{commit.subject}</strong>
                          <span style={{ "overflow-wrap": "anywhere" }}>
                            {ctx.t("panel.commitBy")}{" "}
                            <AuthorLink name={commit.author} email={commit.email} /> ·{" "}
                            {commitDate(commit.timestamp)}
                          </span>
                          <Show
                            when={
                              commit.committerName !== commit.author ||
                              commit.committerEmail !== commit.email
                            }
                          >
                            <span style={{ "overflow-wrap": "anywhere" }}>
                              {ctx.t("panel.committer")}:{" "}
                              <AuthorLink name={commit.committerName} email={commit.committerEmail} />
                            </span>
                          </Show>
                          <code style={{ "word-break": "break-all", opacity: 0.8 }}>{commit.hash}</code>
                          <Show when={commit.hash === headHash()}>
                            <span style={{ color: "#78a9ff" }}>{ctx.t("panel.headTitle")}</span>
                          </Show>
                          <Show when={commit.parents.length > 0}>
                            <span style={{ "overflow-wrap": "anywhere" }}>
                              {ctx.t("panel.parents")} {commit.parents.map(shortHash).join(", ")}
                            </span>
                          </Show>
                          <div style={{ display: "flex", "flex-wrap": "wrap", gap: "6px" }}>
                            <ctx.ui.Button
                              size="small"
                              disabled={actionBusy() !== null}
                              busy={actionBusy() === "checkout-commit"}
                              onClick={() => void checkoutCommitAction(commit)}
                            >
                              {ctx.t("panel.checkoutCommit")}
                            </ctx.ui.Button>
                            <ctx.ui.Button
                              size="small"
                              disabled={actionBusy() !== null}
                              busy={actionBusy() === "cherry-pick"}
                              onClick={() => void cherryPickAction(commit)}
                            >
                              {ctx.t("panel.cherryPick")}
                            </ctx.ui.Button>
                            <ctx.ui.Button
                              size="small"
                              disabled={actionBusy() !== null}
                              busy={actionBusy() === "revert"}
                              onClick={() => void revertAction(commit)}
                            >
                              {ctx.t("panel.revert")}
                            </ctx.ui.Button>
                            <ctx.ui.Button
                              size="small"
                              disabled={actionBusy() !== null}
                              busy={actionBusy() === "reset"}
                              onClick={() => void resetAction(commit)}
                            >
                              {ctx.t("panel.reset")}
                            </ctx.ui.Button>
                          </div>
                          <Show when={(tagsByHash().get(commit.hash) ?? []).length > 0}>
                            <span style={{ display: "flex", "align-items": "center", gap: "5px", "flex-wrap": "wrap" }}>
                              <strong>{ctx.t("panel.tags")}</strong>
                              <For each={tagsByHash().get(commit.hash) ?? []}>
                                {(tag) => <TagPill name={tag.name} hash={tag.hash} />}
                              </For>
                            </span>
                          </Show>
                          <div style={{ display: "flex", "flex-direction": "column", gap: "6px", "margin-top": "2px" }}>
                            <div style={{ display: "flex", "align-items": "baseline", "flex-wrap": "wrap", gap: "6px" }}>
                              <strong>{ctx.t("panel.filesChanged")}</strong>
                              <Show when={!loadingFiles() && !filesError() && files().length > 0}>
                                <span style={{ "font-size": "11px", opacity: 0.7 }}>
                                  {filesTruncated() ? `${files().length}+` : files().length} {ctx.t("panel.files")} ·{" "}
                                  <span style={{ color: "#42be65" }}>+{fileStats().additions}</span>{" "}
                                  <span style={{ color: "#da1e28" }}>−{fileStats().deletions}</span>
                                </span>
                              </Show>
                              <ctx.ui.Button
                                size="small"
                                disabled={loadingFiles() || filesError() !== "" || files().length === 0}
                                onClick={() => {
                                  setSelectedFile(null)
                                  setPatchMode((value) => !value)
                                }}
                              >
                                {patchMode() ? ctx.t("panel.perFileDiff") : ctx.t("panel.fullPatch")}
                              </ctx.ui.Button>
                            </div>
                            <Show
                              when={!loadingFiles()}
                              fallback={<span style={{ opacity: 0.65 }}>{ctx.t("panel.loadingFiles")}</span>}
                            >
                              <Show
                                when={!filesError()}
                                fallback={<span role="alert" style={{ color: "#da1e28" }}>{filesError()}</span>}
                              >
                                <Show
                                  when={files().length > 0}
                                  fallback={<span style={{ opacity: 0.65 }}>{ctx.t("panel.noFiles")}</span>}
                                >
                                  <div style={{ display: "flex", "flex-direction": "column", gap: "3px", "max-height": "240px", overflow: "auto" }}>
                                    <For each={files()}>
                                      {(file) => (
                                        <div
                                          role="button"
                                          tabindex="0"
                                          aria-pressed={selectedFile() === file.path}
                                          title={`${file.previousPath ? `${file.previousPath} → ${file.path}` : file.path} · ${ctx.t("panel.viewDiff")}`}
                                          onClick={() => activateFile(file)}
                                          onKeyDown={(event) => onFileKeyDown(event, file)}
                                          style={{
                                            display: "grid",
                                            "grid-template-columns": "10px 16px minmax(0, 1fr) auto",
                                            "align-items": "center",
                                            gap: "6px",
                                            padding: "2px 4px",
                                            "border-radius": "3px",
                                            cursor: "pointer",
                                            "background-color":
                                              selectedFile() === file.path
                                                ? "rgba(120, 169, 255, 0.18)"
                                                : "rgba(127, 127, 127, 0.08)",
                                            outline:
                                              selectedFile() === file.path
                                                ? "1px solid rgba(120, 169, 255, 0.55)"
                                                : "none",
                                            "font-size": "11px",
                                          }}
                                        >
                                          <span aria-hidden="true" style={{ "font-size": "9px", opacity: 0.65 }}>
                                            {selectedFile() === file.path ? "▾" : "▸"}
                                          </span>
                                          <span
                                            aria-label={file.status}
                                            title={file.status}
                                            style={{
                                              display: "inline-flex",
                                              "align-items": "center",
                                              "justify-content": "center",
                                              width: "14px",
                                              height: "14px",
                                              "border-radius": "3px",
                                              "font-size": "9px",
                                              "font-weight": 700,
                                              color: "#ffffff",
                                              background: FILE_STATUS_COLORS[file.status],
                                            }}
                                          >
                                            {FILE_STATUS_LABELS[file.status]}
                                          </span>
                                          <code
                                            style={{
                                              "font-family": "inherit",
                                              "text-overflow": "ellipsis",
                                              "white-space": "nowrap",
                                              overflow: "hidden",
                                            }}
                                          >
                                            {file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
                                          </code>
                                          <span style={{ display: "inline-flex", gap: "5px", "font-variant-numeric": "tabular-nums" }}>
                                            <Show
                                              when={file.binary}
                                              fallback={
                                                <>
                                                  <span style={{ color: "#42be65" }}>+{file.additions ?? 0}</span>
                                                  <span style={{ color: "#da1e28" }}>−{file.deletions ?? 0}</span>
                                                </>
                                              }
                                            >
                                              <span style={{ opacity: 0.65 }}>{ctx.t("panel.binary")}</span>
                                            </Show>
                                          </span>
                                        </div>
                                      )}
                                    </For>
                                  </div>
                                  <Show when={filesTruncated()}>
                                    <span style={{ "font-size": "10px", opacity: 0.65 }}>{ctx.t("panel.filesTruncated")}</span>
                                  </Show>
                                </Show>
                              </Show>
                            </Show>
                            <Show when={selectedFileChange()}>
                              {(file) => (
                                <DiffView
                                  title={
                                    file().previousPath
                                      ? `${file().previousPath} → ${file().path}`
                                      : file().path
                                  }
                                  lines={diffLines()}
                                  binary={diffBinary()}
                                  truncated={diffTruncated()}
                                  loading={loadingDiff()}
                                  error={diffError()}
                                  onClose={() => setSelectedFile(null)}
                                />
                              )}
                            </Show>
                            <Show when={patchMode()}>
                              <DiffView
                                title={`${ctx.t("panel.fullPatch")} · ${shortHash(selectedCommit()?.hash ?? "")}`}
                                lines={patchLines()}
                                binary={false}
                                truncated={patchTruncated()}
                                loading={loadingPatch()}
                                error={patchError()}
                                onClose={() => setPatchMode(false)}
                              />
                            </Show>
                          </div>
                          <strong style={{ "margin-top": "2px" }}>{ctx.t("panel.containingBranches")}</strong>
                          <Show
                            when={!loadingContainingBranches()}
                            fallback={<span style={{ opacity: 0.65 }}>{ctx.t("panel.checkingBranches")}</span>}
                          >
                            <Show
                              when={!containingBranchesError()}
                              fallback={<span role="alert" style={{ color: "#da1e28" }}>{containingBranchesError()}</span>}
                            >
                              <Show
                                when={containingBranches().length > 0}
                                fallback={<span style={{ opacity: 0.65 }}>{ctx.t("panel.noContainingBranches")}</span>}
                              >
                                <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
                                  <For each={containingBranchLabels()}>
                                    {(branch) => (
                                      <BranchPill
                                        name={branch.name}
                                        remotes={branch.remotes}
                                        hash={branch.hash}
                                        color={colorForBranch(branch)}
                                        current={branch.current}
                                        muted={!branch.current}
                                      />
                                    )}
                                  </For>
                                </div>
                              </Show>
                            </Show>
                          </Show>
                        </section>
                      </Show>
                    </>
                  )
                }}
              </For>
            </div>
          </div>

          <Show when={hasMore()}>
            <ctx.ui.Button size="small" busy={loadingMore()} onClick={() => void loadMore()}>
              {ctx.t("panel.loadMore")}
            </ctx.ui.Button>
          </Show>
        </Show>
      </Show>

      <Show when={preview()}>
        {(previewed) => (
          <Portal>
          <div
            role="dialog"
            aria-label={ctx.t("panel.commitPreview")}
            onMouseEnter={() => {
              pointerOnPreview = true
              clearTimeout(previewHideTimer)
            }}
            onMouseLeave={() => {
              pointerOnPreview = false
              hidePreview()
            }}
            style={{
              position: "fixed",
              left: `${previewLeft()}px`,
              top: `${previewTop()}px`,
              "z-index": 50,
              width: `${previewWidth()}px`,
              "max-height": "min(70vh, 480px)",
              display: "flex",
              "flex-direction": "column",
              gap: "8px",
              padding: "12px",
              "border-radius": "6px",
              border: "1px solid rgba(127, 127, 127, 0.35)",
              "background-color": "rgba(30, 30, 35, 0.97)",
              "box-shadow": "0 8px 32px rgba(0, 0, 0, 0.45)",
              "font-size": "11px",
              "line-height": 1.5,
            }}
          >
            <div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
              <span style={{ flex: 1, opacity: 0.65 }}>{ctx.t("panel.commitPreview")}</span>
              <button
                type="button"
                onClick={() => hidePreview()}
                style={{
                  padding: 0,
                  border: "none",
                  background: "none",
                  color: "inherit",
                  cursor: "pointer",
                  "font-size": "11px",
                  opacity: 0.7,
                }}
              >
                {ctx.t("panel.closeDiff")}
              </button>
            </div>
            <strong style={{ "font-size": "13px", "line-height": 1.4, "overflow-wrap": "anywhere" }}>
              {previewed().subject || ctx.t("panel.noSubject")}
            </strong>
            <span style={{ opacity: 0.75 }}>
              <AuthorLink name={previewed().author} email={previewed().email} /> ·{" "}
              {formatCommitDateLabel(previewed().timestamp, now())} ·{" "}
              {commitDate(previewed().timestamp)}
            </span>
            <Show
              when={
                previewed().committerName !== previewed().author ||
                previewed().committerEmail !== previewed().email
              }
            >
              <span style={{ opacity: 0.75 }}>
                {ctx.t("panel.committer")}:{" "}
                <AuthorLink name={previewed().committerName} email={previewed().committerEmail} />
              </span>
            </Show>
            <code style={{ "word-break": "break-all", opacity: 0.8 }}>{previewed().hash}</code>
            <Show when={previewed().parents.length > 0}>
              <span style={{ opacity: 0.75 }}>
                {ctx.t("panel.parents")} {previewed().parents.map(shortHash).join(", ")}
              </span>
            </Show>
            <Show
              when={
                (branchesByHash().get(previewed().hash) ?? []).length > 0 ||
                (tagsByHash().get(previewed().hash) ?? []).length > 0
              }
            >
              <div style={{ display: "flex", "align-items": "center", gap: "5px", "flex-wrap": "wrap" }}>
                <For each={branchesByHash().get(previewed().hash) ?? []}>
                  {(branch) => (
                    <BranchPill
                      name={branch.name}
                      remotes={branch.remotes}
                      color={colorForBranch(branch)}
                      current={branch.current}
                      compact
                    />
                  )}
                </For>
                <For each={tagsByHash().get(previewed().hash) ?? []}>
                  {(tag) => <TagPill name={tag.name} hash={tag.hash} compact />}
                </For>
              </div>
            </Show>
            <span style={{ opacity: 0.65 }}>{ctx.t("panel.containingBranches")}</span>
            <Show
              when={!previewBranchesLoading()}
              fallback={<span style={{ opacity: 0.65 }}>{ctx.t("panel.checkingBranches")}</span>}
            >
              <Show
                when={!previewBranchesError()}
                fallback={<span role="alert" style={{ color: "#da1e28" }}>{previewBranchesError()}</span>}
              >
                <Show
                  when={previewBranchLabels().length > 0}
                  fallback={<span style={{ opacity: 0.65 }}>{ctx.t("panel.noContainingBranches")}</span>}
                >
                  <div style={{ display: "flex", "align-items": "center", gap: "5px", "flex-wrap": "wrap" }}>
                    <For each={previewBranchLabels()}>
                      {(branch) => (
                        <BranchPill
                          name={branch.name}
                          remotes={branch.remotes}
                          color={colorForBranch(branch)}
                          current={branch.current}
                          compact
                        />
                      )}
                    </For>
                  </div>
                </Show>
              </Show>
            </Show>
            <div style={{ display: "flex", gap: "6px", "flex-wrap": "wrap" }}>
              <ctx.ui.Button
                size="small"
                icon="copy"
                onClick={() => void copyText("hash", previewed().hash)}
              >
                {copied() === "hash" ? ctx.t("panel.copied") : ctx.t("panel.copyHash")}
              </ctx.ui.Button>
              <ctx.ui.Button
                size="small"
                icon="copy"
                onClick={() =>
                  void copyText(
                    "message",
                    previewBody()
                      ? `${previewed().subject}\n\n${previewBody()}`
                      : previewed().subject,
                  )
                }
              >
                {copied() === "message" ? ctx.t("panel.copied") : ctx.t("panel.copyMessage")}
              </ctx.ui.Button>
            </div>
            <Show when={previewError()}>
              <span role="alert" style={{ color: "#da1e28" }}>
                {previewError()}
              </span>
            </Show>
            <span style={{ opacity: 0.65 }}>{ctx.t("panel.description")}</span>
            <div style={{ overflow: "auto", "min-height": 0 }}>
              <Show
                when={!previewLoading()}
                fallback={<span style={{ opacity: 0.65 }}>{ctx.t("panel.loadingBody")}</span>}
              >
                <Show
                  when={previewBody()}
                  fallback={<span style={{ opacity: 0.65 }}>{ctx.t("panel.noDescription")}</span>}
                >
                  <ctx.ui.Markdown text={previewBody()} />
                </Show>
              </Show>
            </div>
          </div>
          </Portal>
        )}
      </Show>
    </div>
  )
}
