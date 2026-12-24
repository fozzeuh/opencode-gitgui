import ui from "@opencode/ui"
import type { GitCommit, GitFileChange, GitTag } from "../git/reader"
import type { GitStatusFile } from "../git/actions"
import { edgeLines } from "../graph/render"
import { combineBranchRefs, type BranchLabel } from "../shared/branches"
import { planAction, type Action, type Repository } from "./actions"
import { gitClient, type GitClient, type Result } from "./client"
import { formatCommitDateLabel } from "./commit-date"
import { gitHubProfileUrl } from "./github-profile"
import { branchColorMap, fallbackBranchColor } from "./colors"
import { branchText, graphRows, ROW_HEIGHT } from "./graph"
import { highlightPatch, type HighlightedLine, type TokenKind } from "./highlight"
import { issueLabelColors } from "./label-color"
import { commitPreviewNode, type PreviewData } from "./preview"

const PREVIEW_BODY_CACHE = 64

const tokenColors: Record<TokenKind, SemanticToken> = {
  plain: "text-base", comment: "text-weak", string: "status-success",
  keyword: "text-interactive", type: "status-info", number: "status-warning", function: "text-strong",
}

function diffLine(line: HighlightedLine) {
  const added = line.kind === "add"
  const removed = line.kind === "remove"
  const meta = line.kind === "hunk" || line.kind === "meta"
  return ui.row({
    w: "full", px: 8,
    fill: added ? "status-success-bg" : removed ? "status-danger-bg" : undefined,
  }, [
    ui.rich([
      { text: line.prefix, color: added ? "status-success" : "status-danger" },
      ...line.tokens.map(token => ({
        text: token.text, color: meta ? "text-weak" as const : tokenColors[token.kind],
        italic: token.kind === "comment",
      })),
    ], { mono: true, selectable: true, size: 12, wrap: true, w: "full", minH: 18 }),
  ])
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function date(commit: GitCommit) {
  return new Date(commit.timestamp * 1000).toISOString().slice(0, 10)
}

function note(text: string, color: SemanticToken = "text-weak") {
  return ui.text(text, { color, size: 12, wrap: true, selectable: true })
}

function statusText({ status }: Repository) {
  const parts = [status.clean ? "Working tree clean" :
    `${status.staged} staged · ${status.unstaged} unstaged · ${status.untracked} untracked`]
  if (status.conflicted) parts.push(`${status.conflicted} conflicts`)
  if (status.inProgress) parts.push(`${status.inProgress} in progress`)
  return parts.join(" · ")
}

type PanelView = "history" | "issues"
type Issue = Result<"issues">["issues"][number]
type IssueState = "open" | "closed"
type IssueSort = "created" | "updated" | "comments"

interface Detail {
  commit: GitCommit
  files?: Result<"commitFiles">
  branches?: string
  body?: string
  error?: string
}

/** Mirrors the server's MAX_STATUS_FILES cap on `status.files`. */
const STATUS_FILES_LIMIT = 500

/** Badge colours for `git status --porcelain` codes, as in GitHub's UI. */
const STATUS_CODE_COLORS: Record<string, string> = {
  A: "#42be65", M: "#78a9ff", D: "#da1e28", R: "#be95ff",
  C: "#33b1ff", T: "#f1c21b", U: "#da1e28", "?": "#8d8d8d",
}

interface Patch {
  title: string
  lines?: readonly HighlightedLine[]
  binary?: boolean
  truncated?: boolean
  error?: string
}

export class GitPanel {
  private readonly ctx: WindowContext
  /**
   * Plain fields, not constructor parameter properties: the Psychoscript VM
   * runs erasable TypeScript only, and parameter properties need runtime code
   * generation.
   */
  readonly server: string
  readonly directory: string
  readonly sessionId: string
  private readonly git: GitClient
  private readonly changed: ScriptSignal
  private readonly editor: Editor
  private readonly issueEditor: Editor
  private readonly connections: Connection[]
  private readonly dialog: DialogService
  private readonly toast: ToastService
  /** Last selected view, remembered app-wide so tabs and sessions share it. */
  private readonly viewStore: StoreValue<{ view: PanelView }>
  private timer?: TaskHandle
  private ageTimer?: TaskHandle
  private bodies = new Map<string, string>()
  private loadingBodies = new Set<string>()
  private containingCache = new Map<string, BranchLabel[]>()
  private loadingContaining = new Set<string>()
  /** Watched absence poll for the forced-open tooltip (see rowHovered). */
  private previewPoll?: TaskHandle
  /** Hash whose tooltip is currently forced open, if any. */
  private openHash?: string
  /** Pointer currently over the open row (flickers with child crossings). */
  private hoveredNow = false
  /** Consecutive 0.1s poll ticks spent not hovered. */
  private absentTicks = 0
  private disposed = false
  private generation = 0
  private loading = true
  private busy = false
  private error = ""
  private repo?: Repository
  private root = ""
  private tags: readonly GitTag[] = []
  private rows: ReturnType<typeof graphRows> = []
  private query = ""
  private branch: string | null = null
  private offset = 0
  private more = false
  private selected?: number
  private detail?: Detail
  private patch?: Patch
  private issuesRepo: { owner: string; repo: string } | null = null
  private issuesItems: readonly Issue[] = []
  private issuesCounts: { open: number | null; closed: number | null } = { open: null, closed: null }
  /** Starts true: the issues view may render before its deferred first fetch begins. */
  private issuesLoading = true
  private issuesError = ""
  private issuesRequest = 0
  private issueState: IssueState = "open"
  private issueSort: IssueSort = "created"

  constructor(ctx: WindowContext, server: string, directory: string, sessionId: string) {
    this.ctx = ctx
    this.server = server
    this.directory = directory
    this.sessionId = sessionId
    this.git = gitClient(ctx.GetService("Server"), server, directory)
    this.dialog = ctx.GetService("Dialog")
    this.toast = ctx.GetService("Toast")
    this.viewStore = ctx.GetService("Store").Value("panelView", { view: "history" })
    this.changed = ctx.CreateSignal()
    this.editor = ctx.CreateEditor("")
    this.issueEditor = ctx.CreateEditor("")
    this.connections = [
      this.editor.Changed.Connect(() => {
        this.cancelSearch()
        this.timer = task.delay(0.3, () => {
          this.timer = undefined
          return this.search()
        })
      }),
      this.editor.Submitted.Connect(() => this.search()),
      // Issue search filters client-side, so a re-render is all it takes.
      this.issueEditor.Changed.Connect(() => this.changed.Fire()),
    ]
    if (this.view() === "issues") {
      task.defer(() => { if (!this.disposed) void this.fetchIssues() })
    }
    this.scheduleAgeRefresh()
  }

  /** Re-render often enough that relative ages ("2h ago") do not go stale. */
  private scheduleAgeRefresh() {
    this.ageTimer = task.delay(60, () => {
      this.ageTimer = undefined
      if (this.disposed) return
      this.changed.Fire()
      this.scheduleAgeRefresh()
    })
  }

  private view(): PanelView {
    return this.viewStore.Get().view === "issues" ? "issues" : "history"
  }

  private setView(view: PanelView) {
    if (view === this.view() || this.disposed) return
    this.viewStore.Set({ view })
    this.detail = this.patch = undefined
    this.changed.Fire()
    if (view === "issues") void this.fetchIssues()
  }

  private cancelSearch() {
    if (this.timer !== undefined) task.cancel(this.timer)
    this.timer = undefined
  }

  dispose() {
    this.disposed = true
    this.generation++
    this.detail = this.patch = undefined
    this.cancelSearch()
    if (this.previewPoll !== undefined) task.cancel(this.previewPoll)
    if (this.ageTimer !== undefined) task.cancel(this.ageTimer)
    for (const connection of this.connections) connection.Disconnect()
  }

  private async search() {
    this.cancelSearch()
    if (this.disposed || this.busy) return
    const text = this.editor.Text().trim()
    const query = text.length >= 2 ? text : ""
    if (query === this.query) return
    this.query = query
    await this.refresh()
  }

  private async filter() {
    if (!this.repo) return
    const value = await this.dialog.SelectAsync({
      title: "Filter by branch",
      value: this.branch ?? "*",
      options: [
        { value: "*", label: "All branches" },
        ...combineBranchRefs(this.repo.branches).map(b => ({ value: b.name, label: branchText(b) })),
      ],
    })
    if (!value || this.disposed || this.busy) return
    this.branch = value === "*" ? null : value
    await this.refresh()
  }

  private async repository(): Promise<Repository> {
    const [{ branches }, { remotes }, status] = await Promise.all([
      this.git("branches", {}), this.git("remotes", {}), this.git("status", {}),
    ])
    return { branches, remotes, status }
  }

  async refresh(append = false) {
    if (this.disposed || (append && (this.loading || !this.more))) return
    const generation = ++this.generation
    const limit = append ? 100 : 300
    const offset = append ? this.offset : 0
    this.loading = true
    this.error = ""
    this.detail = this.patch = undefined
    if (!append) this.selected = undefined
    this.changed.Fire()
    try {
      const [history, repo, tags] = await Promise.all([
        this.git("history", { offset, limit, query: this.query, branch: this.branch }),
        append && this.repo ? this.repo : this.repository(),
        append ? { tags: this.tags } : this.git("tags", {}),
      ])
      if (generation !== this.generation) return
      this.repo = repo
      this.root = history.root
      this.tags = tags.tags
      const commits = append ? this.rows.map(row => row.commit) : []
      const known = new Set(commits.map(commit => commit.hash))
      for (const commit of history.commits) if (!known.has(commit.hash)) commits.push(commit)
      this.offset = offset + history.commits.length
      this.more = history.commits.length === limit && this.offset <= 10_000
      this.rows = graphRows(commits, combineBranchRefs(repo.branches), this.tags, repo.status.head)
    } catch (error) {
      if (generation !== this.generation) return
      this.error = message(error)
      if (!append) {
        this.rows = []
        this.more = false
      }
    } finally {
      if (generation === this.generation) {
        this.loading = false
        this.changed.Fire()
      }
    }
  }

  private async inspect(index: number) {
    if (this.busy || this.loading) return
    const commit = this.rows[index]!.commit
    const detail: Detail = { commit }
    this.detail = detail
    this.selected = index
    this.changed.Fire()
    const hash = commit.hash
    await Promise.all([
      this.git("commitFiles", { hash }).then(files => { detail.files = files }),
      this.git("branchesContaining", { hash }).then(({ branches }) => {
        detail.branches = combineBranchRefs(branches).map(branchText).join(", ") || "None"
      }),
      this.git("commitBody", { hash }).then(({ body }) => { detail.body = body }),
    ].map(request => request.catch(error => { detail.error = message(error) }).finally(() => {
      if (this.detail === detail) this.changed.Fire()
    })))
  }

  /**
   * Drive the tooltip's forced `open` prop. The host tooltip surface
   * only ever shows once per element key on its own hover tracking,
   * so repeat hovers on a commit showed nothing. Instead the plugin
   * owns open state: entering a row sets `openHash` (one re-render,
   * tooltip forced open), and a 0.1s poll clears it only after 0.8s
   * of *continuous* absence. The host's enter/leave flicker therefore
   * cannot close the card, and every enter re-opens it.
   */
  private rowHovered(index: number, entered: boolean) {
    if (this.disposed) return
    if (!entered) {
      this.hoveredNow = false
      return
    }
    if (!this.previewable()) return
    const hash = this.rows[index]?.commit.hash
    if (!hash) return
    this.hoveredNow = true
    this.absentTicks = 0
    if (this.openHash !== hash) {
      this.openHash = hash
      this.changed.Fire()
    }
    if (this.previewPoll === undefined) this.schedulePreviewPoll()
    void this.loadPreviewBody(hash)
    void this.loadContainingBranches(hash)
  }

  /** 0.1s watchdog: clears the forced-open tooltip after sustained absence. */
  private schedulePreviewPoll() {
    this.previewPoll = task.delay(0.1, () => {
      this.previewPoll = undefined
      if (this.disposed || !this.openHash) return
      if (!this.previewable()) {
        this.openHash = undefined
        this.hoveredNow = false
        this.changed.Fire()
        return
      }
      if (this.hoveredNow) {
        this.absentTicks = 0
      } else {
        this.absentTicks += 1
        if (this.absentTicks >= 8) {
          this.openHash = undefined
          this.absentTicks = 0
          this.changed.Fire()
          return
        }
      }
      this.schedulePreviewPoll()
    })
  }

  private previewable() {
    return this.view() === "history" && !this.detail && !this.patch && !this.loading
  }

  /**
   * Fetch a commit body for the hover preview, once per hash. The
   * preview itself is a host-owned `ui.tooltip` around the row (see
   * historyRow): the host owns hover intent and dismissal, which
   * matters because its enter/leave events flicker while the pointer
   * rests on a row — hand-rolled open/close timers around those
   * events starve and the preview never appears. Here the hover
   * handler only starts the fetch; when it lands, a re-render fills
   * the tooltip surface with the body.
   */
  private async loadPreviewBody(hash: string) {
    if (this.bodies.has(hash) || this.loadingBodies.has(hash)) return
    this.loadingBodies.add(hash)
    try {
      const { body } = await this.git("commitBody", { hash })
      this.cacheBody(hash, body)
      if (!this.disposed) this.changed.Fire()
    } catch {
      // Leave uncached so the next hover retries; the preview shows
      // the "no description" note in the meantime.
    } finally {
      this.loadingBodies.delete(hash)
    }
  }

  /** Local exact datetime like the old preview: `12/24/2026, 2:48:16 PM`. */
  private exactDateTime(timestamp: number): string {
    const value = new Date(timestamp * 1000)
    const pad = (part: number) => String(part).padStart(2, "0")
    const hours = value.getHours()
    const hour12 = hours % 12 === 0 ? 12 : hours % 12
    const meridiem = hours < 12 ? "AM" : "PM"
    return `${value.getMonth() + 1}/${value.getDate()}/${value.getFullYear()}, ` +
      `${hour12}:${pad(value.getMinutes())}:${pad(value.getSeconds())} ${meridiem}`
  }

  /** Fetch branches containing a commit for the preview, once per hash. */
  private async loadContainingBranches(hash: string) {
    if (this.containingCache.has(hash) || this.loadingContaining.has(hash)) return
    this.loadingContaining.add(hash)
    try {
      const { branches } = await this.git("branchesContaining", { hash })
      if (this.containingCache.size >= PREVIEW_BODY_CACHE) {
        const oldest = this.containingCache.keys().next()
        if (!oldest.done) this.containingCache.delete(oldest.value)
      }
      this.containingCache.set(hash, combineBranchRefs(branches))
      if (!this.disposed) this.changed.Fire()
    } catch {
      // Leave uncached so the next hover retries.
    } finally {
      this.loadingContaining.delete(hash)
    }
  }

  private previewData(index: number): PreviewData | undefined {
    const row = this.rows[index]
    if (!row) return undefined
    const { commit } = row
    const logical = this.repo ? combineBranchRefs(this.repo.branches) : []
    const colors = branchColorMap(logical.map((branch) => branch.name))
    const toPreview = (branch: BranchLabel) => ({
      name: branch.name,
      remotes: [...branch.remotes],
      color: colors.get(branch.name) ?? fallbackBranchColor(branch.name),
      current: branch.current,
    })
    const containing = this.containingCache.get(commit.hash)
    return {
      hash: commit.hash,
      subject: commit.subject || "(no subject)",
      byline: `${commit.author} · ${formatCommitDateLabel(commit.timestamp)} · ${this.exactDateTime(commit.timestamp)}`,
      parents: commit.parents.map((parent) => parent.slice(0, 7)),
      tips: logical.filter((branch) => branch.hash === commit.hash).map(toPreview),
      containing: containing?.map(toPreview),
      body: this.bodies.get(commit.hash) ?? "",
    }
  }

  private cacheBody(hash: string, body: string) {
    if (this.bodies.size >= PREVIEW_BODY_CACHE) {
      const oldest = this.bodies.keys().next()
      if (!oldest.done) this.bodies.delete(oldest.value)
    }
    this.bodies.set(hash, body)
  }

  private async showPatch(file?: GitFileChange) {
    if (!this.detail) return
    const hash = this.detail.commit.hash
    const patch: Patch = { title: file?.path ?? "Full patch" }
    this.patch = patch
    this.changed.Fire()
    try {
      const result = file
        ? await this.git("commitFileDiff", { hash, path: file.path, previousPath: file.previousPath })
        : await this.git("commitPatch", { hash })
      if (this.patch !== patch) return
      patch.binary = !!file && result.binary
      patch.truncated = result.truncated
      patch.lines = highlightPatch(result.patch, file?.path ?? "")
    } catch (error) {
      patch.error = message(error)
    } finally {
      if (this.patch === patch) this.changed.Fire()
    }
  }

  private async run(action: Action) {
    if (this.disposed || this.busy || this.loading || !this.repo) return
    this.busy = true
    this.error = ""
    this.changed.Fire()
    try {
      const plan = await planAction(action, this.repo, this.git, this.dialog, this.detail?.commit)
      if (!plan || this.disposed) return
      const { execute, ...confirmation } = plan
      if (!await this.dialog.ConfirmAsync(confirmation) || this.disposed) return
      const before = this.repo.status
      const now = await this.git("status", {})
      if (this.disposed) return
      if (now.branch !== before.branch || now.head !== before.head || now.inProgress !== before.inProgress ||
          (before.clean && !now.clean)) {
        await this.refresh()
        this.error = "Repository changed. Review the current state and confirm again."
        return
      }
      if (!(await execute()).ok) throw new Error("Git action failed.")
      if (this.disposed) return
      this.toast.Success("Git action completed")
      await this.refresh()
    } catch (error) {
      this.error = message(error)
      // A failed cherry-pick or revert can leave Git waiting for conflict resolution.
      const status = await this.git("status", {}).catch(() => null)
      if (status) this.repo = { ...this.repo, status }
      this.detail = this.patch = undefined
    } finally {
      this.busy = false
      if (!this.disposed) this.changed.Fire()
    }
  }

  private async fetchIssues() {
    if (this.disposed) return
    const request = ++this.issuesRequest
    this.issuesLoading = true
    this.issuesError = ""
    this.changed.Fire()
    try {
      const result = await this.git("issues", { state: this.issueState, sort: this.issueSort })
      if (request !== this.issuesRequest || this.disposed) return
      this.issuesRepo = result.repo
      this.issuesItems = result.issues
      this.issuesCounts = result.counts
    } catch (error) {
      if (request === this.issuesRequest) this.issuesError = message(error)
    } finally {
      if (request === this.issuesRequest && !this.disposed) {
        this.issuesLoading = false
        this.changed.Fire()
      }
    }
  }

  private setIssueState(state: IssueState) {
    if (state === this.issueState || this.disposed) return
    this.issueState = state
    this.changed.Fire()
    void this.fetchIssues()
  }

  private async setIssueSort() {
    if (this.disposed) return
    const sort = await this.dialog.SelectAsync({
      title: "Sort issues",
      value: this.issueSort,
      options: [
        { value: "created", label: "Date created" },
        { value: "updated", label: "Recently updated" },
        { value: "comments", label: "Most commented" },
      ],
    })
    if (!sort || this.disposed || sort === this.issueSort) return
    this.issueSort = sort as IssueSort
    this.changed.Fire()
    void this.fetchIssues()
  }

  /**
   * Open a link the way the app prefers: a plugin link handler first, then
   * the session's browser pane, and only then the system browser.
   */
  private openLink(url: string) {
    const { ctx } = this
    if (ctx.GetService("Links").Open({ href: url, sessionId: this.sessionId })) return
    const browser = ctx.GetService("Browser")
    const external = () => ctx.GetService("System").OpenExternal(url)
    if (!browser.Available()) return external()
    browser.OpenAsync({ url, sessionId: this.sessionId }).then(tab => { if (!tab) external() }, external)
  }

  private copy(text: string) {
    try {
      this.ctx.GetService("System").CopyText(text)
      this.toast.Success("Copied")
    } catch {
      this.error = "Copy failed."
      this.changed.Fire()
    }
  }

  /** A "By name · date" line whose name links to the GitHub profile when the email proves one. */
  private person(prefix: string, name: string, email: string, suffix = "") {
    const url = gitHubProfileUrl(email)
    return ui.rich([
      `${prefix} `,
      url ? { text: name, href: url, color: "text-interactive", underline: true } : { text: name },
      suffix,
    ], {
      size: 12, color: "text-weak", wrap: true, selectable: true,
      onLink: event => { if (event.href) this.openLink(event.href) },
    })
  }

  private button(text: string, onPress: () => void, disabled = false, danger = false) {
    return ui.button({
      text, size: "small", variant: danger ? "danger" : "neutral",
      disabled: this.busy || disabled, onPress,
    })
  }

  /**
   * One segment of the Open/Closed pill from the pre-native issues view:
   * a rounded segment with a status dot, filled when active. The pair is
   * wrapped in a single bordered pill at the call site.
   */
  private issueStateSegment(label: string, count: number | null, active: boolean, dot: string, onPress: () => void) {
    const displayText = `${label}${count === null ? "" : ` ${count.toLocaleString()}`}`
    return ui.row({
      role: "button", label: displayText, align: "center", gap: 6, px: 12, py: 6, radius: 16,
      fill: active ? ui.hex("#26334d") : undefined,
      hover: "surface-hover", press: "surface-press",
      onPress,
    }, [
      ui.box({ w: 8, h: 8, radius: 4, fill: ui.hex(active ? dot : "#8d8d8d") }),
      ui.text(displayText, { size: 12, weight: active ? "semibold" : "medium" }),
    ])
  }

  private action(label: string, action: Action) {
    return this.button(label, () => this.run(action), this.loading, action === "abort")
  }

  private lane(row: ReturnType<typeof graphRows>[number], panelWidth: number) {
    const spacing = Math.min(16, Math.max(12, panelWidth * 0.35 - 20) / Math.max(1, row.lastLane))
    const x = (lane: number) => 10 + spacing * lane
    const nodes: UiNode[] = []
    for (const segment of row.segments) {
      const lines = edgeLines({
        fromX: x(segment.from), toX: x(segment.to), fromY: segment.start, toY: segment.end,
      }, segment.merge)
      for (const bar of lines) nodes.push(ui.box({ ...bar, fill: ui.hex(segment.ink) }))
    }
    const r = row.merge ? 5 : 4
    const pin = (radius: number) => ({ left: x(row.lane) - radius, top: ROW_HEIGHT / 2 - radius })
    if (row.head) nodes.push(ui.box({ pin: pin(8), w: 16, h: 16, radius: 8, border: ui.hex(row.color) }))
    nodes.push(ui.box({ pin: pin(r), w: r * 2, h: r * 2, radius: r, fill: ui.hex(row.color) }))
    return ui.box({ w: x(row.lastLane) + 10, h: ROW_HEIGHT }, nodes)
  }

  private historyRow(index: number, width: number) {
    const { commit, refs, color } = this.rows[index]!
    const subject = commit.subject || "(no subject)"
    const row = ui.row({
      key: `row:${commit.hash}`, w: "full", h: ROW_HEIGHT, gap: 8, px: 8, align: "center",
      role: "button", label: subject, hover: "surface-hover", press: "surface-press",
      selected: this.selected === index, onPress: () => this.inspect(index),
      onHover: event => this.rowHovered(index, event.entered === true),
    }, [
      this.lane(this.rows[index]!, width),
      ui.col({ grow: 1, shrink: true, gap: 3 }, [
        ui.text(subject, { size: 13, weight: "medium", truncate: true }),
        ui.rich([
          refs && { text: `${refs}   `, color: ui.hex(color), bold: true },
          { text: commit.hash.slice(0, 8), mono: true },
          `   ${commit.author} · ${formatCommitDateLabel(commit.timestamp)}`,
        ], { size: 11, color: "text-weak", truncate: true }),
      ]),
    ])
    const data = this.previewData(index)
    if (!data) return row
    // Host-owned hover preview: the tooltip surface beside the row,
    // opening in the main area like the old portal preview did.
    return ui.tooltip(
      {
        key: `row:${commit.hash}`, side: "left", align: "start", gap: 8,
        open: this.openHash === commit.hash,
      },
      [row, commitPreviewNode(data)],
    )
  }

  /**
   * The branches present in the repository, as in the pre-native panel:
   * logical branches with their branch colors (current one outlined) in a
   * two-column grid, plus a `+N` for the rest. The header row carries the
   * total. Pills are half-width with truncating text and at most six are
   * shown (three rows), so a repository with many long-named branches
   * cannot crowd the commit list out of the panel.
   */
  private branchList(branches: Repository["branches"], panelWidth: number) {
    const labels = combineBranchRefs(branches)
    if (!labels.length) return false
    const colors = branchColorMap(labels.map((branch) => branch.name))
    // Half the panel minus outer padding, the wrap gap, and the pill's own
    // padding/border, so two pills really do fit on each row.
    const pillWidth = Math.max(100, Math.floor((panelWidth - 45) / 2))
    return ui.row({ w: "full", wrap: true, gap: 5, align: "center" }, [
      ...labels.slice(0, 6).map((branch) => {
        const color = colors.get(branch.name)!
        return ui.box({
          w: pillWidth, shrink: true,
          border: branch.current ? ui.hex(color) : undefined,
          radius: 4, px: 6, py: 2, help: branchText(branch),
        }, [
          ui.row({ gap: 4, align: "center", w: "full" }, [
            ui.box({ w: 7, h: 7, radius: 4, fill: ui.hex(color) }),
            ui.rich([
              { text: branch.name, color: branch.current ? "text-base" as const : "text-weak" as const },
              ...branch.remotes.map((remote) => ({ text: ` ${remote}`, color: "text-weak" as const })),
            ], {
              size: 10, truncate: true, grow: 1, shrink: true, help: branchText(branch),
            }),
          ]),
        ])
      }),
      labels.length > 6 && ui.text(`+${labels.length - 6}`, { size: 10, color: "text-weak" }),
    ])
  }

  private history(width: number, version: string) {
    const repo = this.repo
    const status = repo?.status
    const branchLabels = repo ? combineBranchRefs(repo.branches) : []
    const recovery = status?.inProgress === "cherry-pick" || status?.inProgress === "revert"
    return ui.col({ w: "full", grow: 1, shrink: true, gap: 8 }, [
      ui.col({ w: "full", px: 10, gap: 8 }, [
        ui.row({ align: "center", gap: 6, w: "full" }, [
          ui.text(this.root ? this.root.split("/").pop() ?? this.root : this.directory,
            { grow: 1, shrink: true, truncate: true, weight: "semibold", help: this.root || this.directory }),
          ui.text(
            status
              ? `${status.branch ?? `Detached HEAD · ${status.head?.slice(0, 8)}`}` +
                (branchLabels.length ? ` · ${branchLabels.length} branches` : "")
              : "",
            { size: 11, color: "text-weak" }),
          this.button("Refresh", () => this.refresh(), this.loading),
          repo && this.action("Fetch all", "fetchAll"),
        ]),
        repo && note(statusText(repo), status?.conflicted ? "status-danger" : status?.inProgress ? "status-warning" : "text-weak"),
        repo && this.branchList(repo.branches, width),
        repo && repo.status.files.length > 0 && this.statusFiles(repo.status.files, version),
        repo && ui.row({ w: "full", wrap: true, gap: 5 }, [
          this.action("Checkout branch…", "checkoutBranch"), this.action("Pull", "pull"),
          this.action("Push", "push"),
          recovery && this.action("Continue", "continue"), recovery && this.action("Abort", "abort"),
        ]),
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.field({
            key: "search", editor: this.editor, placeholder: "Search a message or hash",
            clearable: true, grow: 1, shrink: true, disabled: this.busy,
          }),
          this.button(this.branch && this.branch.length > 20 ? `${this.branch.slice(0, 18)}…` :
            this.branch ?? "All branches", () => this.filter(), !repo),
        ]),
        this.editor.Text().trim().length === 1 && note("Type at least 2 characters to search."),
      ]),
      ui.divider(),
      this.loading && note("Loading Git history…"),
      !this.rows.length && !this.loading && !this.error && note(
        this.query || this.branch ? "No commits match these filters." : "No commits in this repository.",
      ),
      this.rows.length > 0 && ui.virtualList({
        key: `history:${this.query}:${this.branch}`, w: "full", grow: 1,
        count: this.rows.length, estimatedRowHeight: ROW_HEIGHT, version,
        rowKey: i => this.rows[i]!.commit.hash,
        renderRow: i => this.historyRow(i, width),
        scrollToIndex: this.selected,
      }),
      this.more && this.button("Load more commits", () => this.refresh(true), this.loading),
    ])
  }

  private files(detail: Detail, version: string) {
    const { commit, files, branches } = detail
    const selected = this.rows[this.selected!]!
    const total = files?.files.reduce((sum, file) => ({
      added: sum.added + (file.additions ?? 0), removed: sum.removed + (file.deletions ?? 0),
    }), { added: 0, removed: 0 })
    const committer = !!commit.committerName &&
      (commit.committerName !== commit.author || commit.committerEmail !== commit.email)
    return ui.col({ w: "full", grow: 1, shrink: true, gap: 8, px: 10, scrollY: true }, [
      this.button("← History", () => { this.detail = undefined; this.changed.Fire() }),
      ui.text(commit.subject || "(no subject)", { weight: "semibold", wrap: true, selectable: true }),
      this.person("By", commit.author, commit.email, ` · ${date(commit)}`),
      committer && this.person("Committer:", commit.committerName, commit.committerEmail),
      detail.body === undefined && !detail.error && note("Loading commit message…"),
      !!detail.body && ui.markdown({ source: detail.body, size: 12, w: "full" }),
      ui.row({ w: "full", wrap: true, gap: 6, align: "center" }, [
        ui.text(commit.hash, {
          mono: true, size: 12, color: "text-weak", grow: 1, shrink: true, truncate: true, selectable: true,
        }),
        selected.head && note("HEAD", "text-interactive"),
        this.button("Copy hash", () => this.copy(commit.hash)),
        this.button("Copy message", () =>
          this.copy([commit.subject, detail.body].filter(Boolean).join("\n\n"))),
      ]),
      !!selected.refs && note(selected.refs, "text-interactive"),
      note(`Parents: ${commit.parents.map(h => h.slice(0, 10)).join(", ") || "None"}`),
      note(`Containing branches: ${branches ?? "…"}`),
      ui.row({ w: "full", wrap: true, gap: 5 }, [
        this.action("Checkout commit", "checkoutCommit"), this.action("Cherry-pick", "cherryPick"),
        this.action("Revert", "revert"), this.action("Reset…", "reset"),
      ]),
      ui.divider(),
      detail.error && note(detail.error, "status-danger"),
      ui.row({ w: "full", align: "center", gap: 6 }, [
        ui.text(total ? `${files?.files.length} files · +${total.added} −${total.removed}` : "Files changed",
          { weight: "medium", grow: 1 }),
        this.button("Full patch", () => this.showPatch()),
      ]),
      files?.truncated && note("Showing the first 500 changed files.", "status-warning"),
      !files && !detail.error && note("Loading changed files…"),
      files && !files.files.length && note("No file changes recorded."),
      files && ui.virtualList({
        key: "files", w: "full", scrollY: false, count: files.files.length, estimatedRowHeight: 40, version,
        renderRow: i => {
          const file = files.files[i]!
          const path = file.previousPath ? `${file.previousPath} → ${file.path}` : file.path
          return ui.row({
            role: "button", label: path, w: "full", py: 9, gap: 6, align: "center",
            hover: "surface-hover", onPress: () => this.showPatch(file),
          }, [
            ui.text(file.status, { size: 11, color: "text-weak" }),
            ui.text(path, { size: 12, mono: true, grow: 1, shrink: true, truncate: true, help: path }),
            note(file.binary ? "Binary" : `+${file.additions ?? 0} −${file.deletions ?? 0}`),
          ])
        },
      }),
    ])
  }

  private diff(patch: Patch, version: string) {
    const lines = patch.lines
    return ui.col({ grow: 1, shrink: true, w: "full", gap: 8 }, [
      ui.row({ w: "full", gap: 8, px: 10, align: "center" }, [
        this.button("← Files", () => { this.patch = undefined; this.changed.Fire() }),
        ui.text(patch.title, { mono: true, truncate: true, shrink: true, help: patch.title }),
      ]),
      patch.truncated && note("Diff truncated at 256 KiB.", "status-warning"),
      patch.error ? note(patch.error, "status-danger")
        : !lines ? note("Loading diff…")
        : patch.binary ? note("Binary file — no text diff available.")
        : !lines.length ? note("No textual changes to display.")
        : ui.virtualList({
          key: "patch", w: "full", grow: 1, version, count: lines.length,
          estimatedRowHeight: 18, renderRow: i => diffLine(lines[i]!),
        }),
    ])
  }

  /**
   * Working-tree files in a bounded scrollable list, so every changed
   * file (up to the server cap) can be reached by scrolling without the
   * list growing to crowd the commit graph out of the panel.
   */
  private statusFiles(files: readonly GitStatusFile[], version: string) {
    return ui.col({ w: "full", gap: 4 }, [
      ui.virtualList({
        key: "status-files", w: "full", maxH: 150, scrollY: true, count: files.length,
        estimatedRowHeight: 22, version,
        rowKey: i => `${files[i]!.indexStatus}${files[i]!.worktreeStatus} ${files[i]!.path}`,
        renderRow: i => this.statusFileRow(files[i]!),
      }),
      files.length >= STATUS_FILES_LIMIT &&
        note(`Showing the first ${STATUS_FILES_LIMIT} files.`, "status-warning"),
    ])
  }

  private statusFileRow(file: GitStatusFile) {
    const path = file.previousPath ? `${file.previousPath} → ${file.path}` : file.path
    const badge = (code: string) => code === "" ? undefined : ui.text(code, {
      size: 10, mono: true, w: 12, color: ui.hex(STATUS_CODE_COLORS[code] ?? "#8d8d8d"),
    })
    return ui.row({ w: "full", gap: 6, align: "center" }, [
      badge(file.indexStatus),
      badge(file.worktreeStatus),
      ui.text(path, {
        size: 11, mono: true, grow: 1, shrink: true, truncate: true,
        help: `Staged: ${file.indexStatus || "none"} · Unstaged: ${file.worktreeStatus || "none"}`,
      }),
    ])
  }

  private viewSwitcher() {
    const view = this.view()
    return ui.row({ w: "full", px: 10, gap: 8 }, [
      ui.select({
        key: "view-switcher",
        value: view,
        options: [
          { value: "history", label: "Git Graph" },
          { value: "issues", label: "Issues" },
        ],
        onChange: event => this.setView(event.value as PanelView),
      }),
    ])
  }

  private issuesView(version: string) {
    const query = this.issueEditor.Text().trim().toLowerCase()
    const issues = query ? this.issuesItems.filter(issue =>
      [issue.title, issue.author, ...issue.labels.map(label => label.name), `#${issue.number}`]
        .join(" ").toLowerCase().includes(query)) : this.issuesItems
    const sorts: Record<IssueSort, string> = {
      created: "Date created", updated: "Recently updated", comments: "Most commented",
    }
    return ui.col({ w: "full", grow: 1, shrink: true, gap: 8, px: 10 }, [
      ui.field({
        key: "issue-search", editor: this.issueEditor, placeholder: "Search issues",
        clearable: true, w: "full",
      }),
      ui.row({ w: "full", wrap: true, gap: 5, align: "center" }, [
        ui.box({ border: ui.hex("#45454f"), radius: 20, px: 2, py: 2 }, [
          ui.row({ gap: 2, align: "center" }, [
            this.issueStateSegment("Open", this.issuesCounts.open, this.issueState === "open",
              "#42be65", () => this.setIssueState("open")),
            this.issueStateSegment("Closed", this.issuesCounts.closed, this.issueState === "closed",
              "#a371f7", () => this.setIssueState("closed")),
          ]),
        ]),
        ui.row({ grow: 1, shrink: true }),
        this.button("Refresh", () => { void this.fetchIssues() }, this.issuesLoading),
        this.button(`Sort: ${sorts[this.issueSort]}`, () => this.setIssueSort(), this.issuesLoading),
      ]),
      this.issuesRepo && note(`${this.issuesRepo.owner}/${this.issuesRepo.repo}`),
      this.issuesLoading && note("Loading issues…"),
      !this.issuesLoading && !!this.issuesError && note(this.issuesError, "status-danger"),
      !this.issuesLoading && !this.issuesError && !this.issuesRepo &&
        note("This repository has no GitHub remote, so its issues cannot be loaded."),
      !this.issuesLoading && !this.issuesError && !!this.issuesRepo && !issues.length &&
        note(query ? "No issues match your search." : "No issues found."),
      issues.length > 0 && ui.virtualList({
        key: `issues:${this.issueState}:${this.issueSort}`, w: "full", grow: 1, version,
        count: issues.length, estimatedRowHeight: 56,
        renderRow: i => this.issueRow(issues[i]!),
      }),
    ])
  }

  private issueRow(issue: Issue) {
    return ui.row({
      role: "button", label: `#${issue.number} ${issue.title}`, w: "full", py: 8, gap: 8, align: "center",
      hover: "surface-hover", press: "surface-press", onPress: () => this.openLink(issue.url),
    }, [
      ui.text(`#${issue.number}`, { size: 11, color: "text-interactive", w: 44, help: issue.url }),
      ui.col({ grow: 1, shrink: true, gap: 3 }, [
        ui.text(issue.title, { size: 12, weight: "medium", wrap: true, selectable: true }),
        ui.row({ w: "full", wrap: true, gap: 5, align: "center" }, [
          ui.rich([
            issue.author, " · ", formatCommitDateLabel(issue.updatedAt),
            issue.comments > 0 && ` · ${issue.comments} comment${issue.comments === 1 ? "" : "s"}`,
          ], { size: 11, color: "text-weak" }),
          ...issue.labels.map(label => {
            const { background, text } = issueLabelColors(label.color)
            return ui.box({ fill: ui.hex(background), radius: 8, px: 6, py: 1 }, [
              ui.text(label.name, { size: 10, color: ui.hex(text) }),
            ])
          }),
        ]),
      ]),
    ])
  }

  render(view: View, props: PanelProps) {
    const version = `${props.sessionId}:${props.width}:${this.changed.Version()}:${this.editor.Version()}` +
      `:${this.issueEditor.Version()}:${this.viewStore.Version()}`
    return view.Memo("git-graph", version, () => ui.col({
      w: "full", h: "full", py: 10, gap: 8, fill: "bg-base",
    }, [
      this.viewSwitcher(),
      !!this.error && note(this.error, "status-danger"),
      this.busy && note("Git action in progress…"),
      this.view() === "issues" ? this.issuesView(version)
        : this.patch ? this.diff(this.patch, version)
        : this.detail ? this.files(this.detail, version)
        : this.history(props.width, version),
    ]))
  }
}
