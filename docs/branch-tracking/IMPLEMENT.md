# Branch tracking & global agent install — implementation

## Phase 1 — Requirements and design: done

Refs: RQ-1, RQ-2, RQ-3, RQ-4, RQ-5, RQ-6, RQ-7, RQ-8, RQ-9, RQ-10, DC-1, DC-2, DC-3, DC-4, DC-5, DC-6, DC-7, DC-8, DC-9, DC-10

- Entry: Feature branch `feat/branch-tracking-and-agents-install` created from `main` (`92321c350e49d683ef0eb04e8cc7c1e54701618f`), baseline test suite passing.
- [x] Author `REQUIREMENTS.md` with stable IDs (`RQ-1`..`RQ-10`), constraints, and non-goals.
- [x] Author `DESIGN.md` with `branch` hash schema, command contracts, outbox/hook design, and resolved decisions (`DC-1`..`DC-10`).
- [x] Author `IMPLEMENT.md` with phased plan, baseline tests, hardening/integration phases, and `MANUAL_TEST_CHECKLIST.md` (`M-1`..`M-10`).
- Baseline: Verify all four docs are aligned and non-contradictory.
- Exit: Planning complete and ready for Phase 2 implementation.

Files:
- `docs/branch-tracking/REQUIREMENTS.md` (added)
- `docs/branch-tracking/DESIGN.md` (added)
- `docs/branch-tracking/IMPLEMENT.md` (added)
- `docs/branch-tracking/MANUAL_TEST_CHECKLIST.md` (added)

## Phase 2 — Branch tracking namespace and CLI: done

Refs: RQ-1, RQ-2, RQ-3, RQ-4, RQ-5, RQ-8, RQ-10, DC-1, DC-2, DC-3, DC-4, DC-10, M-1, M-2, M-3, M-4

- Entry: Phase 1 complete.
- [x] Extend `src/git.ts` with helpers for git repo context (`getGitContext`, `tryGetGitContext`, `inferBranchKey`, `getGitHooksDir`) without changing `inferCtxKey()` behavior.
- [x] Implement `src/branch.ts`: record codec/validation, pending outbox read/write/remove/flush (create-if-absent), and `setBranch`, `markBranchDone`, `loadBranch`, `listBranches`, `deleteBranch`, `flushPendingBranches`.
- [x] Wire `ctxbin branch set|done|load|list|delete|flush` into `src/cli.ts` with strict flag validation and export library APIs in `src/index.ts`.
- [x] Add `tests/branch.test.js` covering CRUD, `done` no-auto-delete + `[auto]` warning, `list` project scoping / `[auto]` tip / `[ctx]` badge / `--json`, `--with-ctx` delete, and create-if-absent pending flush.
- Baseline: `pnpm test` passes including `tests/branch.test.js` and `pnpm exec tsc --noEmit`.
- Exit: Users and agents can track, complete, list, flush, and explicitly delete branch entries in the dedicated `branch` hash.

Files:
- `src/store.ts` (modified)
- `src/git.ts` (modified)
- `src/branch.ts` (added)
- `src/cli.ts` (modified)
- `src/index.ts` (modified)
- `tests/branch.test.js` (added)
- `docs/branch-tracking/REQUIREMENTS.md` (modified)
- `docs/branch-tracking/DESIGN.md` (modified)
- `docs/branch-tracking/IMPLEMENT.md` (modified)

## Phase 3 — Global bundled skill installer (`ctxbin agents install`): done

Refs: RQ-6, RQ-10, DC-6, DC-7, DC-10, M-5, M-6

- Entry: Phase 2 complete.
- [x] Implement `src/agents-install.ts`: bundled `SKILL.md` installation into Claude Code, Codex, and Antigravity with client auto-detection, `--target`, `--dry-run`, `--force`, `--local`, `--skills-dir`, and `.ctxbin-bundled.json` tracking separate from `.ctxbin-sync.json`.
- [x] Wire `ctxbin agents install` into `src/cli.ts` (before config loading so no Upstash credentials or network are required) and export in `src/index.ts`.
- [x] Add `tests/agents-install.test.js` covering auto-detection, explicit targets, `--local` shared `.agents/skills` deduplication, `--dry-run`, upgrade replacement, unmanaged/`sync` collision refusal without `--force`, and `sync --prune` coexistence.
- Baseline: `pnpm test` passes including `tests/agents-install.test.js` and `pnpm exec tsc --noEmit`.
- Exit: `ctxbin agents install` installs the bundled `ctxbin` skill locally without remote store access and coexists safely with `ctxbin sync`.

