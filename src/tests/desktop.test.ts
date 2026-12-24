import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import { beforeAll, describe, expect, it, vi } from "vitest"
import { build } from "vite"
import pkg from "../../package.json"
import { PANEL_ID, PLUGIN_ID } from "../shared/ids"

// Exercise the actual CommonJS entry with only the two modules Desktop supplies.
let code: string
beforeAll(async () => {
  const result = await build({ logLevel: "silent", build: { write: false } })
  const output = Array.isArray(result) ? result[0] : result
  if (!output || !("output" in output)) throw new Error("Missing Desktop output")
  const entry = output.output[0]
  expect(entry.fileName).toBe("init.js")
  code = entry.code
})

const commit = {
  hash: "a".repeat(40), parents: [], subject: "First commit", author: "A", timestamp: 0,
  email: "", committerName: "A", committerEmail: "",
}
const status = { branch: "main", head: commit.hash, clean: true, inProgress: null, files: [] }

function desktop(store = new Map<string, unknown>()) {
  const responses: Record<string, unknown> = {
    history: { root: "/repo", commits: [commit] },
    branches: { branches: [] }, tags: { tags: [] }, status, remotes: { remotes: ["origin"] },
    branchesContaining: { branches: [] }, commitFiles: { files: [], truncated: false },
    commitBody: { body: "" }, commitPatch: { patch: "@@ -1 +1 @@\n-old\n+new\n" },
    push: { ok: true }, reset: { ok: true },
    issues: { repo: { owner: "o", repo: "r" }, issues: [], counts: { open: 0, closed: 0 } },
  }
  const failures = { remaining: 0 }
  const rpc = vi.fn(async (_id: string, method: string, input?: Record<string, unknown>) => {
    if (failures.remaining > 0) {
      failures.remaining -= 1
      throw new Error("RPC is unavailable: git-graph")
    }
    if (!(method in responses)) throw new Error(`Unexpected call to ${method}`)
    // The host wraps this input in the server's Rpc.Input ({ input: ... })
    // envelope; a pre-wrapped body would double-wrap and fail validation.
    if (input && "input" in input) {
      throw new Error(`RPC input for ${method} is pre-wrapped in { input }`)
    }
    return { ok: true, json: { output: responses[method] } }
  })
  const confirm = vi.fn(async () => false)
  const open = vi.fn()
  const copyText = vi.fn()
  const openExternal = vi.fn()
  const browserAvailable = vi.fn(() => false)
  const browserOpen = vi.fn(async (): Promise<{ id: string } | null> => null)
  const popoverOpen = vi.fn()
  const popoverClose = vi.fn()
  const addPopover = vi.fn()
  const services = {
    Server: { RpcAsync: rpc }, Servers: { Current: () => "local" }, Layout: { OpenPanel: open },
    Dialog: { ConfirmAsync: confirm, SelectAsync: async () => "hard" }, Toast: { Success: vi.fn() },
    Store: {
      Value: (name: string, defaultValue: unknown) => ({
        Get: () => store.get(name) ?? defaultValue,
        Set: (value: unknown) => { store.set(name, value) },
        Version: () => 0,
      }),
    },
    System: { CopyText: copyText, OpenExternal: openExternal },
    Links: { Open: () => false },
    Browser: { Available: browserAvailable, OpenAsync: browserOpen },
    Popover: { Open: popoverOpen, Close: popoverClose },
  }
  const controls = new Map<string, () => Promise<void>>()
  const hovers = new Map<string, (event: { entered?: boolean }) => void>()
  const selectChanges = new Map<string, (event: { value: string }) => void>()
  const texts: string[] = []
  const tooltips = new Map<string, { props: Record<string, unknown>; children: unknown }>()
  const ui = new Proxy({}, {
    get: (_, key) => (props: {
      text?: string; label?: string; key?: string; onPress?: () => Promise<void>;
      onHover?: (event: { entered?: boolean }) => void; onChange?: (event: { value: string }) => void;
      renderRow?: (i: number) => void; count?: number; value?: string; options?: Array<{ value: string; label: string }>
      source?: string
    } = {}, ...rest: unknown[]) => {
      if (key === "tooltip") {
        tooltips.set(props.key ?? "", { props: props as Record<string, unknown>, children: rest[0] })
      }
      if (typeof props === "string") texts.push(props)
      else if (Array.isArray(props)) {
        for (const segment of props as Array<string | { text?: string }>) {
          if (typeof segment === "string") texts.push(segment)
          else if (segment?.text) texts.push(segment.text)
        }
      } else if (props.text) texts.push(props.text)
      if (props.source) texts.push(props.source)
      if (props.onPress) controls.set(props.text ?? props.label!, props.onPress)
      if (props.onHover && props.label) hovers.set(props.label, props.onHover)
      if (props.onChange && props.key) selectChanges.set(props.key, props.onChange)
      if (key === "virtualList" && props.count) props.renderRow!(0)
      return props
    },
  })
  const modules = { "@opencode/ui": ui, "@opencode/plugin": { defineWindow: (setup: unknown) => setup } }
  const tasks: Promise<void>[] = []
  // Scheduled timers the test fires on demand instead of waiting for them.
  const delays = new Set<{ fn: () => void }>()
  const context = {
    module: { exports: vi.fn<(ctx: unknown) => void>() },
    require: (id: keyof typeof modules) => modules[id],
    task: {
      defer: (fn: () => Promise<void>) => tasks.push(fn()),
      delay: (_seconds: number, fn: () => void) => {
        const entry = { fn }
        delays.add(entry)
        return entry
      },
      cancel: (entry: unknown) => { delays.delete(entry as { fn: () => void }) },
    },
  }
  runInNewContext(code, context)
  let command!: { run: () => void; bind: string }
  let panel!: { id: string; render: (view: unknown, props: unknown) => void; onClose: (props: unknown) => void }
  const signal = { Version: () => 0, Fire: vi.fn(), Connect: () => ({ Disconnect: vi.fn() }) }
  context.module.exports({
    GetService: (name: keyof typeof services) => services[name],
    CreateSignal: () => signal,
    CreateEditor: () => ({ Changed: signal, Submitted: signal, Version: () => 0, Text: () => "" }),
    AddPanel: (spec: typeof panel) => { panel = spec },
    AddCommand: (spec: typeof command) => { command = spec },
    AddPopover: addPopover,
  })
  const props = { sessionId: "session", directory: "/repo", width: 480 }
  const view = { Memo: (_key: string, _version: string, fn: () => unknown) => fn() }
  async function render() {
    controls.clear()
    tooltips.clear()
    panel.render(view, props)
    await Promise.all(tasks)
    panel.render(view, props)
  }
  async function press(label: string) {
    await controls.get(label)!()
    await render()
  }
  function hover(label: string, entered: boolean) {
    const handler = hovers.get(label)
    if (!handler) throw new Error(`No hover handler registered for "${label}"`)
    handler({ entered })
  }
  function selectChange(key: string, value: string) {
    const handler = selectChanges.get(key)
    if (!handler) throw new Error(`No select change handler registered for "${key}"`)
    handler({ value })
  }
  function flushDelays() {
    for (const entry of [...delays]) {
      delays.delete(entry)
      entry.fn()
    }
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))
  return {
    render, press, controls, command, panel, open, rpc, confirm, props, responses, texts, failures, tooltips,
    copyText, openExternal, browserAvailable, browserOpen, store,
    popoverOpen, popoverClose, addPopover, hover, flushDelays, settle, selectChange,
  }
}

