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

## Relative commit ages in the history rows — 2026-12-11

Goal: show when a commit was made directly in the history list, without
expanding the commit first. Until now the exact author date was only visible
in the detail card.

- New `formatCommitDateLabel` in `src/gui/commit-date.ts`, a pure function of
  the author timestamp the panel already receives, so no RPC or Git changes
  were needed. Recent commits are relative: "just now", then minutes
  (`5m ago`) and hours (`2h ago`) for the first 24 hours, then "Yesterday"
  and "2 days ago" / "3 days ago" by calendar day, and a plain date such as
  "Dec 7, 2026" for anything older. A commit a few minutes old across
  midnight still reads as minutes ago, while small future timestamps from
  clock skew read as "just now" and larger ones fall back to the plain date.
- Each history row now shows the label after the author, before the branch
  and tag pills, and keeps its space when the author name truncates. The
  exact date and time remain on hover (and in the detail card, unchanged).
- The panel refreshes the labels once a minute so they do not go stale while
  it stays open.
- New unit tests cover the minute/hour, yesterday, 2–3 days ago, plain-date,
  midnight, future-skew, and invalid-timestamp cases.

No API, security, or limit changes: the label is derived in the GUI from the
timestamp already returned by `readHistory`.

## Hover preview with the full commit message — 2026-12-11

Goal: read a commit's full title and description without expanding it, since
long subjects truncate in the narrow history rows and the body was not
visible anywhere in the panel.

- New `commitBody` RPC method backed by `readCommitBody`: it returns the
  message body after the subject line via `git show -s --format=%b` with the
  usual validated hash and separated arguments, so no new Git surface is
  exposed (the abbreviated-hash rejection is covered by a test). The body is
  fetched lazily on hover instead of travelling with every history page, so
  verbose squash-merge messages do not bloat refreshes, and it is capped at
  16 Ki characters with an ellipsis marker beyond that.
- Hovering a history row for one second opens a preview beside the panel,
  aligned with the row and clamped to the viewport. It shows
  the full subject, author, relative and exact dates, the full hash, parents,
  and branch/tag pills, followed by the body rendered with the host's
  Markdown component (headings, lists, links, highlighted code) — so no
  Markdown parser or HTML handling is added to the plugin.
- The preview offers copy actions through the host clipboard API: copy the
  full hash, or copy the whole message (subject plus body). Each button
  confirms with a temporary "Copied" label, and failures surface as an error
  in the preview. Moving the pointer onto the preview keeps it open; leaving
  both the row and the preview, scrolling the panel, clicking a row, or
  refreshing closes it.
- Keyboard and click behaviour is unchanged: expanding a commit still shows
  the detail card with files, diffs, and actions.

## Hover preview timing and native tooltip — 2026-12-11

- The preview delay is now one second instead of two, so the preview feels
  responsive without appearing for commits the pointer merely passes over.
- Removed the native `title` tooltips from the subject line and the relative
  date label in each row: the browser's own tooltip appeared before the
  preview and duplicated its content. The preview is now the only hover
  surface for a row; the HEAD and merge badges keep their explanatory
  titles.

## GitHub profile links for author and committer — 2026-12-11

Goal: reach an author's GitHub profile from the panel without leaving the
graph to search for them.

- History records now also carry the author email and the committer
  name/email (`%ae`, `%cn`, `%ce` appended to the existing log format, and
  the matching additive fields in the `Commit` RPC schema). No new Git
  commands are run.
- A name links to `https://github.com/<username>` in the system browser
  only when the commit email is a GitHub noreply address
  (`<id>+<username>@users.noreply.github.com` or the legacy
  `<username>@users.noreply.github.com`), which embeds the username with
  certainty. Personal addresses stay plain text: they reveal no GitHub
  username, and guessing from the display name could link to a stranger.
- The link is used for the author in the hover preview and the detail card,
  and for the committer on an extra line shown only when the committer
  differs from the author (typical for cherry-picked or rebased commits).
  History rows stay plain text: they are click targets themselves, so a
  nested link would fight the expand-on-click behaviour.
- New unit tests cover the noreply forms, case handling, bare user IDs,
  lookalike domains, and invalid usernames.

## Preview placement beside the panel — 2026-12-11

- The hover preview now appears in the main session area to the left of the
  side panel instead of covering the history rows. Its position and width
  (up to 440 px) are computed from the panel's measured left edge when the
  preview opens; on narrow windows with no room beside the panel it falls
  back to the previous placement inside the panel's right edge.
