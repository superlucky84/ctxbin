# Local Web Viewer (`ctxbin viewer`) — implementation

## Phase 1 — Requirements and design: done

Refs: RQ-1, RQ-2, RQ-3, RQ-4, RQ-5, RQ-6, RQ-7, RQ-8, RQ-9, RQ-10, DC-1, DC-2, DC-3, DC-4, DC-5, DC-6, DC-7, DC-8, DC-9

- Entry: Repository on `main` (`b648927789bf3cd8a06ff4b72ec32086fc415292`), user decisions confirmed on resource scope, write scope, markdown rendering, and doc conventions.
- [x] Author `docs/viewer/REQUIREMENTS.md` with stable IDs (`RQ-1`..`RQ-10`), constraints, and non-goals.
- [x] Author `docs/viewer/DESIGN.md` with architecture, CLI/API/security contracts, Lithent bundling plan, and resolved decisions (`DC-1`..`DC-9`).
- [x] Author `docs/viewer/IMPLEMENT.md` with phased plan, baseline tests, hardening and integration phases.
- [x] Author `docs/viewer/MANUAL_TEST_CHECKLIST.md` (`M-1`..`M-10`).
- Baseline: Verify all four docs are aligned, non-contradictory, and cover all confirmed decisions.
- Exit: Planning complete and ready for Phase 2 implementation.

Files:
- `docs/viewer/REQUIREMENTS.md` (added)
- `docs/viewer/DESIGN.md` (added)
- `docs/viewer/IMPLEMENT.md` (added)
- `docs/viewer/MANUAL_TEST_CHECKLIST.md` (added)

## Phase 2 — Local viewer server, API, and CLI wiring: done

Refs: RQ-1, RQ-2, RQ-3, RQ-4, RQ-5, RQ-6, RQ-7, RQ-8, RQ-9, DC-1, DC-2, DC-4, DC-6, DC-7, DC-8, M-1, M-6, M-7

- Entry: Phase 1 complete.
- [x] Add shared API types in `src/viewer/shared.ts`.
- [x] Implement `src/viewer/api.ts`: `/api/info`, `/api/branches` (`GET`/`POST`/`POST /done`/`DELETE`), `/api/ctx` (`GET`/`GET /item`/`PUT /item`/`DELETE /item`), `/api/skills` (`GET`/`GET /item` with safe `skillpack` entry listing and `skillref` parsing), `/api/agents` (`GET`/`GET /item`), `--readonly` enforcement, and 2 MB body cap.
- [x] Implement `src/viewer/server.ts` (`node:http` bound strictly to `127.0.0.1`, default port `4317` with fallback when omitted, `Host`/`Origin`/`X-Ctxbin-Token` checks, CSP & no-store headers, HTML shell with injected token meta tag, static asset serving from `dist/viewer/`) and `src/viewer/open-browser.ts`.
- [x] Wire `ctxbin viewer [--port <port>] [--no-open] [--project <name>] [--readonly]` into `src/cli.ts` with strict flag isolation from other commands and lazy module loading; export viewer server factory in `src/index.ts` if useful for programmatic tests.
- [x] Add `tests/viewer-api.test.js` and `tests/viewer-server.test.js` against a mock `Store`.
- Baseline: `pnpm test` and `pnpm exec tsc --noEmit` pass.
- Exit: `ctxbin viewer --no-open` serves all `/api/*` endpoints securely with zero new runtime dependencies.

Files:
- `src/viewer/shared.ts` (added)
- `src/viewer/api.ts` (added)
- `src/viewer/open-browser.ts` (added)
- `src/viewer/server.ts` (added)
- `src/cli.ts` (modified)
- `src/index.ts` (modified)
- `tests/viewer-api.test.js` (added)
- `tests/viewer-server.test.js` (added)
- `docs/viewer/IMPLEMENT.md` (modified)

## Phase 3 — Lithent build setup and XSS-safe Markdown renderer: done

Refs: RQ-2, RQ-5, RQ-6, RQ-8, DC-3, DC-5, M-2, M-8

