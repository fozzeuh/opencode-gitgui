# OpenCode Git Graph

Browse a repository's Git history as an interactive graph, inspect commits and
diffs, and run common Git actions from **OpenCode Desktop**.

> **Compatibility:** Version 0.3.0 targets OpenCode Desktop 2.6.1 (GUI contract
> 1.21). Desktop now requires a `plugin.toml` manifest. The older 0.1.x
> SolidJS bundle is ignored by this version of Desktop.

![OpenCode Git Graph showing branches, commits, and repository actions](docs/assets/git-graph.png)

## Features

- Visualize local and remote branches, merges, tags, and the current `HEAD`.
- Search commit messages or hashes, filter by branch, and load more history.
- Read relative commit ages ("2h ago", "Yesterday") in the history rows.
- Hover over a commit to preview its message. Select it to read the Markdown
  description, copy the hash or message, and inspect changed files and diffs.
- View syntax-highlighted diffs for common programming languages.
- Check working-tree status, including the list of changed and untracked
  files, and recover from cherry-pick or revert conflicts.
- Refresh repository data or fetch all configured remotes.
- Check out branches or commits; cherry-pick, revert, reset, push, and pull.
- Browse the repository's GitHub issues (counts, search, sort, coloured
  labels) in a second panel view, and open them in the browser pane.
- Link authors and committers to their GitHub profile when the commit email
  is a GitHub noreply address.

Git history browsing is read-only. Git write actions run only when explicitly
requested and are confirmed in the UI. Checkout does not overwrite local
changes, push never forces, and pull is fast-forward only. The issues view
reads only public GitHub API data without credentials; private repositories
and rate limits surface as errors, never as prompts for a token.

## Requirements

- OpenCode Desktop V2 with support for manifest-based GUI plugins.
- Git installed and available on the `PATH` used by OpenCode.
- Node.js `22.12` or newer (required by the package).

## Install

Add the npm package to your **global** `opencode.json` or `opencode.jsonc`
(usually in `~/.config/opencode/`). For a local checkout, follow
[Development](#development).

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-git-graph-gui"]
}
```

If the file already has a `plugins` list, add the package name to that list and
keep the other settings. Replace any previous Git Graph entry so that only one
copy loads. If you pin versions, use `opencode-git-graph-gui@0.3.0` for
Desktop 2.6.1.

Desktop may ask you to enable Git Graph and approve `server-write`,
the capability required for all calls to the Git RPC, including reads. You can
also enable or reload it in **Settings → Extensions → Plugins**.

Open a repository session and launch **Git Graph** from the side-panel `+` menu
or the command palette (`Git Graph: Open panel`, `⌘⇧G` on macOS /
`Ctrl+Shift+G` on Windows and Linux). Select a commit to view its
message, changed files and actions. Open a file or **Full patch**, then use
**← Files** and **← History** to return. Switch to **Issues** with the menu
at the top of the panel to browse the repository's GitHub issues; the last
view you picked is remembered across tabs and sessions.

To check that OpenCode detects the plugin, run:

```bash
opencode plugin list
opencode api get '/api/plugin/gui?id=git-graph'
```

On macOS, if the `opencode` command is not on your `PATH`, you can use the CLI
bundled with the Desktop app:

```bash
/Applications/OpenCode.app/Contents/Resources/opencode-cli plugin list
```

## Safety and scope

- Every write action requires confirmation. Destructive actions, including hard
  reset and aborting a cherry-pick or revert, show an additional warning.
- The plugin never forces a checkout over local changes or force-pushes.
- Pull uses fast-forward-only mode. Diverged branches are left unchanged.
- Branch deletion, merge, rebase, stash, tag management, and remote
  configuration are not currently supported.
- Fetch does not prune stale remote-tracking branches.
- The working-tree list shows up to 500 entries. Commit descriptions are
  limited to 16,384 characters, including when copied. Wait for the message
  to load before copying it.
- Opening or restoring **Issues** sends the repository owner and name to
  GitHub without credentials, preferring `upstream` over `origin`. Private
  repositories are inaccessible and unauthenticated rate limits apply.
  Search filters the first 100 results locally after removing pull requests,
  so the list can be shorter than the repository-wide counts.
- Profile links are inferred from GitHub noreply addresses in commit metadata.
  They do not verify the author's identity.

## Development

```bash
git clone https://github.com/fozzeuh/opencode-gitgui.git
cd opencode-gitgui
npm ci
npm run check
```

For local development, `npm run check` includes the build. To rebuild only the
window code, run:

```bash
npm run build
```

Point the global configuration at the checkout's **`src` directory**. This
loads `index.ts`, `rpc.ts` and `plugin.toml` directly and avoids a cached
`./gui-experimental` export when upgrading an existing checkout.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["/absolute/path/to/opencode-gitgui/src"]
}
```

Run `npm run dev` to rebuild `src/dist/init.js` when files change. Vite compiles
the TypeScript window entry in `src/gui/init.ts` to CommonJS, leaving
`@opencode/plugin` and `@opencode/ui` for Desktop to provide. Desktop can ask
for approval again when the plugin files change. `npm run check` runs separate
server and window type checks, linting, tests, and the production build.

## Links

- [npm package](https://www.npmjs.com/package/opencode-git-graph-gui)
- [Changelog](docs/changelog.md)
- [Report a bug](https://github.com/fozzeuh/opencode-gitgui/issues)
- [MIT License](LICENSE)