- The pointer grace period before a preview closes grew from 250 ms to
  400 ms, since the pointer now crosses the panel edge to reach it.

## Preview rendering through a portal — 2026-12-11

- The beside-the-panel placement measured with viewport coordinates did not
  appear in the real Desktop app: the panel lives inside transformed,
  clipping ancestors, so a `fixed` element there is positioned and clipped
  relative to the panel rather than the window. The preview now renders
  through Solid's `Portal` on `document.body` (one of the modules the app
  provides to GUI plugins), where the measured viewport coordinates apply
  as intended and the panel cannot clip it.

## Containing branches in the hover preview — 2026-12-12

- The hover preview now also lists the current branches containing the
  commit, under the same heading the detail card uses. Until now the
  preview only showed branch (and tag) pills for refs pointing exactly at
  the commit, so most commits — non-tip history — showed no branch
  information at all.
- The lookup reuses the existing `branchesContaining` RPC that the detail
  card already uses, fetched in parallel with the message body when the
  preview opens and guarded by the preview's request counter. A failure in
  this lookup is reported inside its own section and does not block the
  rest of the preview.

## Working-tree files in the panel — 2026-12-12

Goal: show which files are uncommitted, not just how many — the panel
previously reported only a count, forcing a trip to a terminal or another
tool to see what was actually dirty.

- `readStatus` now also returns the parsed `git status --porcelain=v1 -z`
  entries: path, rename/copy source, and the single-letter index and
  worktree codes. The existing count parser is reimplemented on top of the
  entry parser so counts and list cannot disagree. The list is capped at
  500 files (counts stay exact); no new Git commands are run.
- Internal RPC change: the `Status` record gains a `files` array of
  `StatusFile` entries (paths and codes only — still no file contents).
- The panel lists the files under the working-tree summary in a bounded,
  scrollable box: rename sources shown as `old → new`, a `!` badge for
  conflicts, `?` for untracked, and one badge per staged/unstaged code
  (hovering a badge says which side it belongs to). The list refreshes with
  the rest of the status data after Git actions. Entries are display-only
  for now; the existing per-commit diff views are unchanged.

## Current status against the original brief

| Original feature | Status |
| --- | --- |
| Native V2 panel and RPC | Done |
| Multi-branch history and pagination | Done |
| Local and remote branches | Done |
| Current branch / HEAD indicator | Done: current branch, HEAD commit badge, detached HEAD short hash |
| Merge and parent-child relationships | Done |
| Tags | Done: badges on commits, annotated tags peeled to their commit |
| Commit selection details | Done: metadata, tags, containing branches, changed files and stats, per-file diffs, and a whole-commit patch view |
| Commit age in history rows | Done: relative label (minutes/hours ago, yesterday, 2–3 days ago) with a plain date for older commits; exact date/time on hover and in the detail card |
| Commit hover preview | Done: one-second hover opens a side preview with the full message (Markdown body fetched lazily via `commitBody`, capped at 16 Ki characters), metadata, containing branches, and copy-hash / copy-message actions |
| GitHub profile links | Done: author/committer link to `github.com/<username>` when their commit email is a `users.noreply.github.com` address; plain text otherwise |
| Working-tree file list | Done: panel lists staged, unstaged, conflicted, and untracked files (first 500) with per-side status badges under the working-tree summary |
| File diffs with syntax highlighting | Done: unified diff viewer with line colors and per-line syntax highlighting for common languages |
| Search by message or hash | Done: full history, server-side, combines with branch filter |
| Filter by branch | Done: local and remote branches |
| Git actions (checkout, cherry-pick, revert, reset, push, fetch, pull) | Done: branch and commit checkout, cherry-pick, revert, soft/mixed/hard reset, push to a configured remote, fetch, and fast-forward pull |
| Confirmation flows for destructive actions | Done: every write action confirms; dirty checkout and detached checkout use a destructive confirmation; reset hard adds a select step and a stronger warning |
| Conflict recovery | Done: continue or abort a cherry-pick or revert left in progress; merge and rebase recovery are not offered |
| Closable tab and launcher | Done: closable tab opened from the side panel menu or the command palette, with a compact close button and a recently-closed entry |

## Next steps

1. Page or lazy-load very large patches instead of truncating them at 256 KiB.
2. Branch deletion, tag management, merge, rebase, stash, and remote
   configuration remain out of scope and are documented as such.