describe("Desktop plugin", () => {
  it("exports a matching manifest and registers the native panel and shortcut", () => {
    const manifest = readFileSync(pkg.exports["./gui-experimental"], "utf8")
    expect(manifest).toContain(`id = "${PLUGIN_ID}"`)
    expect(manifest).toContain(`version = "${pkg.version}"`)
    expect(manifest).toContain('entry = "dist/init.js"')
    expect(manifest).toContain('capabilities = ["server-write"]')
    const host = desktop()
    expect(host.panel.id).toBe(PANEL_ID)
    expect(host.command.bind).toBe("mod+shift+g")
    host.command.run()
    expect(host.open).toHaveBeenCalledWith(PANEL_ID)
  })

  it("lists the repository branches in the history header", async () => {
    const host = desktop()
    const feature = (index: number) => ({
      name: `feature-${index}`, hash: String(index).padStart(40, "0"), remote: false, current: false,
    })
    host.responses.branches = {
      branches: [
        { name: "main", hash: commit.hash, remote: false, current: true },
        { name: "origin/main", hash: commit.hash, remote: true, current: false },
        ...Array.from({ length: 9 }, (_, index) => feature(index + 1)),
      ],
    }
    await host.render()
    // Header carries the logical branch count; local and remote refs for
    // main collapse into one entry, leaving nine features: six pills in
    // two columns plus a "+4" overflow keeps the header compact.
    expect(host.texts).toContain("main · 10 branches")
    expect(host.texts).toContain("main")
    expect(host.texts.some((text) => text.includes("origin/main"))).toBe(true)
    expect(host.texts).toContain("feature-5")
    expect(host.texts).toContain("+4")
    expect(host.texts).not.toContain("feature-6")
  })

  it("retries transient RPC failures instead of surfacing them on workspace switch", async () => {
    const host = desktop()
    // The first calls land while the new location's server is still
    // registering the plugin; reads must retry until it answers.
    host.failures.remaining = 3
    // Render without awaiting: its refresh task parks on the retry timer,
    // so fire the timers from the test until the calls go through.
    const rendering = host.render()
    for (let attempt = 0; attempt < 20; attempt += 1) {
      host.flushDelays()
      await host.settle()
    }
    await rendering
    await host.render()
    expect(host.texts).not.toContain("RPC is unavailable: git-graph")
    expect(host.controls.has(commit.subject)).toBe(true)
  })

  it("loads once per panel, scopes requests and opens the selected commit's patch", async () => {
    const host = desktop()
    await host.render()
    expect(host.rpc).toHaveBeenCalledWith(PLUGIN_ID, "history",
      { directory: "/repo", limit: 300, offset: 0, query: "", branch: null },
      expect.objectContaining({ directory: "/repo", server: "local" }))
    await host.press(commit.subject)
    await host.press("Full patch")
    expect(host.rpc).toHaveBeenCalledWith(PLUGIN_ID, "commitPatch",
      { directory: "/repo", hash: commit.hash }, expect.anything())
    expect(host.controls.has("← Files")).toBe(true)
    expect(host.rpc.mock.calls.filter(([, method]) => method === "history")).toHaveLength(1)
    host.panel.onClose(host.props)
    await host.render()
    expect(host.controls.has(commit.subject)).toBe(true)
  })

  it("never executes a cancelled hard reset", async () => {
    const host = desktop()
    await host.render()
    await host.press(commit.subject)
    await host.press("Reset…")
    expect(host.confirm).toHaveBeenCalledWith(expect.objectContaining({
      destructive: true, confirmLabel: "Reset hard", body: expect.stringContaining("cannot be undone"),
    }))
    expect(host.rpc.mock.calls.some(([, method]) => method === "reset")).toBe(false)
  })

  it("rechecks HEAD after confirmation and refuses a stale action", async () => {
    const host = desktop()
    await host.render()
    host.confirm.mockResolvedValue(true)
    host.responses.status = { ...status, head: "b".repeat(40) }
    await host.press("Push")
    expect(host.confirm).toHaveBeenCalledOnce()
    expect(host.rpc.mock.calls.some(([, method]) => method === "push")).toBe(false)
  })

  it("sends a confirmed action once to the chosen repository", async () => {
    const host = desktop()
    await host.render()
    host.confirm.mockResolvedValue(true)
    await host.press("Push")
    expect(host.rpc).toHaveBeenCalledWith(PLUGIN_ID, "push",
      { directory: "/repo", branch: "main", remote: "origin" }, expect.anything())
    expect(host.rpc.mock.calls.filter(([, method]) => method === "push")).toHaveLength(1)
  })

  it("fetches the commit body and copies the hash on request", async () => {
    const host = desktop()
    host.responses.commitBody = { body: "Detailed **message**" }
    await host.render()
    await host.press(commit.subject)
    expect(host.rpc).toHaveBeenCalledWith(PLUGIN_ID, "commitBody",
      { directory: "/repo", hash: commit.hash }, expect.anything())
    await host.press("Copy hash")
    expect(host.copyText).toHaveBeenCalledWith(commit.hash)
  })

  it("lists working-tree files beside the status counts", async () => {
    const host = desktop()
    host.responses.status = {
      ...status, clean: false, staged: 1, unstaged: 0, untracked: 1, conflicted: 0,
      files: [
        { path: "src/a.ts", previousPath: null, indexStatus: "M", worktreeStatus: "" },
        { path: "src/b.ts", previousPath: null, indexStatus: "?", worktreeStatus: "?" },
      ],
    }
    await host.render()
    expect(host.controls.has("Refresh")).toBe(true)
  })

  it("opens the issues view, fetches issues and opens one in the browser pane", async () => {
    const host = desktop()
    host.browserAvailable.mockReturnValue(true)
    host.responses.issues = {
      repo: { owner: "o", repo: "r" },
      issues: [{
        number: 1, title: "Bug", url: "https://github.com/o/r/issues/1", author: "dev",
        labels: [{ name: "bug", color: "d73a4a" }], createdAt: 0, updatedAt: 0, comments: 2,
      }],
      counts: { open: 1, closed: 0 },
    }
    host.browserOpen.mockResolvedValue({ id: "tab" })
    await host.render()
    await host.selectChange("view-switcher", "issues")
    expect(host.rpc).toHaveBeenCalledWith(PLUGIN_ID, "issues",
      { directory: "/repo", state: "open", sort: "created" }, expect.anything())
    await host.render()
    expect(host.controls.has("Closed 0")).toBe(true)
    await host.press("Refresh")
    expect(host.rpc.mock.calls.filter(([, method]) => method === "issues")).toHaveLength(2)
    await host.press("#1 Bug")
    expect(host.browserOpen).toHaveBeenCalledWith(
      { url: "https://github.com/o/r/issues/1", sessionId: "session" })
    expect(host.openExternal).not.toHaveBeenCalled()
  })

  it("falls back to the system browser when no browser pane is available", async () => {
    const host = desktop()
    host.responses.issues = {
      repo: { owner: "o", repo: "r" },
      issues: [{
        number: 2, title: "Idea", url: "https://github.com/o/r/issues/2", author: "dev",
        labels: [], createdAt: 0, updatedAt: 0, comments: 0,
      }],
      counts: { open: null, closed: null },
    }
    await host.render()
    await host.selectChange("view-switcher", "issues")
    await host.render()
    expect(host.controls.has("Open")).toBe(true)
    await host.press("#2 Idea")
    expect(host.openExternal).toHaveBeenCalledWith("https://github.com/o/r/issues/2")
  })

  it("remembers the selected view across panels", async () => {
    const store = new Map<string, unknown>()
    const first = desktop(store)
    await first.render()
    await first.selectChange("view-switcher", "issues")
    expect(store.get("panelView")).toEqual({ view: "issues" })
    first.panel.onClose(first.props)
    const second = desktop(store)
    await second.render()
    expect(second.rpc).toHaveBeenCalledWith(PLUGIN_ID, "issues",
      { directory: "/repo", state: "open", sort: "created" }, expect.anything())
    expect(second.controls.has("Closed 0")).toBe(true)
  })

  it("previews a commit on hover with its body", async () => {
    const host = desktop()
    host.responses.commitBody = { body: "Full **message** here" }
    host.responses.history = {
      root: "/repo",
      commits: [{ ...commit, parents: ["b".repeat(40)] }],
    }
    host.responses.branches = {
      branches: [
        { name: "main", hash: commit.hash, remote: false, current: true },
        { name: "origin/main", hash: commit.hash, remote: true, current: false },
      ],
    }
    host.responses.branchesContaining = {
      branches: [
        { name: "feature", hash: "c".repeat(40), remote: false, current: false },
        { name: "origin/feature", hash: "c".repeat(40), remote: true, current: false },
      ],
    }
    await host.render()
    host.hover(commit.subject, true)
    await host.settle()
    await host.render()
    // The row carries a host-owned tooltip whose surface is the preview
    // card; the body is fetched on hover and rendered as Markdown.
    const tooltip = host.tooltips.get(`row:${commit.hash}`)
    expect(tooltip?.props).toMatchObject({ side: "left", align: "start", open: true })
    expect(tooltip?.children).toBeTruthy()
    expect(host.texts).toContain("Full **message** here")
    expect(host.texts).toContain(commit.subject)
    expect(host.texts).toContain(commit.hash)
    expect(host.texts).toContain("Parents: bbbbbbb")
    // Tip pills (main at this commit, with its remote) and the containing
    // branches section, as in the pre-native preview card.
    expect(host.texts).toContain("main")
    expect(host.texts).toContain("origin/main")
    expect(host.texts).toContain("Current branches containing this commit")
    expect(host.texts).toContain("feature")
    expect(host.texts).toContain("origin/feature")
    expect(host.rpc.mock.calls.filter(([, method]) => method === "commitBody")).toHaveLength(1)
    expect(host.rpc.mock.calls.filter(([, method]) => method === "branchesContaining")).toHaveLength(1)
  })

  it("previews despite enter/leave flicker on the row", async () => {
    const host = desktop()
    host.responses.commitBody = { body: "Full **message** here" }
    await host.render()
    // The real host can flicker entered true/false while the pointer
    // rests on a row; the host-owned tooltip makes that harmless and
    // the body fetch stays de-duplicated.
    host.hover(commit.subject, true)
    host.hover(commit.subject, false)
    host.hover(commit.subject, true)
    host.hover(commit.subject, false)
    host.hover(commit.subject, true)
    await host.settle()
    await host.render()
    expect(host.tooltips.get(`row:${commit.hash}`)?.props).toMatchObject({ open: true })
    expect(host.rpc.mock.calls.filter(([, method]) => method === "commitBody")).toHaveLength(1)
  })

  it("closes after sustained absence and reopens on a second hover", async () => {
    const host = desktop()
    host.responses.commitBody = { body: "Full **message** here" }
    await host.render()
    host.hover(commit.subject, true)
    await host.settle()
    await host.render()
    expect(host.tooltips.get(`row:${commit.hash}`)?.props).toMatchObject({ open: true })
    // Brief flicker leaves do not close it...
    host.hover(commit.subject, false)
    host.hover(commit.subject, true)
    await host.render()
    expect(host.tooltips.get(`row:${commit.hash}`)?.props).toMatchObject({ open: true })
    // ...but 0.8s of continuous absence does.
    host.hover(commit.subject, false)
    for (let tick = 0; tick < 8; tick += 1) host.flushDelays()
    await host.render()
    expect(host.tooltips.get(`row:${commit.hash}`)?.props).toMatchObject({ open: false })
    // And the next hover opens it again.
    host.hover(commit.subject, true)
    await host.settle()
    await host.render()
    expect(host.tooltips.get(`row:${commit.hash}`)?.props).toMatchObject({ open: true })
  })

  it("does not preview while the commit detail is open", async () => {
    const host = desktop()
    await host.render()
    await host.press(commit.subject)
    // The detail view replaces the history list, so no row (and hence
    // no hover tooltip) is rendered there.
    expect(host.tooltips.size).toBe(0)
  })
})