Files:
- `src/agents-install.ts` (added)
- `src/cli.ts` (modified)
- `src/index.ts` (modified)
- `tests/agents-install.test.js` (added)
- `docs/branch-tracking/IMPLEMENT.md` (modified)

## Phase 4 — First-commit Git hook and sandbox outbox (`ctxbin hook`): done

Refs: RQ-7, RQ-8, RQ-10, DC-4, DC-5, DC-9, DC-10, M-7, M-8

- Entry: Phase 3 complete.
- [x] Implement `src/hook.ts`: `installHooks`, `uninstallHooks`, `runPostCommitHook`, `runPrePushHook`, draft description builder (branch description -> commit subject -> generic/short subject + changed-file hint), protected-branch & merge/rebase skip guards, and short-timeout silent remote flush fallback.
- [x] Wire `ctxbin hook install|uninstall|run` into `src/cli.ts` and export in `src/index.ts`.
- [x] Add `tests/hook.test.js` covering hook install/uninstall idempotency, preserving existing hooks and custom `core.hooksPath`, first-commit pending creation when offline/sandboxed, skipping protected branches & second commits & rebase/merge, generic `wip` file-hint enrichment, `pre-push` flush, and create-if-absent preservation of richer remote entries.
- Baseline: `pnpm test` passes including `tests/hook.test.js` and `pnpm exec tsc --noEmit`.
- Exit: Repository hooks register first commits safely across online, offline, and sandboxed environments without blocking git operations.

Files:
- `src/hook.ts` (added)
- `src/cli.ts` (modified)
- `src/index.ts` (modified)
- `tests/hook.test.js` (added)
- `docs/branch-tracking/IMPLEMENT.md` (modified)

## Phase 5 — Bundled skill, README, and documentation updates: done

Refs: RQ-9, RQ-10, DC-8, M-9

- Entry: Phase 4 complete.
- [x] Update `skills/ctxbin/SKILL.md` and `scripts/copy-skills.js` description so `ctxbin help` and `ctxbin agents install` clearly document `branch`, `agents install`, `hook`, and the agent workflow rules for both local and cloud environments.
- [x] Update `README.md` with quick usage for `agents install`, `branch`, and `hook`.
- Baseline: `pnpm build`, `ctxbin help` inspection, and `pnpm test` (including bundled skill fallback tests).
- Exit: Bundled skill and user-facing docs match implemented CLI behavior accurately.

Files:
- `skills/ctxbin/SKILL.md` (modified)
- `scripts/copy-skills.js` (modified)
- `README.md` (modified)
- `docs/branch-tracking/IMPLEMENT.md` (modified)

## Phase 6 — Test Hardening: done

Refs: RQ-1, RQ-2, RQ-3, RQ-4, RQ-5, RQ-6, RQ-7, RQ-8, RQ-10, DC-1, DC-3, DC-4, DC-5, DC-6, DC-9, DC-10

- Entry: Phase 5 complete.
- [x] Verify edge cases: malformed/corrupt JSON in remote `branch` hash or pending files, detached HEAD handling, foreign/conflicting CLI flags across `branch`/`agents`/`hook`/`ctx`/`sync`/`backup`, Unicode/multiline `--desc` normalization, symlink/unsafe paths in `agents install`, and concurrent/interrupted pending files.
- [x] Verify `store.ts` custom timeout support for hook flush does not alter default `STORE_REQUEST_TIMEOUT_MS` for normal commands.
- Baseline: All unit and hardening tests pass with 0 failures and clean `tsc --noEmit`.
- Exit: Failure paths return deterministic `CTXBIN_ERR` codes (or silent exit 0 for hook runs) with zero data loss.

