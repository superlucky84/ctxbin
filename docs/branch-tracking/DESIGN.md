# Branch tracking & global agent install — design

## Architecture Overview

This feature adds three cohesive modules that build directly on `ctxbin`'s existing primitives (`Store`, `inferCtxKey`, `SYNC_TARGETS`, `canonicalDirectory`, `sameContents`, `loadBundledSkill`) without altering `ctx` storage semantics:

1. **`src/branch.ts`** — Dedicated Redis hash `branch` (`branch:{project}/{branch}`), JSON record codec/validator, lifecycle operations (`set`, `done`, `load`, `list`, `delete`, `flush`), and local pending outbox storage under `<git-common-dir>/ctxbin-pending/`.
2. **`src/agents-install.ts`** — Local-only installer (`ctxbin agents install`) for the bundled `ctxbin` skill across Claude Code, Codex, and Antigravity (auto-detected home directories, explicit `--target`, or `--local`).
3. **`src/hook.ts`** — Repository git hook manager (`ctxbin hook install|uninstall|run`) for first-commit branch registration (`post-commit`) and pending outbox flush (`pre-push`).

---

## Data Model (`branch` Hash)

Redis hash name: `branch`  
Field key: `{project}/{branch}` (same inference as `ctx`: `package.json` `name` — including scoped `@scope/pkg` names — or git root folder name + `/` + current branch).

Stored value: single-line JSON string:
```json
{
  "version": 1,
  "status": "active",
  "desc": "Fix scroll event listener memory leak",
  "descSource": "agent",
  "createdAt": "2026-12-22T03:00:00.000Z",
  "updatedAt": "2026-12-22T03:10:00.000Z",
  "doneAt": "2026-12-22T03:10:00.000Z",
  "by": "claude"
}
```

Field rules:
- `version`: literal `1`.
- `status`: `"active" | "done"`.
- `desc`: non-empty single-line string (newlines collapsed to spaces, trimmed, max 500 chars; hook auto drafts truncated to 160 chars).
- `descSource`: `"auto" | "manual" | "agent"`.
  - Hook-derived commit subject / file-hint draft (or `--by git-hook`) uses `"auto"`.
  - `git config branch.<name>.description` or user CLI `--desc` without `--by` uses `"manual"`.
  - CLI `--desc` with `--by <actor>` (other than `"git-hook"`) uses `"agent"`.
- `createdAt`, `updatedAt`: ISO-8601 UTC timestamps (`createdAt` preserved on updates).
- `doneAt`: set when transitioning to `"done"`, preserved on subsequent updates while `"done"`, cleared if reopened to `"active"`.
- `by`: optional trimmed single-line actor string (e.g. `claude`, `codex`, `antigravity`, `git-hook`).

---

## Command Contracts

### 1. `ctxbin branch`

```sh
ctxbin branch set [key] --desc "<summary>" [--status active|done] [--by <actor>]
ctxbin branch done [key] [--desc "<summary>"] [--by <actor>]
ctxbin branch load [key] [--json]
ctxbin branch list [--all] [--project <name>] [--status active|done] [--json] [--no-flush]
ctxbin branch delete [key] [--with-ctx]
ctxbin branch flush
```

- **Key inference**: Optional `[key]` for `set`, `done`, `load`, `delete`. When omitted, inferred from git (`NOT_IN_GIT` outside a repo, `INVALID_INPUT` on detached `HEAD` for auto-inferred branch mutations). Explicit keys always use `<project>/<branch>` (including `@scope/pkg/<branch>`).
- **`set`**:
  - Requires non-empty `--desc <text>` (trimmed, newlines normalized).
  - Default `--status` is existing record's status if present, otherwise `"active"`.
  - Preserves `createdAt` from existing remote or local pending record; removes any stale pending outbox file for that key once written remotely.
  - Emits `CTXBIN_OK: branch saved (<key>)` to stderr (unless `CTXBIN_QUIET=1`).