- Entry: Phase 2 complete.
- [x] Add `lithent` (`^1.21.4`) to `devDependencies` in `package.json` (verify `dependencies` unchanged).
- [x] Add `tsconfig.viewer.json` for browser/Lithent JSX type-checking and update `tsconfig.json` to exclude `src/viewer/client` (add a `typecheck` script covering both configs).
- [x] Update `tsup.config.ts` to build `src/viewer/client/main.tsx` into `dist/viewer/app.js` and `dist/viewer/app.css` (minified IIFE, no sourcemap, `lithent` bundled).
- [x] Implement `src/viewer/client/markdown.tsx` (pure Markdown parser producing block/inline AST rendered directly to Lithent VDOM nodes, zero `innerHTML`, `http://`/`https://`-only links) and export the parser so Node tests can validate edge cases.
- [x] Add `tests/viewer-markdown.test.js` covering headings, lists, code fences, inline styles, tables, blockquotes, raw HTML escaping, and `javascript:` / `data:` URL blocking.
- Baseline: `pnpm build`, both `tsc --noEmit` checks, and `pnpm test` pass; `dist/viewer/` assets build cleanly within size budget.
- Exit: Lithent client bundle compiles cleanly with `tsup` and Markdown parsing is verified safe.

Files:
- `package.json` (modified)
- `pnpm-lock.yaml` (modified)
- `tsconfig.json` (modified)
- `tsconfig.viewer.json` (added)
- `tsup.config.ts` (modified)
- `src/index.ts` (modified)
- `src/viewer/markdown-parser.ts` (added)
- `src/viewer/client/markdown.tsx` (added)
- `src/viewer/client/main.tsx` (added)
- `src/viewer/client/styles.css` (added)
- `tests/viewer-markdown.test.js` (added)
- `docs/viewer/IMPLEMENT.md` (modified)

## Phase 4 — Lithent UI implementation (all 4 tabs + management actions): done

Refs: RQ-3, RQ-4, RQ-5, RQ-6, RQ-7, DC-1, DC-2, DC-3, DC-5, DC-7, M-2, M-3, M-4, M-5, M-6

- Entry: Phase 3 complete.
- [x] Implement `src/viewer/client/api.ts` (token-authenticated fetch helper + typed errors) and `src/viewer/client/styles.css` (pure CSS with light/dark theme tokens and responsive layout).
- [x] Implement shared UI components (`ConfirmModal`, `MarkdownPane` with metadata banner + Preview/Raw toggle + Copy button, toast notifications).
- [x] Implement `BranchesView`: project/status/search filters, grouped `[active]`/`[done]` list, `[ctx]` jump-to-context pill, detail/edit panel, create branch form, `Mark Done` / `Reopen`, and Delete modal with unchecked-by-default `withCtx` option.
- [x] Implement `ContextsView`: project/search sidebar over `HKEYS ctx`, lazy body fetch, Preview/Raw toggle, create/edit body with metadata preservation, and Delete modal.
- [x] Implement `SkillsView` (markdown Preview/Raw, `skillref` card, `skillpack` file list & size summary) and `AgentsView` (metadata banner + Preview/Raw + Copy) as read-only views.
- [x] Implement `App` shell: header with store host, `--readonly` badge/gating, tab navigation with counts, refresh, theme toggle, and cross-tab navigation (`branch -> ctx`).
- Baseline: `pnpm build`, both `tsc --noEmit` checks, `pnpm test`, and verify `dist/viewer/` bundle size <= 60 KB uncompressed.
- Exit: Complete interactive UI renders cleanly and supports all required read and management workflows.

Files:
- `src/viewer/client/api.ts` (added)
- `src/viewer/client/format.ts` (added)
- `src/viewer/client/styles.css` (modified)
- `src/viewer/client/main.tsx` (modified)
- `src/viewer/client/components/App.tsx` (added)
- `src/viewer/client/components/BranchesView.tsx` (added)
- `src/viewer/client/components/ContextsView.tsx` (added)
- `src/viewer/client/components/SkillsView.tsx` (added)
- `src/viewer/client/components/AgentsView.tsx` (added)
- `src/viewer/client/components/ConfirmModal.tsx` (added)
- `src/viewer/client/components/MarkdownPane.tsx` (added)
- `docs/viewer/IMPLEMENT.md` (modified)

