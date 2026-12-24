# Changelog

Chronological record of the work done on OpenCode Git Graph. The original brief
is kept verbatim in [initial-request.md](./initial-request.md).

## Phase 1 — Foundations and native integration

**Commit:** `f25dfc5` — `feat: initialiser le plugin Git Graph V2 (phase 1)`
**Date:** 2026-11-06

Goal: prove the plugin is loaded by OpenCode Desktop V2, that the panel opens,
and that GUI/server RPC works end to end.

Delivered:

- Project scaffold: strict TypeScript, SolidJS, Vite, Vitest, ESLint.
- Server plugin entry using `Plugin.define` from `@opencode/plugin`.
- GUI plugin entry using `Plugin.define` from `@opencode/plugin/gui`, built as a
  prebuilt CommonJS bundle (`dist/gui-experimental.cjs`).
- `Git Graph` side panel registered as `git-graph:graph`, pinned and not
  closable so it is always visible during validation.
- Panel launcher: side panel menu item and command palette entry
  (`Git Graph: Open panel`, `mod+shift+g`).
- Typed `ping` RPC proving the GUI → server → GUI round trip.
- Native i18n, icons, and layout primitives where available.
- Local installation documented and validated in OpenCode Desktop 2.2.5.

Verification: panel and RPC confirmed in the real Desktop application.

## Phase 2 — Repository reading, graph, and commit inspection

**Commit:** `3d77c09` — `feat: add multi-branch Git graph for OpenCode V2`
**Date:** 2026-11-06

Goal: turn the validated shell into a usable read-only Git graph.

### Git backend

- Safe Git CLI runner built on `node:child_process.spawn("git", args)` with
  `shell: false`; arguments are always passed separately.
- Absolute repository path validation, 10-second timeout, 4 MiB stdout cap.
- Commit history via `git log --all --topo-order` with a custom `%x00`/`%x1e`
  record format (hash, parents, author, timestamp, subject, refs).
- Pagination support: 50 commits per GUI page, 100 commits maximum per RPC call,
  offset capped at 10,000.
- Branch listing via `git for-each-ref`, including local branches, remote
  branches, and the checked-out branch.
- Branch membership via `git for-each-ref --contains=<hash>` to show which
  current branches contain the selected commit. Git does not record the branch a
  commit was created on, so this is the only correct interpretation.

### Graph engine

- Pure TypeScript lane layout, independent of SolidJS and unit tested.
- Stable lanes for parallel branches, visible parent edges, merge handling, and
  dangling edges for parents outside the loaded page.

### GUI

- Multi-branch commit list rendered with SVG lanes, nodes, and merge links.
- Commit rows show graph node, subject, author, date, and refs.
- Commit selection opens an inline detail card under the selected row with full
  hash, short hash, author, date, parents, and containing branches.
- Detail card height is measured from its content with `ResizeObserver`; the
  graph shifts rows by the real height instead of reserving a fixed block.
- Branch list and containing-branch list combine a local branch and its remote
  counterpart when the name and commit match (for example `main · origin/main`),
  matching VS Code Git Graph's default behaviour. Divergent remote branches stay
  separate, and `origin/HEAD` is ignored.
- Branch colors follow the visible graph lane when the branch tip is loaded,
  otherwise a stable palette color.
- Manual refresh, loading and error states, and a **Load more** button.

### Tests and quality

- Unit tests for the Git log and branch parsers, branch label combination, and
  graph layout.
- Integration tests against temporary repositories: multiple branches, a
  feature-only commit, remote refs, pagination, and containing-branch queries.
- No test touches a personal development repository.

### Documentation and language

- README rewritten in English.
- UI strings, Git errors, and commit messages moved to English.
- This `docs/` directory added with the initial request and this changelog.

Verification: `npm run check` passes (typecheck, lint, 13 tests, build);
OpenCode configuration reloaded and the panel checked in Desktop.

## Phase 3 — Commit file visualization

**Date:** 2026-11-07

Goal: show which files a selected commit changed, without leaving the graph.

### Git backend

- New `commitFiles` RPC method and `readCommitFiles` reader.
- Files and statuses come from `git diff-tree -r -M --name-status -z`; line
  counts and binary detection come from the matching `--numstat -z` output.
- NUL-separated parsing keeps paths with spaces, tabs, or newlines intact.
- Merge commits are compared against their first parent; root commits use
  `--root` so their initial files are listed.
- Rename and copy detection is enabled with `-M`; the response keeps the
  previous path alongside the new one.
- Status mapping covers added, modified, deleted, renamed, copied, type-changed,
  and unknown records.
- Each request returns at most 500 files with a `truncated` flag, on top of the
  existing 10-second timeout and 4 MiB output cap.
- New `commitFileDiff` RPC method and `readCommitFileDiff` reader.
- Diffs use `git diff` against the first parent, or `git show` for root commits,
  with three lines of context.
- Renamed and copied files pass both paths to Git so the patch keeps its rename
  metadata.
- Patches are capped at 256 KiB with a `truncated` flag; binary files are
  detected from Git's output.

### GUI

- The commit detail card now includes a **Files changed** section.
- Header shows the file count and total additions/deletions.
- Each file row shows a colored status badge, the path (with `old → new` for
  renames), and its additions/deletions or a **Binary** marker.
- File rows are clickable and keyboard accessible; selecting one opens its
  unified diff below the list.
- The diff viewer colors additions, deletions, and hunk headers, scrolls
  independently, and handles binary, empty, truncated, and error states.