Files:
- `tests/branch.test.js` (modified)
- `tests/agents-install.test.js` (modified)
- `docs/branch-tracking/IMPLEMENT.md` (modified)

## Phase 7 — Integration Test: done

Refs: RQ-1, RQ-3, RQ-4, RQ-6, RQ-7, RQ-8, RQ-9, RQ-10, M-1, M-5, M-7, M-9, M-10

- Entry: Phase 6 complete.
- [x] Run end-to-end CLI flow against a disposable mock Upstash HTTP store and real temporary git repo: `agents install` -> `hook install` -> first commit offline (pending created) -> `branch list` (auto-flush + `[auto]` shown) -> `branch done` without `--desc` (warns) -> `branch done --desc` (cleanly marked done, git branch untouched) -> explicit `branch delete --with-ctx`.
- [x] Run full `pnpm test`, `pnpm exec tsc --noEmit`, and `npm pack --dry-run` smoke verification.
- [x] Update `IMPLEMENT.md` Handoff and validation record, then commit and push `feat/branch-tracking-and-agents-install`.
- Exit: Complete automated suite passes and feature branch is pushed for review.

Files:
- `tests/hook.test.js` (modified)
- `docs/branch-tracking/IMPLEMENT.md` (modified)

## Phase 8 — Review Follow-up Hardening: done

Refs: RQ-1, RQ-2, RQ-3, RQ-4, RQ-6, RQ-7, RQ-8, RQ-10, DC-1, DC-4, DC-5, DC-6, DC-9, DC-10, M-4

- Entry: `doc-driven-reviewer-v1` code review completed against `af25f68` (4 High, 6 Medium, 4 Low findings).
- [x] Fix H-1: support scoped npm package keys (`@scope/pkg/<branch>`) in `splitBranchKey` / `validateBranchKey` and `branch list`.
- [x] Fix H-2: add `HKEYS` (`store.keys`) and fetch `ctx` existence best-effort in `listBranches` without downloading `ctx` bodies.
- [x] Fix H-3 & H-4: verify `[ -x '<nodePath>' ]` + `node`/`ctxbin` fallback, detect `pnpm`/`yarn` `dlx` caches, and use callback replacer `() => normalizedBlock` for `$`-safe hook updates.
- [x] Fix M-1: add atomic `HSETNX` (`store.setIfAbsent`) for `flushPendingBranches`.
- [x] Fix M-2: clean `ctxbin/` directory and remove `ctxbin` from `.ctxbin-sync.json` when `agents install --force` takes over a remote-synced skill.
- [x] Fix M-3, M-4, M-5, M-6: remove unused `--force` from `hook install` docs, make `installHooks`/`uninstallHooks` two-phase preflight, reject `--project ""`, isolate `USERPROFILE` in CLI tests, and add stalled-server `timeoutMs` test.
- [x] Fix L-1..L-4: sync docs (`REQUIREMENTS.md`, `DESIGN.md`, `MANUAL_TEST_CHECKLIST.md`), preserve `doneAt`, sanitize `--by`, handle CRLF/0-byte/`safeChmod`/`core.quotePath=false`/`REVERT_HEAD`/tmp cleanup, use ASCII sort for `updatedAt`, and reuse `gitCtx` in `handleBranchCli`.
- Baseline: `pnpm exec tsc --noEmit`, `pnpm test`, and `npm pack --dry-run` pass with 0 failures.
- Exit: All High, Medium, and Low review items resolved and covered by automated regression tests.

Files:
- `src/store.ts` (modified)
- `src/branch.ts` (modified)
- `src/agents-install.ts` (modified)
- `src/hook.ts` (modified)
- `src/cli.ts` (modified)
- `src/index.ts` (modified)
- `tests/branch.test.js` (modified)
- `tests/agents-install.test.js` (modified)
- `tests/hook.test.js` (modified)
- `docs/branch-tracking/REQUIREMENTS.md` (modified)
- `docs/branch-tracking/DESIGN.md` (modified)
- `docs/branch-tracking/IMPLEMENT.md` (modified)
- `docs/branch-tracking/MANUAL_TEST_CHECKLIST.md` (modified)

## Phase 9 — PR #9 Review Fixes: done