## Phase 5 — Documentation & bundled help updates: done

Refs: RQ-9, RQ-10, M-9

- Entry: Phase 4 complete.
- [x] Update `README.md` with `ctxbin viewer` usage, options (`--port`, `--no-open`, `--project`, `--readonly`), and security/readonly notes.
- [x] Update `skills/ctxbin/SKILL.md` with a concise note on `ctxbin viewer` (clarifying it is a local interactive UI for users, not for non-interactive agent automation).
- Baseline: `pnpm build` and `pnpm test` pass; `node dist/cli.js help` reflects the updated skill text.
- Exit: User-facing docs and bundled help accurately document `ctxbin viewer`.

Files:
- `README.md` (modified)
- `skills/ctxbin/SKILL.md` (modified)
- `docs/viewer/IMPLEMENT.md` (modified)

## Phase 6 — Test Hardening: done

Refs: RQ-1, RQ-2, RQ-4, RQ-5, RQ-6, RQ-7, RQ-8, RQ-9, DC-2, DC-3, DC-4, DC-6, DC-8, M-6, M-7, M-8

- Entry: Phase 5 complete.
- [x] Harden server security tests: wrong `Host` (DNS rebinding), mismatched `Origin`, missing/wrong `X-Ctxbin-Token`, oversized body (>2 MB -> `413`), malformed JSON (`400`), unknown routes (`404`), and `--readonly` rejecting every write endpoint (`403`).
- [x] Harden data edge-case tests: scoped keys (`@scope/pkg/feat/sub/branch`), URL-encoded special characters in `?key=`, corrupt branch JSON skipped gracefully, corrupt `skillpack` base64/tar returning `inspectError` without crashing, `ctx` values without `ctxbin-meta@1` header, and foreign CLI flags rejected across `viewer` and existing commands.
- [x] Verify non-viewer CLI startup does not import or read `dist/viewer/` assets and `package.json` `dependencies` remains strictly `["smol-toml", "tar", "yaml"]`.
- Baseline: Full `pnpm test` and both `tsc --noEmit` checks pass with 0 failures.
- Exit: All security, validation, and corruption edge cases return deterministic errors with zero data loss or credential leakage.

Files:
- `tests/viewer-api.test.js` (modified)
- `tests/viewer-server.test.js` (modified)
- `tests/viewer-markdown.test.js` (modified)
- `docs/viewer/IMPLEMENT.md` (modified)

## Phase 7 — Integration Test: done

Refs: RQ-1, RQ-2, RQ-3, RQ-4, RQ-5, RQ-6, RQ-7, RQ-8, RQ-9, RQ-10, M-1, M-2, M-3, M-4, M-5, M-6, M-7, M-8, M-9, M-10

- Entry: Phase 6 complete.
- [x] Add end-to-end integration test (`tests/viewer-integration.test.js`) spawning `node dist/cli.js viewer --port 0 --no-open` against a disposable mock Upstash HTTP server: parse listening URL, fetch HTML + token, exercise full branch lifecycle (`create -> done -> delete --with-ctx`), ctx lifecycle (`create -> read -> edit -> delete`), skill (`string` / `skillref` / `skillpack`) & agent reads, and verify clean `SIGINT` exit.
- [x] Verify `npm pack --dry-run` (or tarball inspection) includes `dist/viewer/app.js` and `dist/viewer/app.css`, excludes `src/` and `docs/`, and keeps bundle size within budget.
- [x] Record validation results and update Handoff block.
- Baseline: `pnpm test`, `pnpm exec tsc --noEmit`, `pnpm exec tsc -p tsconfig.viewer.json --noEmit`, and package smoke check all pass.
- Exit: Feature is verified end-to-end and ready for manual browser review (`MANUAL_TEST_CHECKLIST.md`).