- Long file lists scroll inside the detail card so the graph layout stays
  stable; truncation is called out explicitly.
- Files and containing branches are fetched independently, so one failure does
  not hide the other section.
- New English i18n strings for the file and diff sections.

### Tests

- Unit tests for the NUL-separated name-status and numstat parsers, including
  renames, binary files, and malformed records.
- Integration tests against temporary repositories for added and modified
  files, root-commit diffs, rename diffs, binary diffs, and a merge commit
  compared against its first parent.
- The suite now has 17 tests.

### Documentation

- README status, API table, and limits updated for commit file inspection.
- The current-status table below moves commit files out of the pending list.

## Documentation workflow — 2026-11-07

- Added `AGENTS.md` requiring every commit to update `docs/changelog.md` in the
  same commit, and to keep `README.md` in sync when behavior or structure
  changes.
- Recorded the change here as the first application of the rule.
- Commit hashes are not guessed: entries are written before the commit exists,
  and hashes are added later only when useful.

## Graph readability — 2026-11-07

Goal: make merged branches and branch colors readable at a glance.

### Merge visibility

- The graph engine now marks each edge with its parent index and whether it is an
  extra (merge) parent, and marks merge rows explicitly.
- Merge commits are drawn with an outer ring so they stand out from regular
  commits.
- Merge edges are dashed, thicker at the join, and end with an arrow pointing at
  the merged parent, so the line visibly enters the branch it was merged from.
  Their color follows the merged branch rather than the merge commit's lane.
- Merge rows also carry a small `merge` badge next to the hash.
- Branch tips now render colored pills directly in the commit row, using the
  same colors as the branch list at the top.
- Lane layout was rewritten to draw the classic side-branch shape. Pending
  parents are tracked per lane, the first parent continues the current lane,
  merge parents open a lane on the right, and a lane that reaches a parent
  already tracked by another lane joins the leftmost lane. This matters with
  `git log --topo-order`, which emits feature commits before the main-line
  commit at their fork point: the old algorithm then dragged the main line onto
  the side lane instead of showing the feature lane rejoining it.
- Edges are connected after every lane is assigned, so a join always targets the
  final parent lane and a merged branch visibly returns to the main line.

### Branch colors on the graph

- Branch colors are no longer a direct lane-index lookup. The layout now records
  whether a commit opened its lane, and the GUI propagates each branch tip color
  down its first-parent line until another branch tip takes over.
- The result is visible on the graph itself: a feature branch segment and the
  older `main` segment get different node and line colors even when they share a
  single lane. Previously every dot on a linear chain used lane 0's blue.
- Merge links, the merged branch line, the commit nodes, and the branch pills all
  share the same color, so a merge can be followed from its badge to its parent.
- Lane-index colors remain the fallback for branches whose tip is outside the
  loaded page.
- A deterministic branch color map seeds each branch from a hash of its name and
  resolves collisions by taking the next free palette slot, so visible branches
  get distinct colors that stay stable across refreshes and pagination.
- The shared palette grew from 6 to 10 colors, and graph lanes use the same
  palette, keeping lines and labels visually consistent.
- New `src/gui/colors.ts` (palette, branch color assignment, and graph color
  propagation) and `src/gui/branch-pill.tsx` (shared branch badge for the header,
  commit rows, and containing-branch list).

### Tests

- Graph layout tests now cover the parent index, lane starts, merge markers, and
  the side-branch join produced by `git log --topo-order`.
- New tests cover lane color cycling, branch color stability/distinctness, and
  the graph color transitions at branch tips and merge links.
- The suite has 20 tests and `npm run check` passes.

## Fetch all — 2026-11-07

Goal: let users update remote-tracking refs from the graph without leaving the
panel.

### Git backend and RPC

- Added a typed `fetchAll` RPC endpoint. The server validates the absolute
  repository path and runs the fixed argument list `git fetch --all` with the
  shell disabled; no command or remote is accepted from the GUI.
- Fetch is only run after an explicit button click. It updates refs from all
  configured remotes, does not prune stale refs, and does not change the checked
  out branch or working tree.
- Fetch has a 120-second timeout; existing read commands keep their 10-second
  timeout.

### GUI

- Added a **Fetch all** button beside **Refresh**.
- The button shows a busy state and the panel reports progress, success, or the
  Git error. On success, the graph and branch list refresh automatically so new
  remote refs and commits become visible.

### Tests and documentation

- Added an integration test using a local bare remote to verify that fetch
  updates the remote-tracking branch without network access.
- README now documents the explicit network action, its behavior, and its limit.
- `npm run check` passes.

## Continuous integration — 2026-11-07

Goal: catch type, lint, test, and build regressions automatically before changes
are merged.

- Added `.github/workflows/ci.yml` to run the existing `npm run check` pipeline
  on pushes to `main`, on pull requests targeting `main` (opened, updated, or
  reopened), and on manual dispatch.
- Pushes to feature branches are intentionally excluded: the pull request already
  checks the same commit, so triggering both events would run the pipeline twice
  for every update. A `concurrency` group still cancels superseded runs for the
  same ref.
- The workflow uses Node.js 22.12, reproducible `npm ci` installs, a 15-minute
  job timeout, and read-only repository permissions.
- README now documents when CI runs and which checks it includes. No runtime
  behavior or product API changes.

## Merge arrow direction — 2026-11-08

Goal: make the direction of a merge readable without guessing.

- The dashed second-parent link used to be drawn from the merge commit down to
  the parent, so its arrowhead pointed away from the merge and into an older
  commit.
