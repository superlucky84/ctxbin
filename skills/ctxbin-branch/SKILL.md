# ctxbin Branch Tracking Extension (`ctxbin-branch`)

Optional extension skill for `ctxbin`. Install this skill only when you want AI coding agents to track active and completed working branches in `ctxbin`'s dedicated `branch` namespace.

## Sandbox/Network Policy
All `ctxbin branch` commands (`set`, `done`, `load`, `list`, `delete`, `flush`) require outbound HTTPS to the configured Upstash store (`CTXBIN_STORE_URL` / `CTXBIN_STORE_TOKEN` or `~/.ctxbin/config.json`).
Run them in a network-enabled / `unrestricted` environment. `ctxbin hook install` and `ctxbin hook uninstall` are local-only.

## Purpose
Keep a lightweight, at-a-glance list of working branches (`active` vs `done`) with one-line descriptions in a dedicated Redis hash `branch` (`{project}/{branch}`), separate from `ctx` handoff documents.

## Commands

```bash
# Register or update branch summary (auto-inferred <project>/<branch> in git)
npx ctxbin branch set --desc "Fix scroll event listener memory leak" --by claude

# Mark branch completed (NEVER deletes git branches, branch records, or ctx)
npx ctxbin branch done --desc "Scroll listener cleanup merged and verified" --by claude

# List tracked branches for the current project (or --all / --status done / --json)
npx ctxbin branch list
npx ctxbin branch list --status done
npx ctxbin branch list --all --json

# Inspect one branch record
npx ctxbin branch load

# Explicitly remove a tracked branch record after user review (optional --with-ctx)
npx ctxbin branch delete my-project/feat/scroll
npx ctxbin branch delete my-project/feat/scroll --with-ctx

# Flush local pending hook drafts to Upstash (atomic create-if-absent)
npx ctxbin branch flush
```

## Agent Workflow Rules (Local and Cloud)
1. **When starting work on a feature branch (or after first commit)**: record a concise one-line goal with `ctxbin branch set --desc "<summary>" --by <agent>`.
2. **When the user asks to mark work done**: run `ctxbin branch done --desc "<final summary>" --by <agent>`. **Never** auto-delete the git branch, `branch` entry, or `ctx` entry unless the user explicitly selects which completed branches to delete.
3. **When asked to list branches**: run `ctxbin branch list` (or `--status done` / `--all`).
4. **When `[auto]` appears in `branch list` or `CTXBIN_WARN` appears on `branch done`**: those descriptions came from a git hook draft; inspect the branch changes or context and refine them using the exact key shown (`ctxbin branch set <key> --desc "<summary>"` or `ctxbin branch done <key> --desc "<summary>"`).

## Optional Per-Repo Git Hooks (`ctxbin hook`)
If the user wants automatic first-commit tracking even for manual commits or sandboxed commits (where outbound network is blocked), they can optionally install per-repo hooks:

```bash
npx ctxbin hook install --dry-run
npx ctxbin hook install
npx ctxbin hook uninstall
```

- Hooks are **never** installed by `ctxbin agents install`; only run `ctxbin hook install` when the user asks for it in a specific repository.
- Inserts a managed block right after the shebang (preserving existing hook exit codes, `pre-push` stdin, and Husky v9 `.husky/` hooks; refuses non-shell hooks and external/global `core.hooksPath`).
- Skips protected branches (`main`, `master`, `develop`), detached `HEAD`, merge commits, in-progress rebase/merge/cherry-pick/revert, and already-initialized branches (key-qualified so `git branch -m` re-tracks renamed branches).
- Writes to `<git-common-dir>/ctxbin-pending/` locally first so offline/sandboxed commits succeed immediately and flush automatically on `pre-push` or the next remote `ctxbin branch` command via atomic `HSETNX`.
