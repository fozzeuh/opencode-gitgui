import ui from "@opencode/ui"

/** Everything the hover preview needs; built per history row. */
export interface PreviewData {
  readonly hash: string
  readonly subject: string
  readonly byline: string
  /** Exact commit date, shown as the byline's tooltip. */
  readonly date: string
  readonly refs: string
  readonly body: string
}

function note(text: string, color: SemanticToken = "text-weak") {
  return ui.text(text, { color, size: 12, wrap: true, selectable: true })
}

/**
 * The hover preview card: full subject, author and age, hash, refs and the
 * commit body rendered by the host's native Markdown. Read-only by design —
 * copy actions and the whole-commit file list live in the detail view.
 */
export function commitPreviewNode(data: PreviewData): UiNode {
  return ui.col({ w: 400, gap: 6 }, [
    ui.text(data.subject, { weight: "semibold", size: 13, wrap: true, selectable: true }),
    ui.text(data.byline, { size: 11, color: "text-weak", wrap: true, help: data.date }),
    ui.text(data.hash, { size: 11, mono: true, color: "text-weak", wrap: true, selectable: true }),
    data.refs !== "" && note(data.refs, "text-interactive"),
    ui.divider(),
    data.body === "" ? note("No commit description.")
      : ui.markdown({ source: data.body, size: 12, w: "full" }),
  ])
}
