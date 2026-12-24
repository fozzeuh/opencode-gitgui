import ui from "@opencode/ui"

/** A branch label with its resolved color, for pill rendering in the preview. */
export interface PreviewBranch {
  readonly name: string
  readonly remotes: readonly string[]
  readonly color: string
  readonly current: boolean
}

/** Everything the hover preview needs; built per history row. */
export interface PreviewData {
  readonly hash: string
  readonly subject: string
  /** Author, relative age and exact date on one line. */
  readonly byline: string
  /** Short parent hashes, ready to join. */
  readonly parents: readonly string[]
  /** Branches whose tip is this commit. */
  readonly tips: readonly PreviewBranch[]
  /** Branches containing this commit, once fetched; undefined while loading. */
  readonly containing?: readonly PreviewBranch[]
  readonly body: string
}

function note(text: string, color: SemanticToken = "text-weak") {
  return ui.text(text, { color, size: 12, wrap: true, selectable: true })
}

/** A branch pill: colored dot and name, remote refs muted, current outlined. */
function branchPill(branch: PreviewBranch) {
  return ui.box({
    border: ui.hex(branch.color),
    fill: branch.current ? undefined : ui.hex("#2b3446"),
    radius: 4, px: 6, py: 2,
  }, [
    ui.row({ gap: 5, align: "center" }, [
      ui.box({ w: 7, h: 7, radius: 4, fill: ui.hex(branch.color) }),
      ui.text(branch.name, { size: 11, truncate: true }),
      branch.remotes.length > 0 && ui.text(branch.remotes.join(", "), {
        size: 11, color: "text-weak", truncate: true,
      }),
    ]),
  ])
}

function branchPills(branches: readonly PreviewBranch[]) {
  return ui.row({ w: "full", wrap: true, gap: 5, align: "center" }, branches.map(branchPill))
}

/**
 * The hover preview card, modeled on the pre-native preview: full subject,
 * author/age/exact date, full hash, parents, this commit's branch tips as
 * pills, the branches containing it as pills, then the description.
 * Read-only by design — copy actions and the whole-commit file list live
 * in the detail view (a hover surface dismisses on leave, so buttons in
 * it cannot be used reliably).
 */
export function commitPreviewNode(data: PreviewData): UiNode {
  return ui.col({ w: 400, gap: 8 }, [
    ui.text(data.subject, { weight: "semibold", size: 15, wrap: true, selectable: true }),
    ui.text(data.byline, { size: 12, color: "text-weak", wrap: true }),
    ui.text(data.hash, { size: 11, mono: true, color: "text-weak", wrap: true, selectable: true }),
    data.parents.length > 0 && note(`Parents: ${data.parents.join(", ")}`),
    data.tips.length > 0 && branchPills(data.tips),
    data.containing !== undefined && ui.col({ w: "full", gap: 6 }, [
      ui.text("Current branches containing this commit", { size: 12 }),
      data.containing.length > 0 ? branchPills(data.containing) : note("None"),
    ]),
    ui.divider(),
    ui.text("Description", { size: 12 }),
    data.body === "" ? note("No commit description.")
      : ui.markdown({ source: data.body, size: 12, w: "full" }),
  ])
}
