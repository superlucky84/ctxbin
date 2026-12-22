# Branch tracking & global agent install — manual test checklist

Use a dedicated test store and disposable git/home directories before running against real user folders.

- [ ] **M-1 (Branch lifecycle & no auto-delete)**: In a test git repo on branch `feat/demo`, run `ctxbin branch set --desc "Demo feature"` and `ctxbin branch done --desc "Demo feature complete"`.
  Pass: `branch list` shows `feat/demo` under `[done]`; the local git branch and any `ctx` entry remain untouched.
- [ ] **M-2 (At-a-glance list & project scoping)**: Create branch entries in two different projects (`proj-a/feat/1`, `proj-b/feat/2`). Run `ctxbin branch list` inside `proj-a` and `ctxbin branch list --all`.
  Pass: default list shows only `proj-a` branches with descriptions and status; `--all` shows both projects; `--status done` shows only completed items; `--json` outputs valid JSON array.
- [ ] **M-3 (`[auto]` warning on `done` & tip on `list`)**: Save a branch via hook (or `descSource: "auto"`), run `ctxbin branch list`, then run `ctxbin branch done` without `--desc`.
  Pass: `branch list` tags the entry with `[auto]` and prints the refinement tip; `branch done` marks `done` and emits a `CTXBIN_WARN` advising `--desc`.
- [ ] **M-4 (Explicit manual cleanup)**: Run `ctxbin branch delete <project>/feat/demo` and `ctxbin branch delete proj-a/feat/2 --with-ctx`.
  Pass: only the specified `branch` key (and matching `ctx` key when `--with-ctx` is passed) is deleted; unrelated keys remain intact.
- [ ] **M-5 (`ctxbin agents install` core vs `--ext branch` without Upstash config)**: Unset `CTXBIN_STORE_URL`/`CTXBIN_STORE_TOKEN` and point `HOME` to a disposable folder with `.claude` and `.gemini/config`. Run `ctxbin agents install --dry-run`, `ctxbin agents install`, then `ctxbin agents install --ext branch`.
  Pass: default install detects Claude and Antigravity only and installs `ctxbin` without `ctxbin-branch`; adding `--ext branch` leaves `ctxbin` `unchanged` and installs `ctxbin-branch/SKILL.md` into both roots with zero network calls.
- [ ] **M-6 (Coexistence with `ctxbin sync --prune`)**: Install bundled `ctxbin` (and `ctxbin-branch`) via `ctxbin agents install --ext branch`, then run `ctxbin sync --target claude --prune` against a remote store that does not contain those skills.
  Pass: locally installed `ctxbin` and `ctxbin-branch` skills are preserved and not pruned; modifying either file and re-running `ctxbin agents install --ext branch` refuses overwrite without `--force`.
- [ ] **M-7 (First-commit hook & sandbox offline outbox)**: Run `ctxbin hook install` in a test repo with an existing `post-commit` hook. Switch to `feat/test-hook`, disconnect/unset Upstash store, and commit with message `wip`.
  Pass: existing hook still runs, commit succeeds immediately (exit 0), `.git/ctxbin-pending/` holds a record with `[auto]` draft containing `wip` + changed-file hint, and a second commit does not overwrite it.
- [ ] **M-8 (Pending flush & create-if-absent safety)**: Configure test store and run `ctxbin hook run pre-push` (or `ctxbin branch flush` / `ctxbin branch list`). Repeat a case where a richer agent `branch set` was saved before flush.
  Pass: pending record uploads when remote is absent and is removed from `.git/ctxbin-pending/`; existing richer remote entries are never overwritten by stale hook drafts.
- [ ] **M-9 (Core vs extension skill discovery)**: Run `ctxbin help` and inspect both `ctxbin/SKILL.md` and `ctxbin-branch/SKILL.md` after `ctxbin agents install --ext branch`.
  Pass: core `ctxbin/SKILL.md` stays clean of automatic branch-tracking rules; `ctxbin-branch/SKILL.md` documents `branch set|done|list|load|delete|flush`, optional `hook install|uninstall`, and explicit agent workflow rules (no auto-delete, upgrade `[auto]` descriptions).
- [ ] **M-10 (Package smoke test)**: Run `npm pack` and execute `ctxbin --version`, `ctxbin help`, and `ctxbin agents install --dry-run` from an isolated installation outside the checkout.
  Pass: all commands work through the npm bin launcher and include the updated bundled `SKILL.md`.