- Merge links are now drawn from the second parent up to the merge commit, and
  stop just below its node. The arrowhead points up into the merge, which shows
  the side branch flowing into the merge instead of history flowing out of it.
- The path geometry lives in `src/graph/render.ts` so the direction is covered
  by unit tests, including a check that the arrow tip stays between the merge
  commit and its parent.
- Non-merge edges keep their existing downward direction, and no other graph
  geometry, color, layout, or RPC behavior changed.
- `npm run check` passes.

## Read-only navigation — 2026-11-08

Goal: finish the read-only explorer before adding Git actions.

### History and refs

- The initial history request now loads 300 commits, matching the brief, and
  **Load more** appends 100 commits per request. The server cap moved from 100
  to 300.
- New `tags` RPC and `readTags` reader built on `git for-each-ref refs/tags`.
  Annotated tags are peeled to their commit, and tags that do not point at a
  commit are ignored.
- Tags are rendered as badges on commit rows and in the commit detail card.
- The `branches` RPC now returns the resolved `HEAD` hash alongside the current
  branch name. Commit rows and the detail card mark the `HEAD` commit, and a
  detached checkout shows the short hash next to **Detached HEAD**.

### Search and branch filtering

- History requests accept an optional message/hash query and branch filter.
- Hash-like queries are resolved with `git rev-parse` first; otherwise the
  server runs a fixed-string, case-insensitive `git log --grep`, so search covers
  the whole repository instead of only the loaded page.
- Branch filters resolve to `refs/heads/<name>` or `refs/remotes/<name>` before
  being passed to Git. Unknown or unsafe names are rejected, and no arbitrary
  revision expression comes from the GUI.
- The panel adds a native text field and a native branch menu. Search runs while
  typing once the query has at least 2 characters, with a 300 ms debounce so a
  burst of keystrokes produces one Git request. Enter applies the current query
  immediately, and clearing the field restores the full history. Search and
  branch filter combine, and the empty state distinguishes "no commits" from
  "no results".

### Cleanup and tests

- Two leftover French strings in `src/git/reader.ts` moved to English.
- New unit tests cover tag parsing, including annotated and non-commit tags.
- Integration tests cover tags, `HEAD` on a normal and detached checkout, an
  unborn branch, message search, hash search, and local/remote branch filters.
- The suite now has 31 tests, and `npm run check` passes.

## Diff syntax highlighting — 2026-11-09

Goal: make the unified diff viewer readable at a glance, without adding a
highlighting dependency.

### Highlighter

- New dependency-free, line-oriented tokenizer in `src/gui/highlight.ts`,
  covering JavaScript/TypeScript, JSON, CSS/SCSS, HTML/XML, shell, Python, Ruby,
  Go, Rust, C-family, PHP, Swift, Kotlin, SQL, Lua, YAML, and TOML.
- Tokens are comments, strings, numbers, keywords, types, and function calls.
  Unknown extensions and Markdown are left as plain text.
- Block-comment state carries across consecutive diff lines and resets at hunk
  headers. `--- ` and `+++ ` are treated as file headers only before the first
  hunk, so a hunk line that starts with `-- ` or `++ ` is still classified as a
  deletion or an addition.
- The highlighter never rewrites content: the concatenation of the diff marker
  and its tokens equals the original line, which is covered by a test.

### GUI

- The diff viewer keeps the addition/deletion background and marker colors and
  now colors the code inside each line. Comments are italic.
- No RPC, Git command, or dependency changed: highlighting runs entirely in the
  GUI on the patch already returned by `commitFileDiff`.

### Tests and documentation

- Added `src/tests/highlight.test.ts`: language detection, token classification,
  escaped strings, block-comment continuation, diff line classification, hunk
  disambiguation, unknown-language fallback, and text fidelity.
- The suite now has 45 tests and `npm run check` passes.
- README status, API table, limits, and project structure updated.

## Git actions — server and RPC — 2026-11-09

Goal: expose the write actions from the brief without letting the GUI build Git
commands.

### Shared executor

- The safe Git runner moved out of `reader.ts` into `src/git/exec.ts`, together
  with repository path validation, branch-name validation, and full-hash
  validation. The reader and the new action layer now share one executor.
- `runGit` still uses `spawn("git", args)` with `shell: false`, a fixed
  argument list, a 10-second default timeout, and a 4 MiB stdout cap. Network
  actions use a 120-second timeout.

### Action layer

- New `src/git/actions.ts` with `readStatus`, `readRemotes`, `checkoutBranch`,
  `checkoutCommit`, `cherryPick`, `revert`, `reset`, `push`, and `pull`.
- `readStatus` parses `git status --porcelain=v1 -z`, counting staged,
  unstaged, untracked, and conflicted entries. It also reports the current
  branch and `HEAD`, plus any merge, cherry-pick, revert, or rebase left in
  progress after a conflict.
- `checkoutBranch` accepts only a validated name that resolves to
  `refs/heads/<name>`; remote names and revision expressions are refused.
  `checkoutCommit` uses `--detach` with a full commit hash.
- `cherryPick` and `revert --no-edit` accept a full commit hash only.
- `reset` accepts exactly `soft`, `mixed`, or `hard`; any other value is
  rejected before Git runs.
- `push` validates the remote against the repository's configured remotes and
  pushes an explicit `refs/heads/<branch>:refs/heads/<branch>` refspec, so the
  GUI cannot inject an option or a refspec.