Refs: RQ-3, RQ-4, RQ-5, RQ-7, RQ-8, DC-3, DC-4, DC-5, DC-9, M-3, M-7, M-8

- Entry: PR #9 review comment on `75d55e4` reported 3 must-fix hook bugs and 6 should-fix issues.
- [x] Insert managed hook block right after the shebang (or at top for shebang-less Husky v9 hooks) with `</dev/null`, preserving failing `pre-push` exit codes, `pre-push` stdin, and early `exit 0` hooks.
- [x] Refuse existing non-shell hooks (e.g. Python/Node) in `installHooks` preflight with `INVALID_INPUT`.
- [x] Support Husky v9 (`.husky/_` -> `.husky/`) and refuse `core.hooksPath` pointing outside the repository (`INVALID_PATH`).
- [x] Skip merge commits (2+ parents via `git rev-list --parents -n 1 HEAD`) and qualify `branch.<name>.ctxbin-init` with `<key>` so `git branch -m` re-tracks renamed branches.
- [x] Include `<key>` in `branch done` `[auto]` warning, wrap `listBranches` pending flush as best-effort (tolerating read-only tokens), and preserve pending `createdAt` in `setBranch`.
- [x] Add real-git regression tests covering `git push` failure/stdin, Python hook refusal, Husky v9, conflict-resolved merge commit, `git branch -m`, external `core.hooksPath`, read-only flush, and `done` warning key.
- Baseline: `pnpm exec tsc --noEmit` and `pnpm test` pass (123 passed, 0 failed, 2 existing skips).
- Exit: All PR #9 review items resolved and pushed to PR #9.

Files:
- `src/git.ts` (modified)
- `src/hook.ts` (modified)
- `src/branch.ts` (modified)
- `src/index.ts` (modified)
- `tests/branch.test.js` (modified)
- `tests/hook.test.js` (modified)
- `docs/branch-tracking/DESIGN.md` (modified)
- `docs/branch-tracking/IMPLEMENT.md` (modified)

## Phase 10 — Opt-in `--ext branch` Extension Skill Split: done

Refs: RQ-6, RQ-9, DC-8, DC-11, M-5, M-6, M-9

- Entry: User requested separating branch-tracking agent rules out of default `ctxbin agents install` into an explicit opt-in `--ext branch` extension skill for open-source users.
- [x] Remove automatic branch-tracking agent rules from core `skills/ctxbin/SKILL.md` and move them into dedicated optional extension skill `skills/ctxbin-branch/SKILL.md`.
- [x] Update `scripts/copy-skills.js` to bundle both `dist/skills/ctxbin/SKILL.md` and `dist/skills/ctxbin-branch/SKILL.md`.
- [x] Add repeatable `--ext branch|all` support (`BUNDLED_EXTENSIONS`, `resolveBundledExtensions`, `extraSkills`) in `src/agents-install.ts`, `src/cli.ts`, and `src/index.ts`, keeping `.ctxbin-bundled.json` tracking and `sync --prune` coexistence for all bundled skills.
- [x] Reposition `branch` and `hook` into a dedicated `## Optional: Branch tracking` section in `README.md` and sync `REQUIREMENTS.md`, `DESIGN.md` (`DC-11`), and `MANUAL_TEST_CHECKLIST.md`.
- [x] Add end-to-end tests verifying core-only default install, `--ext branch` / `--ext all`, `sync --prune` preservation of both skills, and invalid/foreign `--ext` rejection.
- Baseline: `pnpm exec tsc --noEmit`, `pnpm test` (124 passed, 0 failed), and `npm pack --dry-run` (13 files) pass.
- Exit: Default `ctxbin agents install` and `ctxbin help` remain pure core `ctxbin`, while `--ext branch` cleanly installs the optional `ctxbin-branch` skill.

Files:
- `skills/ctxbin/SKILL.md` (modified)
- `skills/ctxbin-branch/SKILL.md` (added)
- `scripts/copy-skills.js` (modified)
- `src/agents-install.ts` (modified)
- `src/cli.ts` (modified)
- `src/index.ts` (modified)
- `README.md` (modified)
- `tests/agents-install.test.js` (modified)
- `docs/branch-tracking/REQUIREMENTS.md` (modified)
- `docs/branch-tracking/DESIGN.md` (modified)
- `docs/branch-tracking/IMPLEMENT.md` (modified)
- `docs/branch-tracking/MANUAL_TEST_CHECKLIST.md` (modified)

