import plugin from "@opencode/plugin"
import { PANEL_ID } from "../shared/ids"
import { GitPanel } from "./panel"
import { commitPreviewNode, PREVIEW_POPOVER_ID, type PreviewData } from "./preview"

export default plugin.defineWindow((ctx) => {
  const layout = ctx.GetService("Layout")
  const servers = ctx.GetService("Servers")
  const panels = new Map<string, GitPanel>()

  ctx.AddPopover({
    id: PREVIEW_POPOVER_ID,
    title: "Commit preview",
    width: 440,
    render: (_view, props) => {
      const data = props.data as PreviewData | undefined
      return data ? commitPreviewNode(data) : null
    },
  })

  function close(props: PanelProps) {
    panels.get(props.sessionId)?.dispose()
    panels.delete(props.sessionId)
  }

  ctx.AddCommand({
    id: "open",
    title: "Git Graph: Open panel",
    keywords: "git graph history commits branches",
    bind: "mod+shift+g",
    requiresSession: true,
    run: () => layout.OpenPanel(PANEL_ID),
  })

  ctx.AddPanel({
    id: PANEL_ID,
    title: "Git Graph",
    description: "Browse branches, commits and diffs",
    order: 55,
    icon: "branch",
    closed: { title: "Git Graph", icon: "branch" },
    mobile: { title: "Git Graph", order: 55, kind: "menu", icon: "branch" },
    onClose: close,
    render(view, props) {
      const server = servers.Current()
      if (!server) return null
      let panel = panels.get(props.sessionId)
      if (!panel || panel.directory !== props.directory || panel.server !== server) {
        close(props)
        panel = new GitPanel(ctx, server, props.directory, props.sessionId)
        panels.set(props.sessionId, panel)
        const current = panel
        task.defer(() => current.refresh())
      }
      return panel.render(view, props)
    },
  })
})