- `pull` is `git pull --ff-only`, so it never creates a merge commit; a
  diverged branch fails with Git's error.
- A checkout that would overwrite local changes is not forced: Git refuses it,
  and the error is returned to the GUI.
- New typed RPC methods: `status`, `remotes`, `checkoutBranch`,
  `checkoutCommit`, `cherryPick`, `revert`, `reset`, `push`, and `pull`.

### Tests

- Unit tests cover status parsing, including renames and conflicts.
- Integration tests cover checkout of a branch and a commit, dirty-tree
  checkout refusal, cherry-pick, a cherry-pick conflict reported through
  `status`, revert, the three reset modes, push to a local bare remote, a
  fast-forward pull, and rejection of unknown remotes, branches, hashes, and
  reset modes.
- The suite now has 55 tests and `npm run check` passes.

## Git actions — panel controls and confirmations — 2026-11-09

Goal: make the new server actions usable from the panel, with the confirmation
rules from the brief.

### Working tree status

- The panel now shows whether the working tree is clean, how many entries are
  uncommitted, how many are conflicted, and whether a merge, cherry-pick,
  revert, or rebase is still in progress. The line turns red for conflicts and
  amber for an in-progress operation.
- Status and the configured remote list are fetched with the history, branches,
  and tags on every refresh.

### Actions menu

- New **Actions** menu in the header with **Push**, **Pull**, and
  **Checkout branch…**.
- **Checkout branch…** uses the app's searchable select dialog, lists only local
  branches other than the current one, then asks for confirmation. When the
  working tree is dirty, the confirmation explains the risk and uses the
  destructive style.
- **Push** refuses to run in detached HEAD state or without a configured
  remote, lets the user pick a remote when there is more than one, and shows the
  branch and remote in the confirmation.
- **Pull** asks for confirmation and states that it is fast-forward only.

### Commit actions

- The commit detail card adds **Checkout commit**, **Cherry-pick**, **Revert**,
  and **Reset** buttons.
- **Checkout commit** warns that it detaches HEAD.
- **Cherry-pick** and **Revert** show the commit subject in their confirmation.
- **Reset** first asks for the mode (soft, mixed, hard) in a select dialog with
  the effect of each mode, then asks for confirmation showing the current
  branch, the target commit, and its subject. **Hard** uses a destructive
  confirmation and a stronger warning that uncommitted changes are discarded.
- Every action shows a busy state on its button, disables the other action
  controls while it runs, reports Git errors instead of hiding them, and
  refreshes history, branches, tags, status, and remotes on success.
- On failure the panel refreshes the status too, so a cherry-pick or revert
  conflict appears immediately with its conflict count and in-progress marker.

### Documentation

- README now documents the action controls, their confirmations, and the
  remaining write limitations.

## Closable panel tab — 2026-11-09

Goal: stop pinning the tab and let the user open and close it like any other
side panel tab.

- The `PanelTab` is no longer `pinned` and is no longer `closable: false`. It
  now uses the compact close button.
- `Panel.list` receives the session's stored tab ids and returns the Git Graph
  tab only while `git-graph:graph` is stored open. A closed tab therefore leaves
  the strip instead of being re-added on every render.
- The side panel `+` menu item and the command palette command
  (`Git Graph: Open panel`, `mod+shift+g`) remain the launcher: both call
  `ctx.layout.open`, which stores the tab and selects it.
- `Panel.closed` returns the tab title so the host can offer it under
  "Recently closed" and reopen it under the same key.
- `fallback: true` is kept so the tab is selected when it is opened.
- The narrow-screen `mobile` menu entry is unchanged.

## Conflict recovery — 2026-11-10

Goal: let the user finish or cancel a cherry-pick or revert that stopped on a
conflict, without leaving the app.

- New `controlOperation` server action and `controlOperation` RPC method take a
  directory, an operation (`cherry-pick` or `revert`), and an action (`abort` or
  `continue`). Both values are validated before Git runs.
- `merge` and `rebase` are refused on purpose: this plugin never starts them, so
  it does not own their recovery.
- Continue runs `git cherry-pick --continue --no-edit` or
  `git revert --continue --no-edit`, so a GUI-spawned process never blocks on an
  editor. Abort runs the matching `--abort`.
- The panel shows **Continue** and **Abort** buttons beside the in-progress
  marker, only for the two supported operations. Continue explains that every
  conflict must be resolved and staged first. Abort is destructive and its
  confirmation states that the partial result is discarded.
- After either action, the panel refreshes history, branches, tags, status, and
  remotes, so the marker disappears and conflicts clear.
- New integration tests cover aborting and continuing a conflicted cherry-pick
  and revert, plus rejection of unsupported operations and actions. The suite
  now has 59 tests.

## Integration coverage for edge cases — 2026-11-10

Goal: lock the reader's behaviour on the repository shapes the brief calls out,
and prove that bad input fails instead of returning partial data.

- **Empty repository**: `readHistory` returns the repository root with no
  commits, `readBranches` reports the unborn branch with no `HEAD`, and
  `readTags` returns an empty list. The panel therefore shows its empty state
  instead of an error.
- **Multi-parent merge**: an octopus merge keeps all three parents in the
  history record, and its file list is still compared against the first parent,
  as documented.
- **Commit reachable only from a tag**: after its branch is deleted, the commit
  stays in the `--all` history, its tag is listed, and its files remain
  readable.
- **Large history**: a 320-commit repository is imported with `git fast-import`;
  the first page returns 300 commits, the second returns the remaining 20, and
  an oversized limit is clamped to 300.
