# Local Web Viewer (`ctxbin viewer`) — manual test checklist

Use a dedicated test Upstash store (or mock store) before running mutation checks against real contexts or branches.

- [ ] **M-1 (Launch, port fallback, and clean shutdown)**: Inside a git repo, run `npx ctxbin viewer` (or `node dist/cli.js viewer`). Open a second terminal and run it again without `--port`, then run with `--port <busy-port>`.
  Pass: First instance binds `127.0.0.1:4317`, prints the URL, and opens the default browser; second instance automatically picks a free port; explicit busy `--port` fails with `CTXBIN_ERR IO`; `Ctrl+C` exits cleanly.
- [ ] **M-2 (Lightweight bundle & zero new runtime dependencies)**: Inspect `package.json` `dependencies` and check sizes of `dist/viewer/app.js` and `dist/viewer/app.css` after `pnpm build`.
  Pass: `dependencies` still contains only `smol-toml`, `tar`, `yaml`; `dist/viewer/` minified assets total <= 60 KB uncompressed; `node dist/cli.js --version` and `ctxbin branch list` show no noticeable startup regression.
- [ ] **M-3 (Branches tab management & `[ctx]` navigation)**: With at least two projects and both `active` and `done` branches (one with a matching `ctx`), test project filter, status filter, search, creating a branch, editing description, toggling `Mark Done` / `Reopen`, clicking `[ctx]`, and deleting with and without `Also delete matching ctx`.
  Pass: Default project filter matches the current git repo; `[ctx]` opens that exact key in the `Contexts` tab; `Mark Done` never deletes records or git branches; Delete requires explicit confirmation and `Also delete matching ctx` defaults to unchecked.
- [ ] **M-4 (Contexts tab lazy load, Preview/Raw, edit, and delete)**: Open the `Contexts` tab with multiple `ctx` entries (both with and without `ctxbin-meta@1` headers).
  Pass: Initial load calls only `HKEYS ctx` (check browser Network tab — no full-body download until clicking a key); metadata (`savedAt`, `by`) displays separately from body; `Preview` / `Raw` toggle switches cleanly; editing saves updated `savedAt` metadata; deleting requires confirmation.
- [ ] **M-5 (Skills & Agents read-only inspection)**: Inspect a markdown `skill`, a `skillref` skill, a `skillpack` skill, and an `agent` entry.
  Pass: Correct type badges appear; `skillref` shows GitHub URL/path/ref; `skillpack` displays archive size and contained file list; markdown `skill` and `agent` support `Preview` / `Raw` and `Copy`; no edit/delete controls are shown.
- [ ] **M-6 (`--readonly` mode)**: Start with `node dist/cli.js viewer --readonly --no-open`.
  Pass: UI shows a `read-only` badge and hides/disables create, edit, done/reopen, and delete actions; direct `POST`/`PUT`/`DELETE` requests to `/api/*` return HTTP `403`.
- [ ] **M-7 (Security & credential isolation)**: Inspect page source, network responses, and test `/api/info` without `X-Ctxbin-Token` or with a spoofed `Host`/`Origin` header.
  Pass: `CTXBIN_STORE_TOKEN` never appears anywhere in HTML, JS, or JSON responses; requests without valid `X-Ctxbin-Token` or with foreign `Host`/`Origin` return `403`; response headers include strict CSP and `Cache-Control: no-store`.
- [ ] **M-8 (XSS safety in Markdown preview)**: Save a test `ctx` containing `<script>alert(1)</script>`, `<img src=x onerror=alert(1)>`, and `[click](javascript:alert(1))`, then open it in `Preview` mode.
  Pass: No script executes, no `onerror` fires, raw HTML displays as literal text, and the `javascript:` link is rendered as non-clickable text.
- [ ] **M-9 (Docs & bundled help)**: Run `node dist/cli.js help` and read `README.md`.
  Pass: `ctxbin viewer` and its flags (`--port`, `--no-open`, `--project`, `--readonly`) are documented accurately.
- [ ] **M-10 (Package smoke test)**: Run `npm pack` and test `ctxbin viewer --no-open` from an isolated directory outside the repo checkout.
  Pass: `dist/viewer/app.js` and `dist/viewer/app.css` are resolved properly from the installed package and the UI loads in a browser without missing assets.
