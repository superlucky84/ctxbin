# Local Web Viewer (`ctxbin viewer`) — design

## Architecture Overview

`ctxbin viewer` adds a self-contained local web UI backed by a zero-dependency Node.js HTTP server that reuses `ctxbin`'s existing storage and domain modules (`createStore`, `branch.ts`, `metadata.ts`, `value.ts`, `skillref.ts`, `tar-utils.ts`).

```
Browser (Lithent SPA, dist/viewer/app.js + app.css)
   │  HTTP 127.0.0.1:<port>  (X-Ctxbin-Token + Host/Origin checks)
   ▼
Local Node Server (src/viewer/server.ts + api.ts, node:http)
   │  HTTPS fetch (Upstash Bearer token stays server-side only)
   ▼
Upstash Redis REST API (src/store.ts)
```

Module layout:
- `src/viewer/server.ts` — Local `node:http` server lifecycle, static asset serving, HTML shell rendering with per-session CSRF token, security headers, Host/Origin/token guards, graceful shutdown.
- `src/viewer/api.ts` — JSON API handlers mapping `/api/*` endpoints to `Store` and domain functions (`branch`, `ctx`, `skill`, `agent`), plus safe `skillpack` entry inspection.
- `src/viewer/open-browser.ts` — Cross-platform default browser launcher (`open` on macOS, `xdg-open` on Linux, `cmd /c start` on Windows) with best-effort failure handling (never crashes the server if no GUI browser exists).
- `src/viewer/git-check.ts` — Non-interactive `git ls-remote --heads origin` runner (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, SSH `BatchMode=yes`), ref parser, and credential-redacting stderr sanitizer.
- `src/viewer/resume.ts` — Shared POSIX shell quoting and Markdown-safe resume prompt builder.
- `src/viewer/shared.ts` — Shared request/response TypeScript types used by both the Node API and the Lithent client.
- `src/viewer/markdown-parser.ts` — Pure, zero-dependency, XSS-safe Markdown block/inline AST parser shared between the browser renderer and Node tests.
- `src/viewer/client/` — Lightweight `lithent` SPA:
  - `main.tsx` — Mounts root app and loads initial state.
  - `api.ts` — Typed `fetch` wrapper attaching `X-Ctxbin-Token` read from `<meta name="ctxbin-token">`.
  - `markdown.tsx` — Lightweight, XSS-safe Markdown-to-Lithent-VDOM renderer (zero `innerHTML`).
  - `components/` — Modular Lithent components (`App`, `BranchesView`, `ContextsView`, `SkillsView`, `AgentsView`, `ConfirmModal`, `MarkdownPane`).
  - `styles.css` — Pure CSS with custom properties (light/dark themes, responsive two-pane layout).

---

## CLI Contract

```sh
ctxbin viewer [--port <port>] [--no-open] [--project <name>] [--readonly]
```

- Positional arguments: none allowed (extra positionals fail with `INVALID_INPUT`).
- Flags:
  - `--port <port>`: integer `0..65535`. Defaults to `4317` with automatic fallback to an OS-assigned ephemeral port (`0`) only when `--port` is omitted and `4317` is in use (`EADDRINUSE`). When `--port` is explicitly specified and busy, fail fast with `CTXBIN_ERR IO`.
  - `--no-open`: do not launch the OS browser automatically (useful in SSH/WSL/headless/test sessions).
  - `--project <name>`: initial project filter for `Branches` and `Contexts` tabs (non-empty string). When omitted, defaults to `tryGetGitContext()?.project` if invoked inside a git repository, otherwise `"all"`.
  - `--readonly`: start the viewer in read-only mode (disables all write endpoints and hides mutation UI controls).
- Config loading: calls `loadConfig()` before binding the server so missing credentials fail immediately with the standard `CTXBIN_ERR INVALID_INPUT`.
- Output:
  - Writes `ctxbin viewer listening on http://127.0.0.1:<port>\n` (plus `(read-only)` suffix when `--readonly` is set) to stdout.
  - Writes `Press Ctrl+C to stop.\n` to stderr.
