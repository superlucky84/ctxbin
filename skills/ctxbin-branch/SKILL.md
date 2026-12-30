# ctxbin Branch Tracking Extension (`ctxbin-branch`)

Optional extension skill for `ctxbin`. Install this skill only when you want AI coding agents to track active and completed working branches in `ctxbin`'s dedicated `branch` namespace.

## Sandbox/Network Policy
All `ctxbin branch` commands (`set`, `done`, `load`, `list`, `delete`) and `backup`/`restore` require outbound HTTPS to the configured Upstash store (`CTXBIN_STORE_URL` / `CTXBIN_STORE_TOKEN` or `~/.ctxbin/config.json`).
Run them in a network-enabled / `unrestricted` environment — do not retry in a network-blocked sandbox.

## Purpose
Keep a lightweight, at-a-glance list of working branches (`active` vs `done`) with one-line descriptions in a dedicated Redis hash `branch` (`{project}/{branch}`), separate from `ctx` handoff documents.

## Commands

```bash
# Register or update branch summary (<project>/<branch> inferred in git, using the pushed remote name)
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

# Back up branches + contexts (or entire store with --all) to a local JSON file
npx ctxbin backup --include branch --include ctx --file ./backups/work-state.json
npx ctxbin backup --all --file ./backups/ctxbin-full.json
npx ctxbin restore --file ./backups/work-state.json --dry-run
npx ctxbin restore --file ./backups/ctxbin-full.json --only branch --dry-run
```

## Branch Name Used in the Key
Without an explicit key, `set`, `done`, `load`, and `delete` use the name the branch was pushed as (`git push origin HEAD:feat/scroll` from local `work` gives `<project>/feat/scroll`). They use the local name when nothing was pushed from this clone or the remote name is unclear.
- Check the key printed in `CTXBIN_OK: branch saved (<key>)`. If it is not the name you pushed, pass `<project>/<remote-branch>` explicitly.
- When you are no longer on the branch, for example on `main` after a merge, pass the key explicitly. `ctxbin branch list` shows it.
- `ctx` keys always use the local branch name.

## Agent Workflow Rules (Local and Cloud)
1. **First push of this branch in this session (once)**: When your first `git push` of a working branch in the current session succeeds (remote name other than `main`/`master`/`develop`), and you have not already run `ctxbin branch set` for it in this session, run `ctxbin branch set --desc "<summary>" --by <agent>` **once**. A commit alone does not need it: local names in cloud sandboxes are often placeholders. Do **not** call `ctxbin branch load` beforehand to check; rely only on what you know in the current session.
2. **Do not check or save on every push**: After you have already run `ctxbin branch set` for this branch in the current session, do **not** run `ctxbin branch load` or `ctxbin branch set` again on later commits or pushes. Only update `--desc` if the user explicitly asks.
3. **Final completion (`done`)**: When the user asks to mark work done (or wraps up the branch with a final completion commit), run `ctxbin branch done --desc "<final summary>" --by <agent>`. This works even if the branch was not previously registered. **Never** auto-delete the git branch, `branch` entry, or `ctx` entry unless the user explicitly selects which completed branches to delete.
4. **Listing & manual cleanup**: Run `ctxbin branch list` (or `--status done` / `--all`) when the user asks to review branches. Only delete a `branch` record (and optionally `--with-ctx`) after the user explicitly chooses which completed branches to remove.
