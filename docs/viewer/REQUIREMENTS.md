# Local Web Viewer (`ctxbin viewer`) — requirements

Canonical documents live in `docs/viewer/`.
Code scope: `src/viewer/**`, `src/cli.ts`, `src/index.ts`, `tsup.config.ts`, `tsconfig.json`, `tsconfig.viewer.json`, `package.json`, `README.md`, `skills/ctxbin/SKILL.md`, and tests in `tests/`.
Base commit: `b648927789bf3cd8a06ff4b72ec32086fc415292` (`ctxbin@1.9.0`).

## Problem Statement

`ctxbin` stores working branch metadata (`branch`), handoff context documents (`ctx`), remote skills (`skill`), and agent definitions (`agent`) in Upstash Redis hashes. While the CLI is optimized for deterministic agent workflows, inspecting many branches and multi-section markdown contexts across projects from terminal output alone is inconvenient:

1. Users want an at-a-glance web UI to browse, filter, and manage tracked branches and inspect linked `ctx` documents without leaving their local machine.
2. Users want to inspect stored `skill` (markdown, `skillpack`, `skillref`) and `agent` entries in the same interface.
3. Adding a web UI must not bloat the published `ctxbin` npm package, add runtime server/UI dependencies, slow down ordinary CLI commands, or expose Upstash credentials to the browser.

## Requirements

- **RQ-1 (Single-command local viewer launcher)**:
  - `ctxbin viewer [--port <port>] [--no-open] [--project <name>] [--readonly]` starts a local HTTP server bound strictly to `127.0.0.1` and opens the viewer URL in the user's default browser (unless `--no-open` is passed).
  - Uses existing `loadConfig()` (`CTXBIN_STORE_URL` / `CTXBIN_STORE_TOKEN` or `~/.ctxbin/config.json`) without introducing a separate configuration file.
  - Prints the listening URL to stdout and shuts down cleanly on `SIGINT` / `SIGTERM`.
- **RQ-2 (Zero runtime dependencies & lightweight bundle)**:
  - The local HTTP server uses only Node.js built-in modules (`node:http`, `node:crypto`, etc.) — no Express/Fastify/Koa runtime dependencies.
  - The frontend uses `lithent` placed strictly in `devDependencies` and bundled at build time into minified static assets under `dist/viewer/`.
  - `package.json` `dependencies` must not increase; `dist/viewer/` total minified assets must stay lightweight (target <= 60 KB uncompressed).
  - Normal CLI commands (`ctx`, `branch`, `skill`, `agent`, `sync`, `backup`, `restore`, `agents install`, `help`) must not load viewer server or client modules at startup.
- **RQ-3 (Full Redis resource visibility with lazy body loading)**:
  - Display all four `ctxbin` Redis namespaces in dedicated tabs: **Branches** (`branch`), **Contexts** (`ctx`), **Skills** (`skill`), and **Agents** (`agent`).
  - `Branches` loads branch entries via existing `listBranches()` (`HGETALL branch` + best-effort `HKEYS ctx` for `[ctx]` badges).
  - `Contexts`, `Skills`, and `Agents` list keys via `HKEYS` (`store.keys(hash)`) and fetch individual item values lazily via `HGET` (`store.get(hash, key)`) on selection, avoiding unnecessary Upstash bandwidth on large payloads.
- **RQ-4 (Branch management actions)**:
  - Filter branches by project (defaulting to the current git repository project when invoked inside a git checkout, with an option to switch to all projects or `--project <name>`), status (`all` / `active` / `done`), and search text.
  - Support jumping directly from a branch's `[ctx]` badge to the matching key in the `Contexts` tab.
  - Support creating/updating branch records (`setBranch`: key, description, status, optional actor), marking a branch `done` (`markBranchDone`, never auto-deleting git branches or Redis keys), reopening to `active`, and deleting a branch record (`deleteBranch`) with an explicit confirmation prompt and opt-in checkbox to also delete the matching `ctx` key (`withCtx`, unchecked by default).
- **RQ-5 (Context inspection and management)**:
  - Filter `ctx` keys by project prefix and search query.
  - Separate `ctxbin-meta@1` metadata (`savedAt`, `by`) from the document body when present, while allowing a toggle to inspect the exact raw stored value.
  - Render markdown bodies with a lightweight, XSS-safe preview alongside a `Raw` toggle.
  - Support creating/editing `ctx` entries (preserving `ctxbin-meta@1` metadata format with updated `savedAt`) and deleting `ctx` entries after explicit user confirmation.