- **Failures**: a non-repository directory, a missing directory, a relative
  path, an oversized query, a query with a newline, an option-like branch name,
  an abbreviated commit hash, and a NUL path all reject with an error.
- The suite now has 64 tests and `npm run check` passes.

## Whole-commit patch view — 2026-11-10

Goal: read every change of a commit in one diff instead of opening files one at
a time.

- New `readCommitPatch` server function and `commitPatch` RPC method. It diffs
  the commit against its first parent, or uses `git show --format=` for a root
  commit, and applies the same 256 KiB cap and truncation flag as the per-file
  diff.
- The changed-files header now has a **Full patch** / **Per-file view** toggle.
  Full patch renders every file of the commit in the existing highlighted diff
  viewer; clicking a file switches back to the per-file view for that file.
- The shared diff viewer was extracted into one component, so both views use the
  same loading, error, binary, empty, and truncation states.
- A binary file inside the whole patch does not hide the rest: the patch text
  keeps Git's `Binary files … differ` lines, while the per-file view still shows
  its binary notice.
- A new integration test covers a root commit patch and a two-file patch, plus
  rejection of an abbreviated hash. The suite now has 65 tests.

## CI test identity — 2026-11-10

- Git action integration tests now configure a deterministic author and
  committer identity in each temporary repository. Operations such as revert
  and cherry-pick continuation no longer depend on a runner's global Git
  configuration, which was missing in GitHub Actions.

## Packaging and npm publication — 2026-11-10

The plugin was installable only from a local directory, which meant every user
had to clone the repository and build the GUI bundle by hand. Publishing it as
an npm package makes the documented installation `plugins:
["opencode-git-graph-gui"]`.

- Renamed the package from `opencode-git-graph` to `opencode-git-graph-gui`. The
  original name is already published on npm by another project (a TUI plugin),
  so reusing it was impossible. The plugin id stays `git-graph`, which keeps the
  panel key `git-graph:graph` and the stored tab ids unchanged for existing
  local setups.
- Removed `"private": true`, which made `npm publish` refuse the package.
- Added npm metadata: `repository`, `homepage`, `bugs`, and `keywords`.
- Added a `prepack` script that runs `npm run build`. `dist/` is ignored by Git,
  so without it a tarball could ship without `dist/gui-experimental.cjs` and the
  panel would silently never load in Desktop.
- Added `prepublishOnly: npm run check`, so a publish from a dirty or broken tree
  fails before anything reaches the registry.
- Relaxed the `@opencode/plugin` dependency from the exact `2.2.5` to `^2.2.5`,
  so an installed copy is not pinned to a version the user's OpenCode release
  may have left behind.
- Added the missing `LICENSE` file; `package.json` already declared MIT.
- Excluded `src/tests` from the published tarball. The unit tests are not needed
  at runtime and added 57 kB plus a `vitest` import to every install; the package
  now ships 19 files and 55 kB instead of 27 files and 64 kB.
- Documented the npm installation path, kept the local-directory path for
  development, and added a publishing procedure that calls out the tarball
  contents, versioning, and testing the published package rather than a
  workspace link.

No runtime behavior changed: the server part, RPC contract, and GUI bundle are
byte-for-byte the same apart from the dependency range.

## Public-facing README — 2026-11-10

- Reworked the README as a concise project landing page for public visitors,
  highlighting the plugin's purpose, main features, requirements, npm
  installation, safety guarantees, development setup, and support links.
- Added a screenshot reference at `docs/assets/git-graph.png`; the image can be
  added at that path when the final screenshot is ready.
- No runtime behavior or package APIs changed.

## Version 0.1.1 — 2026-11-10

- Bumped the package version from `0.1.0` to `0.1.1` in the npm metadata,
  lockfile, and plugin version reported through the `ping` RPC.
- No user-facing behavior or API changed.

## Version 0.2.0 — Desktop 2.6.1 migration — 2026-12-17

- Desktop 2.6.1 ignores the old SolidJS `.cjs` export. Git Graph now exports
  `src/plugin.toml` (contract 1.21) and ships a CommonJS window entry at
  `src/dist/init.js`. Local installs can point straight at `src/` to avoid stale
  package resolution after an upgrade. The package uses `@opencode/plugin`
  2.6.1 and Effect 4.1.0, with separate server and GUI type checks.
- Rebuilt the closable side panel, launcher and command using the native window
  API. Native line segments, nodes and merge arrows keep the graph aligned in
  virtualized rows. Commit details, changed files and highlighted patches open
  as navigable views in the same panel.
- The window requests only `server-write`, required by `Server.RpcAsync`.
  Desktop may prompt for approval after installation or rebuilds. Requests
  capture the session's server and directory. Git execution, RPC method
  schemas, history limits and patch limits remain unchanged.
- Native selection and confirmation dialogs guard writes, including fetch.
  The panel rechecks HEAD, branch, in-progress operation and a clean-to-dirty
  transition after confirmation, and cancels if the state changed. A failed
  write refreshes status so conflict recovery stays available.
- Added tests that load the built window entry with simulated host services,
  including cancellation and stale confirmations. Checked the launcher,
  graph, search, commit details, file diff and full patch in Desktop 2.6.1.
- Kept the npm package name `opencode-git-graph-gui` so existing unpinned
  installations can upgrade. Verified that the packed installation includes
  the manifest, window entry, server and RPC contract.

## PR #11 features on the native window API — 2026-12-19

