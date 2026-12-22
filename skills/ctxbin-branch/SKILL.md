# ctxbin Branch Tracking Extension (`ctxbin-branch`)

Optional extension skill for `ctxbin`. Install this skill only when you want AI coding agents to track active and completed working branches in `ctxbin`'s dedicated `branch` namespace.

## Sandbox/Network Policy
All `ctxbin branch` commands (`set`, `done`, `load`, `list`, `delete`) require outbound HTTPS to the configured Upstash store (`CTXBIN_STORE_URL` / `CTXBIN_STORE_TOKEN` or `~/.ctxbin/config.json`).
Run them in a network-enabled / `unrestricted` environment — do not retry in a network-blocked sandbox.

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
```

## Agent Workflow Rules (Local and Cloud)
1. **When making the first commit (or starting committed work) on a working branch** (not `main`/`master`/`develop`): record a concise one-line purpose for the branch with `ctxbin branch set --desc "<summary>" --by <agent>`. Update `--desc` if the branch scope changes significantly.
2. **When the user asks to mark work done**: run `ctxbin branch done --desc "<final summary>" --by <agent>`. **Never** auto-delete the git branch, `branch` entry, or `ctx` entry unless the user explicitly selects which completed branches to delete.
3. **When the user asks to list or review branches**: run `ctxbin branch list` (or `--status done` / `--all`).
4. **Manual cleanup only**: delete a `branch` record (and optionally `--with-ctx`) only after the user explicitly picks which completed branches to remove.