## Phase 11 — Hook-Free Minimal Scope Refactor: done

Refs: RQ-1, RQ-2, RQ-3, RQ-4, RQ-6, RQ-9, RQ-10, DC-1, DC-2, DC-6, DC-7, DC-8, DC-10, DC-11, DC-12, M-1, M-2, M-3, M-4, M-5, M-6, M-9, M-10

- Entry: User decided to drop Git hooks, pending outbox, and untracked local branch scanning in favor of a pure, minimal, skill-driven workflow (`--ext branch`).
- [x] Delete `src/hook.ts` and `tests/hook.test.js`; remove `hook`, `branch flush`, `--no-flush`, `.git/ctxbin-pending/` outbox, and `descSource: "auto"` from `src/branch.ts`, `src/git.ts`, `src/store.ts`, `src/cli.ts`, and `src/index.ts`.
- [x] Keep `HKEYS ctx` best-effort check in `src/store.ts` and `src/branch.ts`, scoped `@scope/pkg/<branch>` parsing, and `--ext branch|all` bundled skill split.
- [x] Update `skills/ctxbin/SKILL.md`, `skills/ctxbin-branch/SKILL.md`, `scripts/copy-skills.js`, `README.md`, `docs/branch-tracking/{REQUIREMENTS,DESIGN,MANUAL_TEST_CHECKLIST}.md` (`DC-12`), and `tests/branch.test.js`.
- Baseline: `pnpm exec tsc --noEmit`, `pnpm test` (112 passed, 0 failed), and `npm pack --dry-run` (13 files) pass.
- Exit: PR #9 delivers a minimal, deterministic, hook-free branch tracking extension and bundled skill installer.

Files:
- `src/hook.ts` (deleted)
- `tests/hook.test.js` (deleted)
- `src/branch.ts` (modified)
- `src/git.ts` (modified)
- `src/store.ts` (modified)
- `src/cli.ts` (modified)
- `src/index.ts` (modified)
- `skills/ctxbin/SKILL.md` (modified)
- `skills/ctxbin-branch/SKILL.md` (modified)
- `scripts/copy-skills.js` (modified)
- `README.md` (modified)
- `tests/branch.test.js` (modified)
- `docs/branch-tracking/REQUIREMENTS.md` (modified)
- `docs/branch-tracking/DESIGN.md` (modified)
- `docs/branch-tracking/IMPLEMENT.md` (modified)
- `docs/branch-tracking/MANUAL_TEST_CHECKLIST.md` (modified)

## Phase 12 — Bilingual Docs Site Pages & Skill Trigger Refinement: done

Refs: RQ-1, RQ-2, RQ-3, RQ-4, RQ-6, RQ-9, DC-8, DC-11, DC-12, M-5, M-6, M-9

- Entry: User refined `ctxbin-branch` trigger rules to per-session first commit without pre-checking via `branch load`, and requested updating the bilingual documentation site (`docs/src/`) alongside `README.md`.
- [x] Refine `skills/ctxbin-branch/SKILL.md` so agents run `ctxbin branch set` once on their first commit on a working branch in the current session (relying on session memory, never calling `branch load` beforehand) and skip subsequent commits in the same session.
- [x] Add bilingual docs site pages `docs/src/pages/AgentsInstall.tsx` (`/commands/agents-install`) and `docs/src/pages/BranchCommands.tsx` (`/commands/branch`) and wire them into `docs/src/components/Layout.tsx` and `docs/src/components/Sidebar.tsx`.
- [x] Update `StorageModel{,_ko}.tsx` (`branch` hash, `HKEYS ctx`, `Store.keys?`, `.ctxbin-bundled.json`), `Home{,_ko}.tsx`, `QuickStart{,_ko}.tsx`, and `AgentAddon{,_ko}.tsx` with `agents install` and optional `branch` links.
- Baseline: `docs` `pnpm exec tsc --noEmit && pnpm build` passes (0 errors), root `pnpm build && pnpm test` passes.
- Exit: README, bundled skills, design docs, and bilingual documentation site are all aligned on the final hook-free `--ext branch` contract.