- **RQ-6 (Skill and Agent inspection — read-only in v1)**:
  - `Skills` detects and displays the stored value type (`markdown` string, `skillref`, or `skillpack`):
    - `markdown`: metadata banner + Preview/Raw toggle.
    - `skillref`: structured repository URL, directory path, and pinned SHA or `default` tracking info.
    - `skillpack`: archive byte size and contained file listing (best-effort; graceful fallback if corrupt).
  - `Agents` displays metadata banner + Preview/Raw toggle.
  - `Skills` and `Agents` are read-only in v1 so binary/packed formats and local-sync contracts remain exclusively managed by CLI commands.
- **RQ-7 (Read-only mode)**:
  - Passing `--readonly` disables all mutating API endpoints (returning `403`) and hides/disables mutation controls in the UI.
- **RQ-8 (Localhost security & credential isolation)**:
  - Never expose `CTXBIN_STORE_TOKEN` (or raw Upstash auth headers) to the browser, HTML, JS bundle, or API responses.
  - Bind strictly to `127.0.0.1` (never `0.0.0.0` or external interfaces).
  - Protect all `/api/*` routes against CSRF and DNS rebinding using `Host` header validation, `Origin` validation (when present), and a per-session random token required on API requests.
  - Markdown preview must never use `innerHTML` or execute raw HTML/scripts embedded in Redis values (e.g., `<script>`, `javascript:` links).
- **RQ-9 (Backward compatibility & existing CLI contracts)**:
  - Existing commands (`ctx`, `branch`, `skill`, `agent`, `sync`, `backup`, `restore`, `agents install`, `init`, `help`, `--version`) retain their exact argument validation, output formats, and `CTXBIN_ERR` error codes.
  - Viewer-specific flags (`--port`, `--no-open`, `--readonly`) must be rejected by non-viewer commands with `INVALID_INPUT`, and foreign flags must be rejected by `viewer`.
- **RQ-10 (Documentation & discoverability)**:
  - Document `ctxbin viewer` usage and options in `README.md` and `skills/ctxbin/SKILL.md` (bundled help), noting that `viewer` is an interactive local UI for human users rather than an agent automation command.
- **RQ-11 (Bidirectional `Contexts` ↔ `Branches` linking)**:
  - In the `Contexts` tab, display each context key's corresponding `branch` link status (`active`, `done`, or unlinked) by joining with already-loaded `branch` items (zero extra Redis reads).
  - Support filtering contexts by branch link status (`All`, `Active`, `Done`, `Unlinked`) so users can easily spot stale contexts belonging to `done` branches or contexts without a branch record.
  - Allow jumping from a linked context directly to that branch in the `Branches` tab (`Open branch →`), and allow creating a `branch` record directly from an unlinked `<project>/<branch>` context (when not in `--readonly`).
  - Works identically for non-git keys (e.g., plain memo keys without a `/` or without a branch record simply appear unlinked).
- **RQ-12 (One-click agent resume prompt copy)**:
  - Provide a `Copy resume` button in both `Contexts` and `Branches` detail views that copies a concise, ready-to-paste agent instruction (e.g., `Run \`npx ctxbin ctx load <key>\` and continue from # next.`) without requiring Git commands so it works for both git and non-git keys.
- **RQ-13 (Opt-in git remote status check for current repository only)**:
  - When `ctxbin viewer` is started inside a git repository, expose a manual `Check git` button in the `Branches` tab (never executed automatically on page load, and hidden completely when started outside a git repository).
  - Use pure `git ls-remote --heads origin` with `GIT_TERMINAL_PROMPT=0` and a bounded timeout so it works identically across GitHub, GitLab, and self-hosted Git remotes without provider APIs or interactive credential hangs.
  - Compare remote heads **only** against branches belonging to the current local repository's project (`gitCheckProject`), flagging missing remote branches with a non-destructive `gone?` badge; never flag branches from other projects and never auto-delete anything.

## Constraints & Assumptions

- Runtime: Node.js >= 18; zero additions to `package.json` `dependencies`.
- Frontend framework: `lithent` in `devDependencies`, bundled via existing `tsup` (esbuild) without adding Vite or heavy UI/CSS/markdown frameworks to the root package.
- Upstash Redis REST API remains the sole storage backend (`Store` interface in `src/store.ts`).
- Destructive operations (deleting a `branch` record, deleting a `ctx` entry, or `withCtx` deletion) require explicit user confirmation in the UI and never delete local or remote git branches.
- No secrets stored in git; tests must run against disposable in-memory/mock Upstash HTTP servers.

## Non-Goals

- Hosted multi-user web deployment, authentication accounts, or remote network binding (`0.0.0.0`).
- Creating, editing, packing, or syncing `skill` (`skillpack` / `skillref`) or `agent` entries from the web UI in v1.
- Executing local git operations (creating/deleting/checking out git branches) from the web UI.
- Real-time WebSocket push/sync or Redis pub/sub streaming (manual refresh and post-mutation reload are sufficient).
- Bundling heavy syntax highlighters (e.g., full `highlight.js`) or full CommonMark/GFM AST engines that blow up the package size.