- Lazy loading in `src/cli.ts`: `viewer` handler imports `./viewer/server` dynamically (or via isolated module boundary) only when `resource === "viewer"`, keeping non-viewer CLI startup fast.

---

## Security Model

1. **Loopback-only binding**: `server.listen(port, "127.0.0.1")`. Binding to external interfaces is not supported.
2. **Credential isolation**:
   - `config.token` never leaves the Node process.
   - `GET /api/info` exposes only the sanitized hostname of `config.url` (e.g., `my-db.upstash.io`), never the token or full URL query/userinfo.
3. **Host & Origin validation** (prevents DNS rebinding & cross-site requests):
   - Every request must have a `Host` header matching `127.0.0.1:<actualPort>` or `localhost:<actualPort>`. Otherwise return `403`.
   - When an `Origin` header is present, it must match `http://127.0.0.1:<actualPort>` or `http://localhost:<actualPort>`. Otherwise return `403`.
4. **Per-session API token**:
   - On server startup, generate `sessionToken = crypto.randomBytes(24).toString("hex")`.
   - `GET /` injects `<meta name="ctxbin-token" content="${sessionToken}">` into the HTML response (served with `Cache-Control: no-store`).
   - All `/api/*` endpoints require header `X-Ctxbin-Token` matching `sessionToken` via `crypto.timingSafeEqual`. Missing/invalid tokens return `403`.