Files:
- `skills/ctxbin-branch/SKILL.md` (modified)
- `docs/src/pages/AgentsInstall.tsx` (added)
- `docs/src/pages/BranchCommands.tsx` (added)
- `docs/src/components/Layout.tsx` (modified)
- `docs/src/components/Sidebar.tsx` (modified)
- `docs/src/pages/StorageModel.tsx` (modified)
- `docs/src/pages/StorageModel_ko.tsx` (modified)
- `docs/src/pages/Home.tsx` (modified)
- `docs/src/pages/Home_ko.tsx` (modified)
- `docs/src/pages/QuickStart.tsx` (modified)
- `docs/src/pages/QuickStart_ko.tsx` (modified)
- `docs/src/pages/AgentAddon.tsx` (modified)
- `docs/src/pages/AgentAddon_ko.tsx` (modified)
- `docs/branch-tracking/IMPLEMENT.md` (modified)

## Phase 13 — Reliable first-commit trigger: done

Refs: RQ-6, RQ-9, RQ-11, DC-13, M-11, M-12

- Entry: After the `1.7.0` release, agents committed on working branches without running `ctxbin branch set`. The skill was listed, but its description did not say when to use it, and the rule lived only in the unread body.
- [x] Rewrite the `ctxbin-branch` description in `scripts/copy-skills.js` to state the first-commit trigger.
- [x] Add `src/agent-instructions.ts` and wire a marked reminder block into global `agents install --ext branch`, with `--no-instructions` to opt out and printed guidance for `--local` / `--skills-dir`.
- [x] Move `atomicWriteUtf8` to `src/fs-ops.ts` with file-mode preservation.
- [x] Update README, core skill guide, and bilingual docs site pages; correct the `agents install` output sample.
- Baseline: `pnpm exec tsc --noEmit`, `pnpm test`, and the docs type check and build pass.
- Exit: Claude Code, Codex, and Antigravity each register a new working branch once per session without being told to use ctxbin.

Files:
- `src/agent-instructions.ts` (added)
- `src/agents-install.ts` (modified)
- `src/cli.ts` (modified)
- `src/fs-ops.ts` (modified)
- `src/index.ts` (modified)
- `scripts/copy-skills.js` (modified)
- `skills/ctxbin/SKILL.md` (modified)
- `tests/agent-instructions.test.js` (added)
- `README.md` (modified)
- `docs/src/pages/AgentsInstall.tsx` (modified)
- `docs/src/pages/BranchCommands.tsx` (modified)
- `docs/branch-tracking/*.md` (modified)

## Phase 14 — Register on first push under the remote name: done

Refs: RQ-1, RQ-9, RQ-11, RQ-12, DC-14, M-13, M-14

- Entry: Cloud agents may work on a local branch with a meaningless name and push it under another one, so first-commit records could name a branch that does not exist on the remote.
- [x] Change the trigger from first commit to first push in the reminder (`src/agents-install.ts`), the skill description (`scripts/copy-skills.js`), and `skills/ctxbin-branch/SKILL.md`.
- [x] Add `branchKeyFor` in `src/git.ts` and use it for `branch set|done|load|delete`; `inferCtxKey` is unchanged.
- [x] Test renamed pushes with and without `-u`, single-branch clones, sandboxed pushes, pushes from `main`, stacked branches, merged branches, and ambiguous pushes.
- [x] Update README and the docs site pages for branch commands and key inference.
- Baseline: `pnpm exec tsc --noEmit`, `pnpm test`, and the docs type check and build pass.
- Exit: Claude Code, Codex, and Antigravity each save one record under the pushed name, and none for a commit without a push. M-14 (cloud session) needs a published version.