Goal: land the pull-request #11 feature set (relative commit ages, commit
message preview, GitHub profile links, GitHub issues view, working-tree file
list, remembered panel view) on the Desktop 2.6.1 native architecture, after
the SolidJS bundle it was written against was removed in 0.2.0.

### Relative commit ages

- `formatCommitDateLabel` (`src/gui/commit-date.ts`) renders "just now",
  `5m ago`, `2h ago`, "Yesterday", "2 days ago" / "3 days ago" for recent
  commits and a plain date ("Dec 7, 2026") beyond that, DST-safe and tolerant
  of small future timestamps from clock skew. History rows show the label
  after the author; the exact date stays in the commit detail view.
- The panel re-renders every 60 seconds while open so the labels do not go
  stale; the repeating task is cancelled on dispose.

### Commit message preview and copy actions

- The old floating hover-preview portal has no equivalent in the native
  contract, so the full message moved into the commit detail view: a new
  `commitBody` RPC (`git show -s --format=%b`, validated hash, 16 KiB cap)
  loads the body lazily when a commit is selected and renders it with the
  host's native `ui.markdown` — headings, lists, links and code fences are
  drawn by the host, with no Markdown parser added to the plugin.
- "Copy hash" and "Copy message" buttons use the host clipboard service and
  confirm with a toast; a failure surfaces as a panel error. The detail view
  also marks the commit selected from the HEAD row.

### GitHub profile links

- History records now carry the author email and committer name/email
  (`%ae`, `%cn`, `%ce` appended to the log format; additive `Commit` schema
  fields). A name links to `https://github.com/<username>` only when the
  email is a GitHub noreply address, which embeds the username with
  certainty; personal addresses stay plain text. The committer line shows
  only when the committer differs from the author.
- Links are `ui.rich` `href` segments handled through one path: the host
  link handler first, then the session's browser pane (`Browser` service),
  and only then the system browser (`System.OpenExternal`).

### GitHub issues view

- New `issues` RPC backed by `src/git/github.ts`: resolves the GitHub remote
  (preferring `upstream`, then `origin`, then any other GitHub remote in name
  order), fetches up to 100 issues unauthenticated from the public API, and
  fetches exact open/closed totals from the search API (a failed count
  degrades to no count rather than failing the list). Pull requests and
  malformed entries are skipped; remote URLs, labels and colours are
  validated before use.
- The panel gains a Git Graph / Issues switcher. The issues view has a
  client-side search (title, author, label, number), an Open/Closed toggle
  labelled with the exact counts, and a sort choice (date created, recently
  updated, most commented). Rows show number, title, author, relative update
  age, comment count and label pills in GitHub's label colours with WCAG
  contrast text (`src/gui/label-color.ts`); clicking a row opens the issue
  through the same link path as profile links.
- The selected view (Git Graph or Issues) is stored with the host `Store`
  service, so it survives closing the panel and switching tabs, sessions or
  windows. Issues load only while the issues view is showing.

### Working-tree file list

- `status` now returns up to 500 `git status --porcelain=v1` entries
  (path, rename origin, index and worktree codes) beside the existing exact
  counts. The history header lists them with staged/unstaged code badges in
  GitHub's status colours and a truncation note at the cap.

### Limits and privacy

- The issues view reads only public GitHub API data without credentials:
  private repositories surface as a "not found" error, and GitHub rate
  limits surface as an error message. No token handling was added.
- `commitBody` is capped at 16 Ki characters and `status.files` at 500
  entries; both caps are noted in the UI when reached.

### Tests

- Unit tests for the age label, noreply profile parsing, label contrast,
  GitHub remote/issue parsing (including rate-limit and 404 errors), the
  status-file parser, and the extended commit records.
- The simulated-host Desktop tests now cover the commit body fetch, copy
  actions, the working-tree list, the issues view including browser-pane and
  system-browser link paths, and view persistence across panels.

No Git write surface changed: the new RPC methods are read-only, and every
existing action keeps its confirmation flow.

## Psychoscript erasable-syntax fix — 2026-12-19

- Desktop 2.6.4 runs GUI plugins from Psychoscript source and supports only
  erasable TypeScript syntax. The `GitPanel` constructor used parameter
  properties (`readonly server`, `readonly directory`, `readonly sessionId`),
  which need runtime code generation, so the plugin failed to load with
  "TypeScript constructor parameter properties require runtime code
  generation". The window never registered the panel, which is why no
  Git Graph entry appeared in the sidebar.
- The three values are now plain `readonly` fields assigned in the constructor
  body; behaviour and the public surface are unchanged.
- `erasableSyntaxOnly` is enabled in `src/gui/tsconfig.json`, so
  `npm run typecheck` now rejects this whole syntax class (parameter
  properties, enums, runtime namespaces, import aliases) for GUI code before
  it can reach the Desktop plugin loader.

## Hover preview on native history rows — 2026-12-19

Goal: bring back the pull-request #11 hover preview on the native panel, now
that the Popover service gives the window a host-placed floating surface.

- Hovering a history row opens the `commit-preview` popover (registered in the
  window entry, 400 pt wide) beside the row after a 0.8 s delay: full
  subject, author and relative age with the exact date as tooltip, full hash,
  refs, and the commit body rendered by the host's native `ui.markdown`.
- The body comes from the same read-only `commitBody` RPC as the detail view,
  fetched on first hover and cached per commit hash (cap 64 entries; hashes
  are immutable, so cached bodies stay correct).