Files:
- `tests/viewer-integration.test.js` (added)
- `docs/viewer/IMPLEMENT.md` (modified)

## Phase 8 — Review fixes: done

Refs: RQ-1, RQ-2, RQ-4, RQ-5, RQ-6, RQ-8, DC-3, DC-5, DC-6, DC-8

- Entry: Consolidated `doc-driven-reviewer-v1` review completed after Phase 7.
- [x] Fix Lithent `<select>` DOM desync on async initial load by binding explicit `selected` attributes on `<option>` elements in `BranchesView` and `ContextsView`.
- [x] Fix stale filtered-out branch selection in `BranchesView` and replace nested interactive `[ctx]` pill with separate accessible buttons.
- [x] Apply `defaultProject` initial filter in `ContextsView` and move `targetKey` / refresh sync into `mountCallback`/`updateCallback` (zero render-time side effects).
- [x] Add `refreshSeq` concurrency guard + `refreshVersion` detail re-sync across `App`, `ContextsView`, `SkillsView`, and `AgentsView`, plus unmount `fetchSeq` invalidation and inline `Retry` button.
- [x] Harden `ConfirmModal` (`Escape` ignored while busy, reset `checked` when checkbox hidden, keyed modal instances).
- [x] Harden server/CLI/parser: shutdown ordering + `.catch()` guard in `src/cli.ts`, strict empty `Origin` check and wrapped fallback port error in `src/viewer/server.ts`, premature abort handling and graceful corrupt `skillref` handling in `src/viewer/api.ts`, strict loopback regex in `src/viewer/open-browser.ts`, bounded blockquote recursion + intraword underscore preservation in `src/viewer/markdown-parser.ts`.
- [x] Add regression tests for intraword underscores, deeply nested blockquotes, corrupt `skillref`, empty `Origin`, and isolated non-viewer CLI startup without `dist/viewer/`.
- Baseline: `pnpm typecheck` and `pnpm test` pass (136 passed, 0 failed, 2 env skips); `dist/viewer/` total 51.44 KB <= 60 KB.
- Exit: All Critical and Medium review findings resolved and verified.

Files:
- `src/cli.ts` (modified)
- `src/viewer/server.ts` (modified)
- `src/viewer/open-browser.ts` (modified)
- `src/viewer/api.ts` (modified)
- `src/viewer/shared.ts` (modified)
- `src/viewer/markdown-parser.ts` (modified)
- `src/viewer/client/styles.css` (modified)
- `src/viewer/client/components/App.tsx` (modified)
- `src/viewer/client/components/BranchesView.tsx` (modified)
- `src/viewer/client/components/ContextsView.tsx` (modified)
- `src/viewer/client/components/SkillsView.tsx` (modified)
- `src/viewer/client/components/AgentsView.tsx` (modified)
- `src/viewer/client/components/ConfirmModal.tsx` (modified)
- `tests/viewer-api.test.js` (modified)
- `tests/viewer-server.test.js` (modified)
- `tests/viewer-markdown.test.js` (modified)
- `docs/viewer/DESIGN.md` (modified)
- `docs/viewer/IMPLEMENT.md` (modified)

## Phase 9 — Bidirectional links, resume prompt, and progressive `Check git`: done

Refs: RQ-11, RQ-12, RQ-13, DC-10, DC-11, DC-12, M-11, M-12, M-13

