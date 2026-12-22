# Branch tracking & global agent install — requirements

Canonical documents live in `docs/branch-tracking/`.
Code scope: `src/branch.ts`, `src/agents-install.ts`, `src/hook.ts`, `src/git.ts`, `src/store.ts`, `src/cli.ts`, `src/index.ts`, `skills/ctxbin/SKILL.md`, `scripts/copy-skills.js`, `README.md`, and tests in `tests/`.
Work branch: `feat/branch-tracking-and-agents-install`, based on `ctxbin@1.6.0` (`92321c350e49d683ef0eb04e8cc7c1e54701618f`).

## Problem Statement

When working frequently with AI coding agents across local and cloud environments (Claude Code, Codex, Antigravity), branches accumulate quickly. Users lose track of:
1. What task each branch was created for.
2. Which branches are still active versus completed and ready for manual deletion.
3. Branches worked on without `ctxbin ctx` (manual commits or sandboxed agent runs).

In addition, installing the bundled `ctxbin` skill (`ctxbin help`) globally for Claude Code, Codex, and Antigravity currently requires uploading it to a remote store or copying it manually.

## Requirements

- **RQ-1 (Separate `branch` namespace)**: Store branch tracking records in a dedicated Redis hash `branch` under key `{project}/{branch}` (using the same git key inference rules as `ctx`), keeping the existing `ctx` hash dedicated to handoff context documents without polluting `ctx load` / `ctx list`.
- **RQ-2 (Branch record schema & provenance)**: Each `branch` record stores versioned JSON containing `status` (`active` | `done`), `desc` (one-line task summary), `descSource` (`auto` | `manual` | `agent`), `createdAt`, `updatedAt`, optional `doneAt`, and optional `by` (actor identifier).
- **RQ-3 (Branch lifecycle commands — no auto-delete)**:
  - `ctxbin branch set [key] --desc <text> [--status active|done] [--by <actor>]` registers or updates a branch entry.
  - `ctxbin branch done [key] [--desc <text>] [--by <actor>]` transitions a branch to `status: "done"` ONLY. It must **never** delete git branches, `branch` records, or `ctx` records automatically.
  - `ctxbin branch load [key] [--json]` inspects one branch record.
  - `ctxbin branch delete [key] [--with-ctx]` deletes a `branch` entry (and optionally its matching `ctx` key) only when explicitly invoked by the user.
- **RQ-4 (At-a-glance branch listing for users and agents)**:
  - `ctxbin branch list [--all] [--project <name>] [--status active|done] [--json] [--no-flush]` fetches branch records in one hash read and displays branches grouped or filtered cleanly with status, description, `[auto]` draft marker, `[ctx]` indicator when a `ctx` handoff exists, relative/ISO timestamp, and actor.
  - Defaults to the current git repository's project prefix when inside git (or all projects when `--all` is passed or outside git).
  - Surfaces a concise nudge when `[auto]` draft descriptions exist so agents recognize and upgrade them.
- **RQ-5 (Draft-description nudge on `done`)**: When `ctxbin branch done` is invoked without `--desc` on a branch whose current `descSource` is `"auto"`, emit an explicit `CTXBIN_WARN` reminding the user/agent to provide a final `--desc` summary.
- **RQ-6 (Global bundled skill installer with optional extensions)**:
  - `ctxbin agents install [--target claude|codex|antigravity|all] [--ext branch|all] [--dry-run] [--force] [--local] [--skills-dir <path>]` installs bundled skills locally without requiring Upstash credentials or network access (matching `docatlas agents install` UX).
  - Default `agents install` installs **only** the core `ctxbin` skill (`dist/skills/ctxbin/SKILL.md`), keeping branch-tracking agent rules completely out of the default install so existing users are unaffected.
  - Passing `--ext branch` (or `--ext all`) additionally installs the optional `ctxbin-branch` extension skill (`dist/skills/ctxbin-branch/SKILL.md`).
  - Auto-detects installed clients in `$HOME` when `--target` is omitted (`~/.claude`, `~/.codex` or `~/.agents`, `~/.gemini/config` / `~/.gemini/antigravity` / `~/.gemini/antigravity-cli`).
  - Protects user-modified or `ctxbin sync`-managed files unless `--force` is passed, and never causes `ctxbin sync --prune` to delete bundled installs.
- **RQ-7 (First-commit Git hook & sandbox-safe pending outbox)**:
  - `ctxbin hook install [--dry-run]` and `ctxbin hook uninstall [--dry-run]` manage clearly delimited managed blocks in repository `post-commit` and `pre-push` hooks without overwriting existing user hooks or breaking Husky/custom `core.hooksPath`. Hooks are strictly opt-in per repository and never installed by `agents install`.
  - On the first commit on a non-protected branch (`main`, `master`, `develop`, detached `HEAD`, merge commits, and in-progress merge/rebase/cherry-pick/revert skipped), `ctxbin hook run post-commit` builds a draft description (`branch.<name>.description` if set, otherwise first commit subject, enriched with changed-file hints when the subject is short/generic such as `wip`, `fix`, `test`).
  - Always writes a local pending record under `<git-common-dir>/ctxbin-pending/` first so commits inside network-restricted sandboxes (e.g., Codex) or offline environments succeed with zero delay or failure, then attempts a fast non-blocking remote flush.
- **RQ-8 (Safe automatic flush without clobbering)**:
  - `ctxbin hook run pre-push`, `ctxbin branch flush`, and remote `ctxbin branch` reads/writes flush `.git/ctxbin-pending/` entries using atomic **create-if-absent** (`HSETNX`) semantics so an older hook draft never overwrites a richer agent/manual branch record.
  - `ctxbin branch list` merges unsynced local pending entries (`[pending]`) so locally committed branches remain visible even before push/sync.
- **RQ-9 (Cross-environment agent support — opt-in extension skill)**:
  - Keep core `skills/ctxbin/SKILL.md` (`ctxbin help` and default `ctxbin agents install`) free of automatic branch-tracking rules.
  - Provide optional bundled `skills/ctxbin-branch/SKILL.md` (installed via `ctxbin agents install --ext branch`) so opted-in Claude Code, Codex, and Antigravity agents consistently use `ctxbin branch set` on branch work, `ctxbin branch done --desc ...` on completion (never auto-deleting branches), and `ctxbin branch list` when asked for branches — working identically in ephemeral cloud VMs and local machines.
- **RQ-10 (Backward compatibility & existing data safety)**:
  - Existing `ctx`, `agent`, `skill`, `sync`, `backup`, `restore`, `init`, and `help` commands retain their exact contracts and error codes (`CTXBIN_ERR`).
  - `backup` / `restore` remain scoped to `skill` and `agent` hashes only.

## Constraints & Assumptions

- Runtime: Node.js >= 18, zero new runtime npm dependencies required.
- No secrets stored in git or pending files; Upstash credentials remain exclusively in environment variables or `~/.ctxbin/config.json`.
- Hook execution must never fail or block `git commit` or `git push` (exit 0 on network/config errors).
- Destructive operations (deleting git branches, deleting `branch` or `ctx` entries, overwriting unmanaged skill files) require explicit user action or `--force`.

## Non-Goals

- Automatic deletion of local or remote git branches.
- Calling an LLM inside git hooks to summarize diffs.
- Overwriting global `git config --global core.hooksPath` (which would break repo-level Husky/lefthook configurations).
- Replicating `ctxloc` full local-first store sync.
