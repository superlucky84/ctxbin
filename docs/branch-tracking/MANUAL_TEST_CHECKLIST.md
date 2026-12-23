# Branch tracking & global agent install — manual test checklist

Use a dedicated test store and disposable git/home directories before running against real user folders.

- [ ] **M-1 (Branch lifecycle & no auto-delete)**: In a test git repo on branch `feat/demo`, run `ctxbin branch set --desc "Demo feature"` and `ctxbin branch done --desc "Demo feature complete"`.
  Pass: `branch list` shows `<project>/feat/demo` under `[done]`; the local git branch and any `ctx` entry remain untouched.
- [ ] **M-2 (At-a-glance list & project scoping)**: Create branch entries in two different projects (`proj-a/feat/1`, `@acme/app/feat/2`). Run `ctxbin branch list` inside `@acme/app` and `ctxbin branch list --all`.
  Pass: default list shows only `@acme/app` branches with descriptions and status; `--all` shows both projects; `--status done` shows only completed items; `--json` outputs valid JSON array.
- [ ] **M-3 (Untracked branch `done` guard & `[ctx]` badge)**: Save a `ctx` handoff for `proj-a/feat/1`, run `ctxbin branch list`, and run `ctxbin branch done proj-a/feat/new` without `--desc` vs with `--desc`.
  Pass: `branch list` displays `[ctx]` badge for `proj-a/feat/1`; `done` without `--desc` on an untracked branch returns `NOT_FOUND` advising `--desc`, while with `--desc` marks it `done` cleanly.
- [ ] **M-4 (Explicit manual cleanup)**: Run `ctxbin branch delete <project>/feat/demo` and `ctxbin branch delete proj-a/feat/1 --with-ctx`.
  Pass: only the specified `branch` key (and matching `ctx` key when `--with-ctx` is passed) is deleted; unrelated keys remain intact.
- [ ] **M-5 (`ctxbin agents install` core vs `--ext branch` without Upstash config)**: Unset `CTXBIN_STORE_URL`/`CTXBIN_STORE_TOKEN` and point `HOME` to a disposable folder with `.claude` and `.gemini/config`. Run `ctxbin agents install --dry-run`, `ctxbin agents install`, then `ctxbin agents install --ext branch`.
  Pass: default install detects Claude and Antigravity only and installs `ctxbin` without `ctxbin-branch`; adding `--ext branch` leaves `ctxbin` `unchanged` and installs `ctxbin-branch/SKILL.md` into both roots with zero network calls.
- [ ] **M-6 (Coexistence with `ctxbin sync --prune`)**: Install bundled `ctxbin` and `ctxbin-branch` via `ctxbin agents install --ext branch`, then run `ctxbin sync --target claude --prune` against a remote store that does not contain those skills.
  Pass: locally installed `ctxbin` and `ctxbin-branch` skills are preserved and not pruned; modifying either file and re-running `ctxbin agents install --ext branch` refuses overwrite without `--force`.
- [ ] **M-7 *(Superseded by DC-12)***: Hook install/outbox check removed with `ctxbin hook`.
- [ ] **M-8 *(Superseded by DC-12)***: Pending flush check removed with `ctxbin hook`.
- [ ] **M-9 (Core vs extension skill discovery)**: Run `ctxbin help` and inspect both `ctxbin/SKILL.md` and `ctxbin-branch/SKILL.md` after `ctxbin agents install --ext branch`.
  Pass: core `ctxbin/SKILL.md` stays clean of automatic branch-tracking rules; `ctxbin-branch/SKILL.md` documents `branch set|done|load|list|delete` and explicit agent workflow rules (record on first push, `done` without auto-delete).
- [ ] **M-10 (Package smoke test)**: Run `npm pack` and execute `ctxbin --version`, `ctxbin help`, and `ctxbin agents install --ext branch --dry-run` from an isolated installation outside the checkout.
  Pass: all commands work through the npm bin launcher and include both `ctxbin` and `ctxbin-branch` bundled skills.
- [ ] **M-11 (Instruction block install)**: With a disposable `HOME` containing `.claude`, `.codex/AGENTS.md` (existing text), and `.gemini/config`, run `ctxbin agents install --ext branch --dry-run`, then without `--dry-run`, then again.
  Pass: preview writes nothing; the first install adds one block per client and keeps existing text; the second reports `unchanged`. A default install and `--no-instructions` leave instruction files alone.
- [x] **M-12 (Agent actually triggers on first commit) *(Superseded by M-13)***: In new Claude Code, Codex, and Antigravity sessions inside a disposable repository on `feat/demo`, ask for a small change and a commit without mentioning ctxbin, then ask for a second commit in the same session.
  Pass: each client runs `ctxbin branch set` once after the first commit and not after the second; on `main` it does not run.
- [x] **M-13 (Agent triggers on first push)**: In new Claude Code, Codex, and Antigravity sessions inside a disposable clone, on a local branch `work`, first ask only for a change and a commit. In another session ask for a change, a commit, and a push to `origin` as `feat/demo`, without mentioning ctxbin.
  Pass: the commit-only session does not run `ctxbin branch set`; the push session runs it once after the push and saves `<project>/feat/demo`, not `<project>/work`.
- [ ] **M-14 (Cloud session)**: In a cloud environment whose setup script installs the extension, start a new session and ask for a change and a push.
  Pass: `ctxbin branch list` shows the branch name that exists on the remote.