- Leaving the row closes it after a 0.4 s pointer grace, so moving between
  rows does not flicker; a stale-index guard drops the preview when the list
  has scrolled or refreshed under the pointer. It also closes on click (the
  detail view takes over), on refresh, and on panel dispose, and never opens
  while loading or while the detail, patch, or issues view is showing.
- The host owns placement and dismissal (`Popover.Open` anchored to the row's
  key); the plugin only manages hover intent. This replaces the old DOM
  portal, which the native contract cannot express. Copy actions and the
  whole-commit file list remain in the detail view.
- Simulated-host tests cover the popover registration, open-on-hover with the
  fetched body, close-on-leave, and suppression while the detail view is open.

## Desktop 2.6.4 RPC envelope and preview placement — 2026-12-19

- **RPC inputs are now wrapped in the `Rpc.Input` envelope.** Desktop 2.6.4
  validates the plugin RPC POST body as `{ input: ... }`, and `Server.RpcAsync`
  sends its third argument through as the body unchanged. The bare input the
  GUI client sent failed every call with
  `400 rpc.invalid_input: Expected object`, so the panel could not load
  history, status, or issues at all. `gitClient` now builds the envelope; the
  simulated-host RPC mock rejects unwrapped inputs so the shape is pinned by
  every existing assertion.
- **The hover preview opens where the old portal preview appeared**: beside
  the side panel in the main area, level with the hovered row
  (`side: "left"`, `align: "start"`, 8 pt gap), 440 pt wide. The host owns
  placement and flips or clamps at window edges.
- **Preview failures are no longer silent**: an error while fetching the
  body or opening the popover surfaces in the panel's error banner instead of
  doing nothing.

## RPC envelope correction — 2026-12-19

The envelope entry above was based on a wrong hypothesis and is reverted here.

- `Server.RpcAsync` **builds the server's `Rpc.Input` envelope (`{ input: ... }`)
  around its third argument itself**. Passing a pre-wrapped `{ input: ... }`
  double-wraps the body: Desktop 2.6.4 validates the inner envelope and fails
  every call with `400 rpc.invalid_input: Missing key at ["directory"]`.
  `gitClient` is back to passing the bare input, and the comment records the
  behavior so it is not "fixed" again.
- The earlier `400`s that motivated the envelope change were a server
  start-up/registration artifact — the failing calls hit a server instance
  that had started seconds earlier and had not registered the plugin's RPC
  methods yet. Their status code coincided with a bare-body reproduction,
  which sent the diagnosis down the wrong path.
- The simulated-host RPC mock now rejects pre-wrapped inputs, pinning the
  bare-input wire shape in every assertion.
- The preview placement (beside the panel, level with the row, 440 pt) and
  the visible-error handling from the same commit are unchanged and remain.

## Issues view search field layout fix — 2026-12-19

- The issues view search field carried `grow: 1` while sitting directly in a
  column, where growth applies to the vertical axis: the field stretched over
  the whole panel and squeezed the toggles, states and issue list out of view.
  It now spans the full width at its natural height (`w: "full"`, no grow).
  The history view's search field is unaffected — it sits in a row, where
  `grow` is horizontal, which is what it needs there.

## Merge PR #12 — 2026-12-19

Integrated Afnankabiro's native port of the features proposed in PR #11.
The history header now shows the repository name alongside the branch.
Use the view selector to switch between Git Graph and Issues, then use
the Open and Closed buttons to filter issues. The new `commitBody` and
`issues` RPCs are read-only. Git write confirmations remain unchanged.

## 0.3.0 — 2026-12-19

The npm package, server and Desktop manifest now share version 0.3.0 for
the native commit previews, working-tree file list and GitHub support from
PR #12. The GUI contract stays at 1.21. The README documents the limits on
copied descriptions and file lists, and explains when restoring the Issues
view sends a repository name to GitHub. Issue search covers only the first
API page (100 entries including pull requests).

## Restore branches list in the panel header — 2026-12-23

A report that "branches are not displayed" turned out to be about the
branches list from the pre-native panel (lost in the 0.2.0 rewrite), not
about branch tips in the commit graph. Two experimental commits that
merged starved branch tips into the first history page were reverted
before release because they disturbed the chronological commit order.

- The header branch label now carries the logical branch count again
  (`testing · 13 branches`), collapsing each local branch with its
  remote counterpart at the same tip.
- Below the status line, the panel lists the first eight logical
  branches as pills with their branch colors — a colored dot, the local
  name, and any matching remote refs — with the checked-out branch
  outlined in its color. Remaining branches collapse into a `+N`
  overflow, exactly as the pre-native `BranchPill` list behaved.
- Colors come from the existing stable per-branch color map, so pills
  match the graph lane colors. No RPC or Git behavior changed.
- A simulated-host test feeds ten logical branches through the panel
  and pins the header count, the visible pills, and the `+2` overflow.

## Retry transient RPC failures on workspace switch — 2026-12-23

Switching workspaces boots a new server/location, and the panel's first
calls could land before the plugin registered on it (`RPC is
unavailable: git-graph`) or while the bridge connection was being
rebuilt (`connection dropped: Peer disconnected`). The panel surfaced
those as errors, and the first manual refresh hit the same race; only
the second refresh worked.

- Read-only RPC calls (`history`, `branches`, `tags`, `status`,
  `remotes`, `branchesContaining`, commit readers, `issues`) now retry
  transient unavailable/disconnected failures with backoff
  (0.3s doubling to 4.8s) in the GUI client, so the first load after a
  workspace switch simply waits for the server instead of erroring.