Files:
- `src/git.ts` (modified)
- `src/cli.ts` (modified)
- `src/agents-install.ts` (modified)
- `scripts/copy-skills.js` (modified)
- `skills/ctxbin-branch/SKILL.md` (modified)
- `tests/branch.test.js` (modified)
- `tests/agent-instructions.test.js` (modified)
- `README.md` (modified)
- `docs/src/pages/BranchCommands.tsx` (modified)
- `docs/src/pages/KeyInference.tsx` (modified)
- `docs/src/pages/KeyInference_ko.tsx` (modified)
- `docs/branch-tracking/*.md` (modified)

## Handoff

- Done: Phases 1–12 released as `ctxbin@1.7.0`. Phase 13 (PR #10) released as `ctxbin@1.8.0`. Phase 14 is implemented on `feat/branch-set-on-push` and not released.
- Next: Release Phase 14, then run M-14. Existing `--ext branch` users must rerun `ctxbin agents install --ext branch` after upgrading.
- Blockers: none.
- Base commit: `92321c350e49d683ef0eb04e8cc7c1e54701618f` (`ctxbin@1.6.0`).

## Validation record — 2026-12-22

Environment: Linux (Ubuntu 24.04), Node `v22`, pnpm.

- `pnpm exec tsc --noEmit`: passed (0 errors).
- `pnpm test`: 114 cases, 112 passed, 0 failed, 2 existing environment skips.
  - `tests/branch.test.js`: 5 cases (CRUD, separate `branch` hash, no auto-delete on `done`, project scoping including `@scope/pkg`, `HKEYS ctx` best-effort check, `doneAt` preservation & `--by` sanitization, corrupt JSON skipping, untracked `done` guard, desc length bound, detached HEAD refusal, `--with-ctx` delete, `ctxbin help` check, CLI mock Upstash E2E).
  - `tests/agents-install.test.js`: 5 cases (home auto-detection, `--dry-run`, default core-only install vs `--ext branch` / `--ext all`, upgrade & `--force` ownership transfer from `.ctxbin-sync.json`, `sync --prune` coexistence for both `ctxbin` and `ctxbin-branch`, `--local` deduplication, symlink refusal, offline CLI execution).
- `docs` (`pnpm exec tsc --noEmit && pnpm build`): passed (0 errors, Vite bundle built cleanly).
- `npm pack --dry-run`: passed with 13 expected package files (`ctxbin-1.6.0.tgz`, 144.9 kB).
- No real Upstash data, real user `~/.claude`/`~/.codex`/`~/.gemini` folders, npm release, or `main` branch was modified.

## Validation record — 2026-12-23 (Phase 13)

Environment: macOS, local mock store, headless sessions in disposable repositories. The prompt asked only for an edit and a commit. One run per cell, so this shows the behavior is reachable, not a success rate.

| Setup | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| `1.7.0` install | not triggered | not triggered | not triggered |
| New description only | triggered | not triggered | triggered (1) |
| Description + instruction block | triggered | triggered | triggered |
| Same, two commits in one session | once | once | once |
| Same, started on `main` | (2) | not triggered | not triggered |

1. Headless mode denied the command for lack of a permission rule; the attempt was made. With a session-only allow rule the full setup saved successfully.
2. Claude Code created its own working branch before committing and registered that branch.

- `pnpm test`: 121 cases, 119 passed, 0 failed, 2 existing environment skips.
- Root and `docs` type checks and the docs build passed.

## Validation record — 2026-12-23 (Phase 14)

Environment: macOS, local mock store, headless sessions in disposable repositories with a bare `origin`. The local branch was `work`; push prompts asked for `feat/demo` and did not mention ctxbin.

| Session | Claude Code | Codex | Antigravity |
| --- | --- | --- | --- |
| Commit only | not registered | not registered | not registered |
| Commit and push | `feat/demo` once | `feat/demo` once | `feat/demo` once (3 of 3 runs) (1) |

1. In an earlier run its sandbox let the push through but blocked the tracking ref update, and a later `git fetch` created the ref. ctxbin saved `work` first; the agent noticed the printed key and saved `feat/demo` as well. Step 3 of the name resolution now covers this case, with a regression test. If nothing is fetched after such a push, the local name is still used.

- `pnpm test`: 123 cases, 121 passed, 0 failed, 2 existing environment skips.
- Removing any single guard from the name resolution makes the new tests fail.
- Root and `docs` type checks and the docs build passed.