- Entry: Phase 8 released in `ctxbin@1.10.1`, feature branch `feat/viewer-enhancements` created, `REQUIREMENTS.md` / `DESIGN.md` / `MANUAL_TEST_CHECKLIST.md` and `docs/TODO.md` updated.
- [x] Extend `src/viewer/shared.ts` with `gitCheckProject` on `ViewerInfo` and `ViewerGitStatusResponse`.
- [x] Implement `GET /api/branches/git-status` in `src/viewer/api.ts` + `src/viewer/git-check.ts` (`git ls-remote --heads origin`, `GIT_TERMINAL_PROMPT=0`, 10s timeout, injectable test hook, `400 NOT_IN_GIT` outside git, `502 NETWORK` on git failure, allowed in `--readonly`).
- [x] Wire `gitRepoRoot` and `gitProject` from `tryGetGitContext()` in `src/cli.ts` into `startViewerServer`.
- [x] Add `buildResumePrompt` helper in `src/viewer/resume.ts` and `Copy resume` button in both `BranchesView` and `ContextsView`.
- [x] Add bidirectional `Contexts` ↔ `Branches` linking in `App.tsx`, `ContextsView.tsx`, and `BranchesView.tsx` (status pills `active`/`done`, link filter `All`/`Active`/`Done`/`Unlinked`, `Open branch →`, inline `+ Track branch` form for valid unlinked `<project>/<branch>` keys).
- [x] Add manual `Check git` button in `BranchesView.tsx` (hidden when `gitCheckProject === null`), tagging only current-project branches absent from `origin` with a non-destructive `gone?` pill.
- Baseline: `pnpm typecheck`, `pnpm test`, and `dist/viewer/` bundle size <= 60 KB uncompressed.
- Exit: All three enhancements work cleanly in both git and non-git environments with zero false positives.

Files:
- `docs/TODO.md` (added)
- `docs/viewer/REQUIREMENTS.md` (modified)
- `docs/viewer/DESIGN.md` (modified)
- `docs/viewer/MANUAL_TEST_CHECKLIST.md` (modified)
- `docs/viewer/IMPLEMENT.md` (modified)
- `tsconfig.viewer.json` (modified)
- `src/cli.ts` (modified)
- `src/index.ts` (modified)
- `src/viewer/shared.ts` (modified)
- `src/viewer/git-check.ts` (added)
- `src/viewer/resume.ts` (added)
- `src/viewer/api.ts` (modified)
- `src/viewer/server.ts` (modified)
- `src/viewer/client/api.ts` (modified)
- `src/viewer/client/styles.css` (modified)
- `src/viewer/client/components/App.tsx` (modified)
- `src/viewer/client/components/BranchesView.tsx` (modified)
- `src/viewer/client/components/ContextsView.tsx` (modified)
- `src/viewer/client/components/SkillsView.tsx` (modified)

## Phase 10 — Test Hardening (enhancements): done

Refs: RQ-11, RQ-12, RQ-13, DC-10, DC-11, DC-12, M-11, M-12, M-13

- Entry: Phase 9 complete.
- [x] Add unit tests for `parseLsRemoteHeads`, `sanitizeGitError`, `GET /api/branches/git-status` (outside git `400`, mock remote branches + `--readonly` allowed, error `502`), and `gitCheckProject` in `/api/info`.
- [x] Add unit tests for `buildResumePrompt` (standard keys, plain non-git keys, scoped keys, backticks/single quotes/shell metacharacters, multiline descriptions, branch without ctx).
- [x] Verify `dist/viewer/` stays within the 60 KB uncompressed budget and `package.json#dependencies` stays unchanged.
- Baseline: `pnpm typecheck` and `pnpm test` pass with 0 failures.
- Exit: Edge cases across git/non-git repos, readonly mode, and special keys are covered.

Files:
- `tests/viewer-api.test.js` (modified)
- `docs/viewer/IMPLEMENT.md` (modified)

## Phase 11 — Integration Test & Docs (enhancements): done

Refs: RQ-11, RQ-12, RQ-13, M-11, M-12, M-13

- Entry: Phase 10 complete.
- [x] Add end-to-end test spawning `ctxbin viewer` inside a temporary git repo with a bare `origin` remote and exercising `GET /api/branches/git-status` (detecting present branches and verifying disappearance after `git push origin --delete`), plus spawning outside git to verify `gitCheckProject === null`.
- [x] Run real headless Chrome smoke test verifying bidirectional `Contexts` ↔ `Branches` navigation, `+ Track branch`, `Copy resume`, and `Check git` `gone?` badge scoped strictly to current project.
- [x] Update `README.md` and `docs/src/pages/ViewerCommand.tsx` (EN/KO) with the new viewer capabilities.
- Baseline: `pnpm typecheck`, `pnpm test`, `pnpm --dir docs exec tsc --noEmit && pnpm --dir docs build --emptyOutDir` all pass.
- Exit: Feature branch verified end-to-end and ready for commit/review/release.