- Write actions are never retried automatically: a dropped connection
  cannot prove the action did not run, and every write already goes
  through an explicit confirmation in the panel.
- Genuine errors (invalid input, Git failures) are unchanged and still
  surface immediately. A simulated-host test fails the first calls with
  "RPC is unavailable" and verifies the panel recovers on its own.

## Compact panel header and issues pill — 2026-12-23

With many branches and many uncommitted files, the restored branches
list and the working-tree file list consumed most of the panel,
leaving little room for the commit graph itself.

- Branch pills are now laid out in a two-column grid at half panel
  width with truncating local and remote names, and at most six are
  shown (three rows) before the `+N` overflow. Previously each
  long-named branch took a full-width row. Each pill's label is a
  single truncating rich text so the local name cannot be squeezed
  out by the remote name next to it.
- The working-tree file list is a bounded scrollable list (150pt,
  virtualized) containing every changed file up to the server cap, so
  all files can be reached by scrolling without the section growing
  to crowd the commit graph out of the panel. The status line still
  carries the exact staged/unstaged/untracked counts.
- The issues view gains a Refresh button next to Sort, re-fetching
  the current state/sort on demand like the pre-native panel.
- The issues Open/Closed toggle is a single segmented pill again, as
  in the pre-native issues view: one bordered rounded container, the
  active segment filled with a green (open) or purple (closed) status
  dot. Counts stay in the segment labels.

## Rewrite hover preview on the host tooltip — 2026-12-23

The commit hover preview never appeared in Desktop. Diagnosis on a
live Desktop session showed the hover handler fires, but the host
flickers `entered` true/false repeatedly while the pointer rests on a
row, which starved every timer-based open/close scheme (each leave
cancelled or grace-killed the pending open before it could fire).

- The preview is now a host-owned `ui.tooltip` wrapping each history
  row: the host owns hover intent, placement and dismissal, so flicker
  is handled by the host instead of by plugin timers. All preview
  timer/session state is deleted.
- Hovering a row fetches the commit body once (cached, de-duplicated
  while in flight) and re-renders, so the tooltip surface fills with
  the description; subject, author, date, hash and refs were already
  known synchronously.
- The row's old per-text `help` tooltips were removed — nested
  tooltips shadowed the preview surface.
- The card now matches the pre-native preview layout: full subject,
  author with relative age and exact datetime, full hash, short parent
  hashes, this commit's branch tips as colored pills, a "Current
  branches containing this commit" section with pills (fetched per
  hover, cached), and a Description heading over the body. Copy
  buttons are intentionally omitted — a hover surface dismisses on
  leave, so they could not be used reliably; copying remains in the
  detail view.
- Repeat hovers: the host tooltip surface only ever shows once per
  element key on its own hover tracking, so a second hover on the
  same commit showed nothing. The tooltip is now driven with its
  forced `open` prop from plugin state: entering a row sets the open
  hash (one re-render), and a 0.1s poll clears it only after 0.8s of
  continuous absence. Flicker cannot close the card, and every enter
  re-opens it.
- The now-unused popover registration was removed from the window
  entry. Simulated-host tests pin the tooltip structure, the single
  body fetch under enter/leave flicker, and the absence of a tooltip
  in the detail view.

## Current status against the original brief

| Original feature | Status |
| --- | --- |
| Native V2 panel and RPC | Done: Desktop 2.6.1 window API, GUI contract 1.21 and server-scoped RPC |
| Multi-branch history and pagination | Done |
| Local and remote branches | Done |
| Current branch / HEAD indicator | Done: current branch, HEAD commit badge, detached HEAD short hash |
| Merge and parent-child relationships | Done |
| Tags | Done: badges on commits, annotated tags peeled to their commit |
| Commit selection details | Done: metadata, tags, containing branches, changed files and stats, per-file diffs, and a whole-commit patch view |
| File diffs with syntax highlighting | Done: unified diff viewer with line colors and per-line syntax highlighting for common languages |
| Search by message or hash | Done: full history, server-side, combines with branch filter |
| Filter by branch | Done: local and remote branches |
| Git actions (checkout, cherry-pick, revert, reset, push, fetch, pull) | Done: branch and commit checkout, cherry-pick, revert, soft/mixed/hard reset, push to a configured remote, fetch, and fast-forward pull |
| Confirmation flows for destructive actions | Done: every write action confirms; dirty checkout and detached checkout use a destructive confirmation; reset hard adds a select step and a stronger warning |
| Conflict recovery | Done: continue or abort a cherry-pick or revert left in progress; merge and rebase recovery are not offered |
| Closable tab and launcher | Done: native side panel launcher, command palette, shortcut and recently-closed entry |
| Relative commit ages | Done: relative labels in history rows with a 60-second refresh; exact date in the detail view |
| Full commit message | Done: hover-preview popover on history rows and Markdown body in the commit detail view, with copy-hash and copy-message actions |
| GitHub profile links | Done: noreply commit emails only, opened via link handler, browser pane, then system browser |
| GitHub issues view | Done: counts, search, sort, coloured labels; public API without credentials |
| Working-tree file list | Done: up to 500 status entries with staged/unstaged badges beside the counts |
| Remembered panel view | Done: host Store service, shared across tabs, sessions and windows |

## Next steps

1. Page or lazy-load very large patches instead of truncating them at 256 KiB.
2. Branch deletion, tag management, merge, rebase, stash, and remote
   configuration remain out of scope and are documented as such.
