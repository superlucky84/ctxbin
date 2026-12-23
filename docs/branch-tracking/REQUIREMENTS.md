# Branch tracking & global agent install — requirements

Canonical documents live in `docs/branch-tracking/`.
Code scope: `src/branch.ts`, `src/agents-install.ts`, `src/git.ts`, `src/store.ts`, `src/cli.ts`, `src/index.ts`, `skills/ctxbin/SKILL.md`, `skills/ctxbin-branch/SKILL.md`, `scripts/copy-skills.js`, `README.md`, and tests in `tests/`.
Work branch: `feat/branch-tracking-and-agents-install`, based on `ctxbin@1.6.0` (`92321c350e49d683ef0eb04e8cc7c1e54701618f`).

## Problem Statement

When working frequently with AI coding agents across local and cloud environments (Claude Code, Codex, Antigravity), branches accumulate quickly. Users lose track of:
1. What task each branch was created for.
2. Which branches are still active versus completed and ready for manual deletion.

In addition, installing the bundled `ctxbin` skill (`ctxbin help`) globally for Claude Code, Codex, and Antigravity currently requires uploading it to a remote store or copying it manually.

## Requirements

- **RQ-1 (Separate `branch` namespace)**: Store branch tracking records in a dedicated Redis hash `branch` under key `{project}/{branch}` (project inferred as for `ctx`, including scoped npm package names `@scope/pkg/<branch>`; branch name per RQ-12), keeping the existing `ctx` hash dedicated to handoff context documents without polluting `ctx load` / `ctx list`.
- **RQ-2 (Branch record schema)**: Each `branch` record stores minimal versioned JSON containing `version` (`1`), `status` (`active` | `done`), `desc` (one-line task summary), `createdAt`, `updatedAt`, optional `doneAt`, and optional `by` (actor identifier).
- **RQ-3 (Branch lifecycle commands — no auto-delete)**:
  - `ctxbin branch set [key] --desc <text> [--status active|done] [--by <actor>]` registers or updates a branch entry.
  - `ctxbin branch done [key] [--desc <text>] [--by <actor>]` transitions a branch to `status: "done"` ONLY. It must **never** delete git branches, `branch` records, or `ctx` records automatically.
  - `ctxbin branch load [key] [--json]` inspects one branch record.
  - `ctxbin branch delete [key] [--with-ctx]` deletes a `branch` entry (and optionally its matching `ctx` key) only when explicitly invoked by the user.
- **RQ-4 (At-a-glance branch listing for users and agents)**:
  - `ctxbin branch list [--all] [--project <name>] [--status active|done] [--json]` fetches branch records in one hash read (`HGETALL branch`) and checks `ctx` existence best-effort via `HKEYS ctx` (without downloading `ctx` bodies), grouping `[active]` and `[done]` items cleanly with description, `[ctx]` indicator, date, and actor.
  - Defaults to the current git repository's project prefix when inside git (or all projects when `--all` is passed or outside git).
- **RQ-5 *(Superseded by DC-12)***: Draft-description `[auto]` hook nudges were removed together with Git hooks to keep `ctxbin` hook-free and minimal.
- **RQ-6 (Global bundled skill installer with optional extensions)**:
  - `ctxbin agents install [--target claude|codex|antigravity|all] [--ext branch|all] [--dry-run] [--force] [--local] [--skills-dir <path>] [--no-instructions]` installs bundled skills locally without requiring Upstash credentials or network access (matching `docatlas agents install` UX).
  - Default `agents install` installs **only** the core `ctxbin` skill (`dist/skills/ctxbin/SKILL.md`), keeping branch-tracking agent rules completely out of the default install so existing users are unaffected.
  - Passing `--ext branch` (or `--ext all`) additionally installs the optional `ctxbin-branch` extension skill (`dist/skills/ctxbin-branch/SKILL.md`).
  - Auto-detects installed clients in `$HOME` when `--target` is omitted (`~/.claude`, `~/.codex` or `~/.agents`, `~/.gemini/config` / `~/.gemini/antigravity` / `~/.gemini/antigravity-cli`).
  - Protects user-modified or `ctxbin sync`-managed files unless `--force` is passed, cleanly transfers ownership from `.ctxbin-sync.json` on `--force`, and never causes `ctxbin sync --prune` to delete bundled installs.
- **RQ-7 *(Superseded by DC-12)***: Repository Git hooks (`ctxbin hook install/uninstall`) were intentionally removed so `ctxbin` never mutates `.git/hooks`, `.husky/`, or global `core.hooksPath`.
- **RQ-8 *(Superseded by DC-12)***: Local `.git/ctxbin-pending/` outbox and `branch flush` were removed together with Git hooks.
- **RQ-9 (Cross-environment agent support — opt-in extension skill)**:
  - Keep core `skills/ctxbin/SKILL.md` (`ctxbin help` and default `ctxbin agents install`) free of automatic branch-tracking rules.
  - Provide optional bundled `skills/ctxbin-branch/SKILL.md` (installed via `ctxbin agents install --ext branch`) so opted-in Claude Code, Codex, and Antigravity agents record branches with `ctxbin branch set` when they first push a working branch, mark completion with `ctxbin branch done --desc ...` (never auto-deleting branches), and list branches with `ctxbin branch list` — working identically in ephemeral cloud VMs and local machines.
- **RQ-10 (Backward compatibility & existing data safety)**:
  - Existing `ctx`, `agent`, `skill`, `sync`, `backup`, `restore`, `init`, and `help` commands retain their exact contracts and error codes (`CTXBIN_ERR`).
  - `backup` / `restore` remain scoped to `skill` and `agent` hashes only.
- **RQ-11 (Reliable first-push trigger)**:
  - Agents register a working branch once per session, right after its first successful push. A commit alone does not register it, because cloud agents often commit on placeholder local branches.
  - The `ctxbin-branch` skill description must state *when* to use the skill, because clients show agents only the name and description until the skill is invoked.
  - A global `agents install --ext branch` adds a one-line reminder to the instruction file each selected client always loads (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/config/AGENTS.md`), inside a marked block that reinstalls refresh without touching other content.
  - `--no-instructions` opts out. Default installs never touch instruction files; `--local` and `--skills-dir` installs print the block instead.
- **RQ-12 (Remote branch name in keys)**:
  - Without an explicit key, `branch set|done|load|delete` use the name the branch was pushed as when it differs from the local name.
  - The local name is kept unless a push from this clone shows one clear remote name, so a branch never takes over the record of its parent or of a finished branch.
  - `ctx` key inference is unchanged.

## Constraints & Assumptions

- Runtime: Node.js >= 18, zero new runtime npm dependencies required.
- No secrets stored in git; Upstash credentials remain exclusively in environment variables or `~/.ctxbin/config.json`.
- Zero mutation of repository `.git/hooks`, `.husky`, or global Git configuration.
- Destructive operations (deleting git branches, deleting `branch` or `ctx` entries, overwriting unmanaged skill files) require explicit user action or `--force`.

## Non-Goals

- Automatic deletion of local or remote git branches.
- Installing or mutating Git hooks (`.git/hooks`, `.husky`, or global `core.hooksPath`).
- Scanning or displaying untracked local git branches in `branch list`.
- Registering branches that are never pushed without the user asking for it.
- Replicating `ctxloc` full local-first store sync.