5. **Response headers**:
   - HTML (`GET /`): `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`.
   - API (`/api/*`): `Content-Type: application/json; charset=utf-8`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`.
   - Static assets (`/assets/*`): `X-Content-Type-Options: nosniff`, `Cache-Control: no-cache`.
6. **Request body limits**:
   - Cap JSON request bodies at `2 * 1024 * 1024` bytes (2 MB); reject larger payloads with `413 Payload Too Large` and malformed JSON with `400`.
7. **XSS-safe Markdown rendering**:
   - The client never uses `innerHTML`. Markdown is parsed into structured blocks/inlines and rendered as Lithent VDOM elements (`h1`..`h6`, `p`, `ul`, `ol`, `li`, `pre`/`code`, `blockquote`, `hr`, `table`, `strong`, `em`, `code`, `a`).
   - Links only render as clickable `<a target="_blank" rel="noopener noreferrer">` when the URL starts with `http://` or `https://`; all other schemes (e.g., `javascript:`, `data:`) render as plain text.

---

## HTTP API Contract

All endpoints live under `/api/*`, require `X-Ctxbin-Token`, and return JSON.
Keys may contain `/` (e.g., `@scope/pkg/feat/login`), so item endpoints pass `key` via query parameter (`?key=<encoded>`) on `GET`/`DELETE` and via JSON body on `POST`/`PUT`.

Error format:
```json
{ "error": { "code": "INVALID_INPUT", "message": "..." } }
```
HTTP status mapping:
- `INVALID_INPUT` / `MISSING_KEY` / `TYPE_MISMATCH` -> `400`
- `READONLY` / `FORBIDDEN` -> `403`
- `NOT_FOUND` -> `404`
- `PAYLOAD_TOO_LARGE` -> `413`
- `NETWORK` -> `502`
- Unexpected / `IO` -> `500`

### Endpoints

| Method | Path | Mode | Description |
| --- | --- | --- | --- |
| `GET` | `/api/info` | Read | `{ version, storeHost, defaultProject, gitCheckProject, readonly }` |
| `GET` | `/api/branches` | Read | Query: `project`, `status`. Calls `listBranches(store, { all: true })`, extracts all distinct project names, then applies optional filters. Returns `{ items, projects, warnings }`. |
| `GET` | `/api/branches/git-status` | Read | Manual git check for the current repository only (`git ls-remote --heads origin` with `GIT_TERMINAL_PROMPT=0`, 10s timeout). Returns `{ project, remote, remoteBranches, checkedAt }`, `400 NOT_IN_GIT` when started outside git, or `502 NETWORK` on remote/auth failure. |
| `POST` | `/api/branches` | Write | Body: `{ key, desc, status?, by? }`. Calls `setBranch(store, key, ...)`. Returns `{ key, record }`. |
| `POST` | `/api/branches/done` | Write | Body: `{ key, desc?, by? }`. Calls `markBranchDone(store, key, ...)`. Returns `{ key, record }`. |
| `DELETE` | `/api/branches?key=...&withCtx=0\|1` | Write | Calls `deleteBranch(store, key, { withCtx })`. Returns `{ deleted: true, key, withCtx }`. |
| `GET` | `/api/ctx` | Read | Calls `store.keys("ctx")` (`HKEYS ctx`). Returns `{ keys, projects }` (project prefix extracted via `splitBranchKey` when `/` exists). |
| `GET` | `/api/ctx/item?key=...` | Read | Calls `store.get("ctx", key)`. Returns `{ key, raw, body, meta, bytes }` (`meta` via `extractMetadata`, `body` via `stripMetadata`). `404` if null. |
| `PUT` | `/api/ctx/item` | Write | Body: `{ key, body, by?, raw? }`. Validates non-empty key (no control chars). Stores `raw ? body : injectMetadata(body, { savedAt: now, by })`. Returns `{ key, raw, body, meta, bytes }`. |
| `DELETE` | `/api/ctx/item?key=...` | Write | Calls `store.delete("ctx", key)`. Returns `{ deleted: true, key }`. |
| `GET` | `/api/skills` | Read | Calls `store.keys("skill")`. Returns `{ keys }`. |
| `GET` | `/api/skills/item?key=...` | Read | Calls `store.get("skill", key)`. Detects type with `detectSkillValueType`: `string` (`{ raw, body, meta }`), `skillref` (`{ raw, skillref }`), or `skillpack` (`{ bytes, archiveBytes, entries, inspectError? }`). |
| `GET` | `/api/agents` | Read | Calls `store.keys("agent")`. Returns `{ keys }`. |
| `GET` | `/api/agents/item?key=...` | Read | Calls `store.get("agent", key)`. Returns `{ key, raw, body, meta, bytes }`. |

### `skillpack` Inspection Helper

When inspecting a `skillpack` item in `GET /api/skills/item`:
- Decode the Base64 payload after `SKILLPACK_HEADER`, write to a temporary file inside `os.tmpdir()`, inspect entry metadata via existing `listTarEntries()` (path, type, size), and remove the temp directory in `finally`.
- Never write into the user's workspace and never extract file contents to disk.
- If the archive is corrupt or exceeds `MAX_SKILLPACK_BYTES`, return `{ key, type: "skillpack", bytes, archiveBytes, entries: [], inspectError: "..." }` instead of failing the whole viewer.

---

## Frontend Architecture (`lithent` + Build Pipeline)

### Build & Packaging

- Add `lithent` (`^1.31.2`) to root `devDependencies` ONLY.
- Add `tsconfig.viewer.json` extending/mirroring strict TS settings with `lib: ["DOM", "DOM.Iterable", "ES2022"]`, `jsx: "react-jsx"`, `jsxImportSource: "lithent"`, `include: ["src/viewer/client", "src/viewer/shared.ts", "src/viewer/markdown-parser.ts", "src/viewer/resume.ts"]`.
- Update root `tsconfig.json` to exclude `src/viewer/client` so Node server code remains strictly typed without DOM globals.
- Update `tsup.config.ts` to export a multi-config array:
  1. Existing Node CJS build (`src/cli.ts`, `src/index.ts` -> `dist/`).
  2. Browser client build (`src/viewer/client/main.tsx` -> `dist/viewer/app.js` + `dist/viewer/app.css`, `platform: "browser"`, `format: ["iife"]`, `target: "es2022"`, `minify: true`, `sourcemap: false`, `noExternal: [/.*/]`, `esbuildOptions` configuring `jsx: "automatic"`, `jsxImportSource: "lithent"`).
- `package.json` `"files"` already includes `"dist"`, so `dist/viewer/app.js` and `dist/viewer/app.css` ship automatically inside the npm tarball with zero new runtime dependencies.

### UI Structure & UX

- **Header**: `ctxbin` brand, store host pill, `read-only` badge (when active), tab navigation (`Branches`, `Contexts`, `Skills`, `Agents`) with loaded counts, Refresh button, Light/Dark theme toggle.
- **Branches Tab**:
  - Toolbar: project selector (`All projects` + distinct projects; initialized to `defaultProject`), status filter (`All` / `Active` / `Done`), text search, `+ New Branch` button (hidden in `--readonly`).
  - List grouped by `[active]` and `[done]`, displaying key, status badge, `[ctx]` clickable pill (navigates to `Contexts` tab and opens that key), description, updated date, and `by` actor.
  - Detail/Edit pane: view timestamps (`createdAt`, `updatedAt`, `doneAt`), edit description & actor, quick `Mark Done` / `Reopen Active` action, and `Delete` button opening a confirmation modal (with unchecked-by-default `"Also delete matching ctx"` checkbox when `hasCtx` is true).
- **Contexts Tab**:
  - Two-pane layout: left sidebar with project filter, search box, `+ New Context` button, and scrollable key list (`HKEYS ctx`); right pane lazy-loads the selected key.
  - Detail header: key, metadata pills (`savedAt`, `by`, byte size), `Preview` / `Raw` toggle, `Copy`, `Edit`, `Delete` (confirmation modal).
  - Edit mode: monospace textarea editing the body (default, preserving `ctxbin-meta@1` metadata on save) with optional `by` field, Save / Cancel actions.
- **Skills & Agents Tabs (Read-Only)**:
  - Two-pane layout with key search and lazy-loaded detail pane.
  - `Skills`: type badge (`markdown`, `skillref`, `skillpack`), `Preview`/`Raw` for markdown, structured GitHub card (repo URL, path, ref/track) for `skillref`, and file table (path, type, size) for `skillpack`.
  - `Agents`: metadata banner, `Preview`/`Raw` toggle, `Copy` button.
- **Error & Empty States**:
  - Inline banner for API/network errors (with retry), clear empty states when a hash has no keys, and non-blocking toast notifications for save/delete/copy feedback.

---

## Decision Checklist

- [x] **DC-1 (Resource scope)**: Include all four Redis hashes (`branch`, `ctx`, `skill`, `agent`) in the viewer.
  - Rationale: Confirmed by user; provides a single unified dashboard for everything `ctxbin` stores while keeping `branch` and `ctx` front-and-center.
  - Validated by: `tests/viewer-api.test.js`, `M-1`, `M-3`, `M-4`, `M-5`.
- [x] **DC-2 (Write scope)**: Enable management actions for `branch` (create/edit/done/reopen/delete with optional `withCtx`) and `ctx` (create/edit/delete); keep `skill` and `agent` read-only in v1, plus a global `--readonly` flag.
  - Rationale: Confirmed by user; covers daily branch/context workflows while avoiding corruption of packed/referenced skills or sync metadata.
  - Validated by: `tests/viewer-api.test.js`, `M-3`, `M-4`, `M-6`.
- [x] **DC-3 (Markdown rendering)**: Implement a lightweight, zero-dependency Markdown-to-Lithent-VDOM renderer with `Preview` / `Raw` toggle and separated `ctxbin-meta@1` metadata banner.
  - Rationale: Confirmed by user; eliminates `innerHTML` XSS risks completely and avoids adding heavy parser/sanitizer dependencies to the npm bundle.
  - Validated by: `tests/viewer-markdown.test.js`, `M-4`, `M-8`.
- [x] **DC-4 (Key transport in HTTP API)**: Pass Redis keys containing slashes (`@scope/pkg/feat/foo`) as query parameters (`?key=...`) on `GET`/`DELETE` and in JSON bodies on `POST`/`PUT`, rather than URL path segments.
  - Rationale: Avoids `%2F` path-decoding ambiguities and keeps routing deterministic with `node:http` and `URL`.
  - Validated by: `tests/viewer-api.test.js`.
- [x] **DC-5 (Frontend bundling & zero runtime deps)**: Place `lithent` in `devDependencies` only and bundle `src/viewer/client/main.tsx` into `dist/viewer/app.js` + `dist/viewer/app.css` via `tsup` (esbuild), using pure CSS (no Tailwind/Vite in root).
  - Rationale: Keeps `package.json` runtime dependencies unchanged (3 packages), preserves fast `npx ctxbin` installs, and reuses the existing `tsup` build tool.
  - Validated by: `npm pack --dry-run` size check, `M-2`, `M-10`.
- [x] **DC-6 (Localhost security)**: Bind strictly to `127.0.0.1`, keep Upstash credentials server-side, validate `Host` and `Origin`, require a per-session `X-Ctxbin-Token` on all `/api/*` endpoints, and emit strict CSP headers.
  - Rationale: Prevents malicious web pages visited in the same browser from reading or mutating private Redis contexts via CSRF or DNS rebinding.
  - Validated by: `tests/viewer-server.test.js`, `M-7`.
- [x] **DC-7 (Lazy list loading)**: Use `HKEYS` (`store.keys()`) for `ctx`, `skill`, and `agent` lists and `HGET` on selection; keep `listBranches()` (`HGETALL branch` + `HKEYS ctx`) for `branch`.
  - Rationale: Prevents downloading potentially multi-megabyte `ctx` or `skillpack` payloads just to render the sidebar list.
  - Validated by: `tests/viewer-api.test.js`.
- [x] **DC-8 (Port selection)**: Default to `127.0.0.1:4317`, falling back to an ephemeral OS port (`0`) if `4317` is occupied when `--port` is omitted; fail fast with `CTXBIN_ERR IO` if an explicit `--port` is unavailable.
  - Rationale: Gives a predictable URL for bookmarks/reloads while never failing unexpectedly when multiple viewers run concurrently.
  - Validated by: `tests/viewer-server.test.js`, `M-1`.
- [x] **DC-9 (Documentation placement & language)**: Store canonical docs in `docs/viewer/` written in English, matching `docs/branch-tracking/` and `docs/local-sync/`.
  - Rationale: Confirmed by user; maintains repository consistency.
  - Validated by: Doc review in Phase 1.
- [x] **DC-10 (Bidirectional `Contexts` ↔ `Branches` join on client)**: Join `ctx` keys with the already-loaded `branches` list in the UI to show `active` / `done` / `unlinked` status, link filters, `Open branch →`, and inline `+ Track branch` creation.
  - Rationale: Zero extra Redis requests; works seamlessly for non-git keys (which simply appear unlinked without errors).
  - Validated by: `tests/viewer-api.test.js`, headless browser smoke check, `M-11`.
- [x] **DC-11 (Git-agnostic, locale-aware resume prompt)**: `Copy resume` auto-detects the browser's primary language (`ko*` -> Korean prompt, otherwise English — no extra UI toggle) and copies a `npx ctxbin ctx load <key>` prompt when a `ctx` exists (or a `ctxbin branch load <key>` prompt for branches without `ctx`), quoting keys only when shell-special characters appear.
  - Rationale: Works uniformly across git and non-git keys without forcing `git checkout`, and ensures Korean users receive Korean responses on the first turn without adding UI clutter.
  - Validated by: Unit tests + `M-12`.
- [x] **DC-12 (Progressive-enhancement manual `Check git`)**: Run `git ls-remote --heads origin` strictly on manual user click, strictly scoped to the current local git repo's `gitCheckProject`, with `GIT_TERMINAL_PROMPT=0`; hide the control outside git repos and never mark branches from other projects as `gone?`.
  - Rationale: Works across GitHub, GitLab, and corporate remotes with zero false positives across multi-environment stores and zero impact on non-git usage.
  - Validated by: `tests/viewer-api.test.js`, `tests/viewer-integration.test.js`, `M-13`.