- **`done`**:
  - Never deletes git branches, `branch` keys, or `ctx` keys.
  - If record exists remotely (or in local pending): transitions `status` to `"done"`, sets `doneAt` (preserving existing `doneAt` if already `"done"`), updates `desc`/`descSource` if `--desc` is supplied.
  - If record has `descSource === "auto"` and `--desc` is omitted: still marks `done` (so completion isn't blocked) AND emits `CTXBIN_WARN: branch "<key>" still has an auto-generated draft description; refine it with \`ctxbin branch done <key> --desc "<summary>"\`` to stderr so agents immediately upgrade the exact target key.
  - If record does not exist yet: requires `--desc` to create directly as `"done"`; without `--desc`, fails with `NOT_FOUND` advising `--desc`.
- **`load`**:
  - Fetches remote `branch` record (falls back to local pending entry if present and remote missing).
  - Default output prints readable key/status/desc/source/timestamps; `--json` prints structured JSON.
- **`list`**:
  - Rejects positional `[key]`, empty `--project ""`, and `--all` combined with `--project`.
  - Inside a git repo without `--all` or `--project`, filters to `<current-project>/*`. With `--all` (or outside git when `--project` is omitted), shows all projects.
  - Before reading, attempts best-effort flush of `.git/ctxbin-pending/` unless `--no-flush` is passed (flush errors emit `CTXBIN_WARN` and never block `branch list`, so read-only tokens continue working).
  - Reads `branch` hash once (`HGETALL branch`) and best-effort reads `ctx` field names via `HKEYS ctx` (without downloading `ctx` bodies) to attach `hasCtx: boolean` (`[ctx]` badge).
  - Merges any remaining local pending entries (marked `[pending]`) that do not exist remotely.
  - Default human-readable output groups by status (`[active]`, `[done]`), showing the full `<project>/<branch>` key for unambiguous copy-paste, `[auto]` tag when `descSource === "auto"`, `[pending]` when local-only, `[ctx]` when `ctx` exists, `desc`, date, and `by`.
  - When any listed item has `descSource === "auto"`, appends a concise hint line at the bottom telling users/agents how to refine it with `ctxbin branch set <key> --desc "..."`.
  - `--json` outputs a deterministic JSON array of entries (no extra hint text on stdout) so agents/scripts can parse reliably.
- **`delete`**:
  - Deletes remote `branch` field and removes any matching local pending file.
  - With `--with-ctx`, also deletes the matching field from the `ctx` hash.
  - Emits `CTXBIN_OK: branch deleted (<key>)`.
- **`flush`**:
  - Uploads all `.git/ctxbin-pending/*.json` files in the current git repo using atomic **create-if-absent** (`HSETNX`, falling back to `get` + `set` on stores without `setIfAbsent`), then removes each flushed pending file.
  - Prints tab-separated `created|skipped-existing\t<key>` lines to stdout.

---

### 2. `ctxbin agents install`

```sh
ctxbin agents install [--target claude|codex|antigravity|all] [--ext branch|all] [--dry-run] [--force] [--local] [--skills-dir <path>]
```

- Purely local: reads bundled `dist/skills/ctxbin/SKILL.md` (and selected extension skills such as `dist/skills/ctxbin-branch/SKILL.md`) without calling `loadConfig()` or Redis.
- Extension selection (`--ext`):
  - Default (omitted `--ext`): installs **only** core `ctxbin` (`dist/skills/ctxbin/SKILL.md`), which contains no automatic branch-tracking rules.
  - `--ext branch` (repeatable) or `--ext all`: installs core `ctxbin` plus the optional `ctxbin-branch` extension skill (`dist/skills/ctxbin-branch/SKILL.md`).
  - Unknown `--ext` values fail with `INVALID_INPUT` before writing anything.
  - `agents install` never installs git hooks; `ctxbin hook install` remains a separate per-repository opt-in command.
- Target resolution:
  - Explicit `--target claude|codex|antigravity|all` selects those clients.
  - Omitted `--target`:
    - In global mode (default): auto-detects installed clients in `$HOME`:
      - `claude`: `~/.claude` exists
      - `codex`: `~/.codex` or `~/.agents` exists
      - `antigravity`: `~/.gemini/config`, `~/.gemini/antigravity`, or `~/.gemini/antigravity-cli` exists
      - If none exist, fails with `INVALID_INPUT` suggesting `--target claude|codex|antigravity|all` or `--local`.
    - In `--local` mode: installs into workspace project roots (`.claude/skills` for `claude`, `.agents/skills` shared for `codex`/`antigravity`) — deduplicating identical destination directories so `.agents/skills/<name>` is only written once!
- Destination paths:
  - Global: reuses `SYNC_TARGETS[target].skills` (`~/.claude/skills/<name>/SKILL.md`, `~/.agents/skills/<name>/SKILL.md`, `~/.gemini/config/skills/<name>/SKILL.md`).
  - `--local`: `<cwd>/.claude/skills/<name>/SKILL.md` (`claude`), `<cwd>/.agents/skills/<name>/SKILL.md` (`codex`, `antigravity`).
  - `--skills-dir <path>`: single-target override (same rule as `sync`).
- Ownership & `sync` coexistence:
  - Writes a tiny bundled-install marker file `<skills-root>/.ctxbin-bundled.json` (recording `{ version: 1, items: { <name>: { sha256, installedAt } } }`), separate from `.ctxbin-sync.json`.
  - Why separate? Because `ctxbin sync --prune` only prunes entries listed in `.ctxbin-sync.json`, so `sync --prune` will **never** accidentally delete locally installed bundled skills (`ctxbin` or `ctxbin-branch`)!
  - Collision handling (preflighted across all targets and skills before any write):
    - Destination absent -> `create`
    - Destination identical to bundled `SKILL.md` (and not tracked by `.ctxbin-sync.json`) -> `unchanged`
    - Destination tracked in `.ctxbin-bundled.json` with matching previous hash -> `replace` (clean upgrade when `ctxbin` updates!)
    - Destination exists but is user-modified, untracked, or tracked in `.ctxbin-sync.json` -> `replace-unmanaged` in `--dry-run`, refused with `INVALID_INPUT` unless `--force` is passed!
    - When `--force` replaces a remote-synced entry, cleans that skill directory and removes its name from `.ctxbin-sync.json` so ownership cleanly transfers to `.ctxbin-bundled.json`.
  - Output: tab-separated `[dry-run\t]<action>\t<target>\tskill\t<name>\t<path>` matching `ctxbin sync`.

---

### 3. `ctxbin hook`

```sh
ctxbin hook install [--dry-run]
ctxbin hook uninstall [--dry-run]
ctxbin hook run post-commit
ctxbin hook run pre-push
```

- **Hook path resolution & repository boundary**:
  - Uses `git rev-parse --git-path hooks` (respects worktrees AND custom `core.hooksPath`).
  - Husky v9 compatibility: when `core.hooksPath` resolves to `.husky/_`, writes user hooks in `.husky/` (parent directory) instead of the auto-generated `.husky/_/` shims.
  - Safety guard: refuses (`INVALID_PATH`) when `core.hooksPath` points outside the repository (neither inside repo root nor git dir/common dir), preventing accidental edits to global/shared hooks.
  - Validates that we are inside a git repo (`NOT_IN_GIT` otherwise).
- **Safe chaining, shebang validation & two-phase preflight**:
  - Validates all target hook paths (`post-commit`, `pre-push`) before writing or deleting any file.
  - Refuses (`INVALID_INPUT`) existing non-shell hooks (e.g. `#!/usr/bin/env python3`, `#!/usr/bin/env node`), allowing only POSIX-compatible shell shebangs (`sh`, `bash`, `dash`, `zsh`, `ash`, `ksh`) or shebang-less shell hooks (e.g. Husky v9).
  - Manages a delimited block inserted **immediately after the shebang** (or at the top for shebang-less hooks) with `</dev/null >/dev/null 2>&1 || true`:
    - Preserves the exit code of the user's hook commands (e.g. failing `pre-push` checks still block pushes), runs even if user hooks end with `exit 0`, and never consumes `pre-push` stdin.
    - Checks `[ -x '<nodePath>' ] && [ -f '<cliPath>' ]`, falling back to `node '<cliPath>'` (if Node moved/upgraded) and `command -v ctxbin` (preferring `command -v ctxbin` first for ephemeral `_npx` / `dlx` paths).
  - If the hook file does not exist or is empty: creates `#!/bin/sh\n` + managed block with mode `0o755`.
  - If the managed block already exists: updates it in place (idempotent, using callback replacer so `$` in paths is literal).
  - `hook uninstall` removes only the managed block; deletes the file only if nothing besides the shebang/whitespace remains.
- **`hook run post-commit` logic**:
  1. Never exits non-zero (wraps internal failures silently so commits are never blocked).
  2. Resolves git common dir, project name, and branch name.
  3. Skips if:
     - Detached `HEAD` or empty branch
     - Protected branch (`main`, `master`, `develop` — configurable via `CTXBIN_PROTECTED_BRANCHES` comma-separated override)
     - Merge/rebase/cherry-pick/revert in progress (`MERGE_HEAD`, `rebase-merge`, `rebase-apply`, `CHERRY_PICK_HEAD`, `REVERT_HEAD` exists in git dir)
     - Merge commit (`HEAD` has more than one parent via `git rev-list --parents -n 1 HEAD`, catching conflict-resolved merges after Git removes `MERGE_HEAD`)
     - Local config `branch.<name>.ctxbin-init` already matches `synced:<key>` or `pending:<key>` (key-qualified so `git branch -m` automatically re-tracks renamed branches under their new key)
  4. Computes draft description:
     - If `git config --get branch.<name>.description` is non-empty: first line, `descSource: "manual"`.
     - Otherwise: `git log -1 --pretty=%s`, `descSource: "auto"`.
     - If `descSource === "auto"` and subject is short (`< 10` chars), starts with `wip`, or is a bare generic label (`fix`, `test`, `update`, `temp`, `tmp`, `init`, `chore`, `save`, `draft`, `misc`, `debug`), inspect `git -c core.quotePath=false diff-tree --no-commit-id --name-only -r --root HEAD` and append ` (<firstFile>)` or ` (<firstFile> +N file/files)`.
  5. Writes pending JSON atomically to `<git-common-dir>/ctxbin-pending/<sha256(key).slice(0,16)>.json`.
  6. Marks `git config --local branch.<name>.ctxbin-init pending:<key>`.
  7. Attempts a fast remote flush (2000ms timeout) using atomic **create-if-absent** (`HSETNX`):
     - If config exists and flush succeeds: removes pending file and sets `branch.<name>.ctxbin-init synced:<key>`.
     - If config missing or network blocked (Codex sandbox / offline): leaves pending file intact and exits 0.
- **`hook run pre-push` logic**:
  - Attempts fast remote flush (3000ms timeout) of `<git-common-dir>/ctxbin-pending/*.json` with create-if-absent, updating `branch.<name>.ctxbin-init` to `synced:<key>` for each flushed branch; always exits 0 on network/config errors so pushes are never blocked.

---

## Decision Checklist

- [x] **DC-1 (Separate `branch` hash vs extending `ctx`)**: Use a dedicated Redis hash `branch`. Rationale: keeps `ctx` pure for handoff documents (preserving `NOT_FOUND` semantics), avoids downloading large markdown payloads during branch listing, and cleanly tracks branches that never use `ctx`.
- [x] **DC-2 (No auto-delete on `done`)**: `ctxbin branch done` only updates `status: "done"` and `doneAt`; deleting git branches and `branch`/`ctx` keys is always an explicit separate action. Rationale: user wants to review completed branches one by one before deleting.
- [x] **DC-3 (Draft description provenance & nudges)**: Record `descSource: "auto" | "manual" | "agent"`. Show `[auto]` in `branch list` with a tip line and emit `CTXBIN_WARN` on `branch done` without `--desc` when still `"auto"`. Rationale: agents respond reliably to immediate CLI output cues rather than relying solely on passive skill memory.
- [x] **DC-4 (Sandbox-safe outbox in `<git-common-dir>/ctxbin-pending/`)**: Store pending hook records inside the repository's git dir (not `$HOME`) and flush via `pre-push` and `branch` commands with create-if-absent. Rationale: Codex workspace sandboxes allow writing `.git/` during `git commit` while blocking network and `$HOME` writes; create-if-absent guarantees stale drafts never overwrite newer agent/manual descriptions.
- [x] **DC-5 (Hook chaining over global `core.hooksPath`)**: Install managed blocks in repository hooks (`git rev-parse --git-path hooks`) rather than setting global `core.hooksPath`. Rationale: preserves Husky/lefthook and existing repository hooks while supporting git worktrees.
- [x] **DC-6 (Bundled skill install manifest separation)**: Track `ctxbin agents install` in `.ctxbin-bundled.json` rather than `.ctxbin-sync.json`. Rationale: prevents `ctxbin sync --prune` from deleting the locally installed bundled `ctxbin` skill while still detecting upgrades and unmanaged collisions.
- [x] **DC-7 (Auto-detect clients for `agents install`)**: When `--target` is omitted, detect existing client directories in `$HOME` (`claude`, `codex`, `antigravity`) matching `docatlas agents install`; require explicit `--target` if none exist. Rationale: zero-friction single command (`npx ctxbin agents install`) without creating unwanted directories for unused clients.
- [x] **DC-8 (Cloud + local parity)**: Optional bundled `skills/ctxbin-branch/SKILL.md` (installed via `ctxbin agents install --ext branch`) teaches opted-in agents to call `ctxbin branch set` / `done` / `list` directly (primary mechanism for cloud VMs and local agents), while per-repo git hooks act as an optional local safety net for manual/untracked commits. Rationale: ephemeral cloud VMs do not inherit local `.git/hooks`, so skill-driven execution ensures consistent behavior across Antigravity, Codex, and Claude while keeping default `ctxbin` users unaffected.
- [x] **DC-9 (Short timeout & silent fallback in hooks)**: Hook remote flush uses a 2–3s timeout and never exits non-zero. Rationale: git commits and pushes must never fail or stall due to offline environments or restricted sandboxes.
- [x] **DC-10 (CLI flag isolation)**: Keep flag validation strict per command group (`branch`, `agents`, `hook`, `sync`, `backup`, `restore`, `ctx`/`agent`/`skill`) so foreign flags fail immediately with `CTXBIN_ERR INVALID_INPUT` before touching config or network. Rationale: matches existing `ctxbin` CLI determinism.
- [x] **DC-11 (Opt-in `--ext branch` extension skill split)**: Exclude branch-tracking agent rules from core `skills/ctxbin/SKILL.md` and bundle them as a separate optional extension skill `skills/ctxbin-branch/SKILL.md` installed only when the user passes `--ext branch` (or `--ext all`). Rationale: existing open-source `ctxbin` users running `ctxbin help` or `ctxbin agents install` should never have agents unsolicitedly writing to a `branch` Redis hash; users who want branch tracking explicitly opt in via `--ext branch` (and optionally `ctxbin hook install` per repository).