Files:
- `tests/viewer-integration.test.js` (modified)
- `README.md` (modified)
- `docs/src/pages/ViewerCommand.tsx` (modified)
- `docs/viewer/IMPLEMENT.md` (modified)

---

## Handoff

- Done: Phases 1–8 shipped in `ctxbin@1.10.1`. Phases 9–11 (bidirectional `Contexts` ↔ `Branches` linking, one-click `Copy resume`, progressive-enhancement `Check git`, and `docs/TODO.md` backlog) implemented and verified on `feat/viewer-enhancements`.
- Next: Review/commit `feat/viewer-enhancements`, merge into `main`, and release as `ctxbin@1.11.0` when ready.
- Blockers: none.
- Base commit: `89d9292` (`ctxbin@1.10.1`).

## Validation record — 2026-12-30 (Phases 9–11)

Environment: macOS, Node, pnpm, Headless Chrome.

- `pnpm typecheck`: passed (0 errors across root & viewer tsconfigs).
- `pnpm test`: 141 cases, 139 passed, 0 failed, 2 existing environment skips.
- `pnpm --dir docs exec tsc --noEmit && pnpm --dir docs build --emptyOutDir`: passed (0 errors).
- Viewer bundle size: `dist/viewer/app.js` 46.96 KB + `dist/viewer/app.css` 9.61 KB = 56.57 KB uncompressed (<= 60 KB budget); `package.json#dependencies` unchanged (`smol-toml`, `tar`, `yaml`).
- Real Headless Chrome smoke test: verified `Check git` flags only current-project missing branches (`gone: true` on `ctxbin/feat/merged`, `gone: false` on `ctxbin/feat/live` and `other/feat/remote-other`), non-git `plain-memo` shows `Copy resume` without `+ Track branch`, and `+ Track branch` -> `Open branch →` jumps cleanly to `Branches` with 0 console errors.

## Validation record — 2026-12-30

Environment: macOS, Node, pnpm.

- `pnpm typecheck` (`tsc --noEmit && tsc -p tsconfig.viewer.json --noEmit`): passed (0 errors).
- `pnpm test`: 138 cases, 136 passed, 0 failed, 2 existing environment skips.
  - `tests/viewer-api.test.js`: 6 cases (info sanitization, branch CRUD + `withCtx`, lazy `HKEYS ctx` + metadata/raw edit/delete, skill `string`/`skillref`/`skillpack`/corrupt-pack/corrupt-ref & agent reads, `--readonly` 403 enforcement, special keys & route/method hardening).
  - `tests/viewer-server.test.js`: 4 cases (HTML shell + CSP + token meta, asset allowlist & traversal denial, `Host`/foreign+empty `Origin`/`X-Ctxbin-Token` guards, 2 MB body cap, malformed JSON, busy explicit port fail-fast, omitted-port fallback, CLI flag isolation, isolated non-viewer startup without `dist/viewer/`, zero new runtime deps, <= 60 KB bundle budget).
  - `tests/viewer-markdown.test.js`: 3 cases (full block/inline syntax, raw HTML literal escaping, `javascript:`/`data:`/`file:` URL blocking, CRLF/unclosed fences/control-char/intraword-underscore/deep-blockquote hardening).
  - `tests/viewer-integration.test.js`: 2 cases (full spawned CLI end-to-end lifecycle against mock Upstash with `SIGINT` exit, `--readonly` mode with `SIGTERM` exit).
- Viewer bundle size: `dist/viewer/app.js` 42.02 KB + `dist/viewer/app.css` 9.42 KB = 51.44 KB uncompressed (<= 60 KB budget); `package.json#dependencies` unchanged (`smol-toml`, `tar`, `yaml`).
