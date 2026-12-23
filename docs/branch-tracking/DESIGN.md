# Branch tracking & global agent install — design

## Architecture Overview

This feature adds three cohesive, zero-side-effect modules built directly on `ctxbin`'s existing primitives (`Store`, `inferCtxKey`, `SYNC_TARGETS`, `canonicalDirectory`, `loadBundledSkill`) without altering `ctx` storage semantics or touching any Git hooks:

1. **`src/branch.ts`** — Dedicated Redis hash `branch` (`branch:{project}/{branch}`), minimal JSON record codec/validator, and lifecycle operations (`set`, `done`, `load`, `list`, `delete`).
2. **`src/agents-install.ts`** — Local-only installer (`ctxbin agents install [--ext branch|all]`) for bundled `ctxbin` core and optional extension skills across Claude Code, Codex, and Antigravity (auto-detected home directories, explicit `--target`, or `--local`).
3. **`src/agent-instructions.ts`** — Plans and writes the marked reminder block in each client's global instruction file for `--ext` installs.

---

## Data Model (`branch` Hash)

Redis hash name: `branch`  
Field key: `{project}/{branch}` (`package.json` `name` — including scoped `@scope/pkg` names — or git root folder name + `/` + branch name as resolved under Key inference).

Stored value: single-line JSON string:
```json
{
  "version": 1,
  "status": "active",
  "desc": "Fix scroll event listener memory leak",
  "createdAt": "2026-12-22T03:00:00.000Z",
  "updatedAt": "2026-12-22T03:10:00.000Z",
  "doneAt": "2026-12-22T03:10:00.000Z",
  "by": "claude"
}
```

Field rules:
- `version`: literal `1`.
- `status`: `"active" | "done"`.
- `desc`: non-empty single-line string (newlines/tabs collapsed to single spaces, trimmed, max 500 chars).
- `createdAt`, `updatedAt`: ISO-8601 UTC timestamps (`createdAt` preserved on updates).
- `doneAt`: set when transitioning to `"done"`, preserved on subsequent updates while `"done"`, cleared if reopened to `"active"`.
- `by`: optional trimmed single-line actor string (e.g. `claude`, `codex`, `antigravity`).

---

## Command Contracts

### 1. `ctxbin branch`

```sh
ctxbin branch set [key] --desc "<summary>" [--status active|done] [--by <actor>]
ctxbin branch done [key] [--desc "<summary>"] [--by <actor>]
ctxbin branch load [key] [--json]
ctxbin branch list [--all] [--project <name>] [--status active|done] [--json]
ctxbin branch delete [key] [--with-ctx]
```

- **Key inference**: Optional `[key]` for `set`, `done`, `load`, `delete`. When omitted, inferred from git (`NOT_IN_GIT` outside a repo, `INVALID_INPUT` on detached `HEAD`). Explicit keys always use `<project>/<branch>` (including `@scope/pkg/<branch>`).
- **Branch name resolution** (`branch` only; `ctx` keeps the local name). First match wins:
  1. Local name, if this clone pushed a same-named remote branch or the upstream has the same name.
  2. Upstream name, if this clone pushed it or it has no tracking ref (single-branch clones after `push -u`).
  3. The one remote branch that points at `HEAD` and that this clone pushed, or whose tip was committed on this local branch. Covers pushes without `-u`, and sandboxes that block `git push` from writing the tracking ref until a later fetch creates it. Skipped when a shared branch is also at `HEAD`.
  4. Local name.

  "Pushed" means the tracking ref's reflog contains Git's `update by push`. Steps 2 and 3 ignore `main`, `master`, `develop`, and names that exist as another local branch.
- **`set`**:
  - Requires non-empty `--desc <text>` (trimmed, newlines normalized).
  - Default `--status` is existing record's status if present, otherwise `"active"`.
  - Preserves `createdAt` from existing record.
  - Emits `CTXBIN_OK: branch saved (<key>)` to stderr (unless `CTXBIN_QUIET=1`).
- **`done`**:
  - Never deletes git branches, `branch` keys, or `ctx` keys.
  - If record exists: transitions `status` to `"done"`, sets `doneAt` (preserving existing `doneAt` if already `"done"`), updates `desc` if `--desc` is supplied.
  - If record does not exist yet: requires `--desc` to create directly as `"done"`; without `--desc`, fails with `NOT_FOUND` advising `--desc`.
- **`load`**:
  - Fetches remote `branch` record; fails `NOT_FOUND` if absent.
  - Default output prints readable key/status/desc/timestamps; `--json` prints structured JSON.
- **`list`**:
  - Rejects positional `[key]`, empty `--project ""`, and `--all` combined with `--project`.
  - Inside a git repo without `--all` or `--project`, filters to `<current-project>/*`. With `--all` (or outside git when `--project` is omitted), shows all projects.
  - Reads `branch` hash once (`HGETALL branch`) and best-effort reads `ctx` field names via `HKEYS ctx` (without downloading `ctx` bodies) to attach `hasCtx: boolean` (`[ctx]` badge).
  - Default human-readable output groups by status (`[active]`, `[done]`), showing the full `<project>/<branch>` key for unambiguous copy-paste, `[ctx]` when `ctx` exists, `desc`, date, and `by`.
  - `--json` outputs a deterministic JSON array of entries for reliable script/agent parsing.
- **`delete`**:
  - Deletes remote `branch` field.
  - With `--with-ctx`, also deletes the matching field from the `ctx` hash.
  - Emits `CTXBIN_OK: branch deleted (<key>)`.

---

### 2. `ctxbin agents install`

```sh
ctxbin agents install [--target claude|codex|antigravity|all] [--ext branch|all] [--dry-run] [--force] [--local] [--skills-dir <path>] [--no-instructions]
```

- Purely local: reads bundled `dist/skills/ctxbin/SKILL.md` (and selected extension skills such as `dist/skills/ctxbin-branch/SKILL.md`) without calling `loadConfig()` or Redis.
- Extension selection (`--ext`):
  - Default (omitted `--ext`): installs **only** core `ctxbin` (`dist/skills/ctxbin/SKILL.md`), which contains no automatic branch-tracking rules.
  - `--ext branch` (repeatable) or `--ext all`: installs core `ctxbin` plus the optional `ctxbin-branch` extension skill (`dist/skills/ctxbin-branch/SKILL.md`).
  - Unknown `--ext` values fail with `INVALID_INPUT` before writing anything.
- Target resolution:
  - Explicit `--target claude|codex|antigravity|all` selects those clients.
  - Omitted `--target`:
    - In global mode (default): auto-detects installed clients in `$HOME`:
      - `claude`: `~/.claude` exists
      - `codex`: `~/.codex` or `~/.agents` exists
      - `antigravity`: `~/.gemini/config`, `~/.gemini/antigravity`, or `~/.gemini/antigravity-cli` exists
      - If none exist, fails with `INVALID_INPUT` suggesting `--target claude|codex|antigravity|all` or `--local`.
    - In `--local` mode: installs into workspace project roots (`.claude/skills` for `claude`, `.agents/skills` shared for `codex`/`antigravity`) — deduplicating identical destination directories so `.agents/skills/<name>` is only written once.
- Destination paths:
  - Global: reuses `SYNC_TARGETS[target].skills` (`~/.claude/skills/<name>/SKILL.md`, `~/.agents/skills/<name>/SKILL.md`, `~/.gemini/config/skills/<name>/SKILL.md`).
  - `--local`: `<cwd>/.claude/skills/<name>/SKILL.md` (`claude`), `<cwd>/.agents/skills/<name>/SKILL.md` (`codex`, `antigravity`).
  - `--skills-dir <path>`: single-target override (same rule as `sync`).
- Ownership & `sync` coexistence:
  - Tracks bundled installs in `<skills-root>/.ctxbin-bundled.json` (`{ version: 1, items: { <name>: { sha256, installedAt } } }`), separate from `.ctxbin-sync.json`, so `ctxbin sync --prune` never deletes bundled skills.
  - Preflights all targets and skills before any write:
    - Absent -> `create`
    - Identical (and not tracked by `.ctxbin-sync.json`) -> `unchanged`
    - Tracked in `.ctxbin-bundled.json` with matching previous hash -> `replace`
    - User-modified, untracked, or tracked in `.ctxbin-sync.json` -> `replace-unmanaged` in `--dry-run`, refused with `INVALID_INPUT` unless `--force` is passed.
    - When `--force` replaces a remote-synced entry, cleans that skill directory and removes its name from `.ctxbin-sync.json` so ownership cleanly transfers to `.ctxbin-bundled.json`.
  - Output: tab-separated `[dry-run\t]<action>\t<target>\t<skill|instructions>\t<name>\t<path>`.
- Instruction files (`--ext`, global installs only):
  - Files: `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/config/AGENTS.md`. Antigravity uses the `config` path because `~/.gemini/GEMINI.md` is shared with Gemini CLI.
  - Block: `<!-- ctxbin-branch:start -->` ... `<!-- ctxbin-branch:end -->`. Missing block -> appended; existing block -> replaced in place. Bytes outside the markers, line endings, BOM, and file mode are preserved.
  - Actions: `create` (new file), `update` (block added or changed in an existing file), `unchanged`.
  - All files are read and checked before any skill or instruction write. Malformed/duplicate markers and invalid UTF-8 fail with `INVALID_INPUT`; dangling symlinks and non-files fail with `INVALID_PATH`.
  - Symlinked files are edited at their real path. When clients share one real file, it gets one block whose `--by` lists every sharing client.
  - A non-empty `~/.codex/AGENTS.override.md` emits `CTXBIN_WARN`, because Codex then ignores `AGENTS.md`.
  - `--local` / `--skills-dir`: no edits; the block is printed to stderr as `CTXBIN_NOTE`.

---

## Decision Checklist

- [x] **DC-1 (Separate `branch` hash vs extending `ctx`)**: Use a dedicated Redis hash `branch` and check `ctx` presence via `HKEYS ctx`. Rationale: keeps `ctx` pure for handoff documents (preserving `NOT_FOUND` semantics) and avoids downloading large markdown payloads during branch listing.
- [x] **DC-2 (No auto-delete on `done`)**: `ctxbin branch done` only updates `status: "done"` and `doneAt`; deleting git branches and `branch`/`ctx` keys is always an explicit separate action. Rationale: user wants to review completed branches one by one before deleting.
- [x] **DC-3 *(Superseded by DC-12)***: Hook draft provenance (`descSource: "auto"`) removed together with Git hooks.
- [x] **DC-4 *(Superseded by DC-12)***: Local `.git/ctxbin-pending/` outbox removed together with Git hooks.
- [x] **DC-5 *(Superseded by DC-12)***: Git hook chaining removed in favor of hook-free skill-driven workflow.
- [x] **DC-6 (Bundled skill install manifest separation)**: Track `ctxbin agents install` in `.ctxbin-bundled.json` rather than `.ctxbin-sync.json`. Rationale: prevents `ctxbin sync --prune` from deleting locally installed bundled skills while detecting upgrades and unmanaged collisions.
- [x] **DC-7 (Auto-detect clients for `agents install`)**: When `--target` is omitted, detect existing client directories in `$HOME` (`claude`, `codex`, `antigravity`) matching `docatlas agents install`; require explicit `--target` if none exist. Rationale: zero-friction single command (`npx ctxbin agents install`) without creating unwanted directories for unused clients.
- [x] **DC-8 (Cloud + local parity)**: Optional bundled `skills/ctxbin-branch/SKILL.md` (installed via `ctxbin agents install --ext branch`) teaches opted-in agents to call `ctxbin branch set` (trigger per DC-14) and `done` / `list` directly. Rationale: works identically across local machines and ephemeral cloud VMs without relying on repository hooks.
- [x] **DC-9 *(Superseded by DC-12)***: Hook timeout/fallback policy removed together with Git hooks.
- [x] **DC-10 (CLI flag isolation)**: Keep flag validation strict per command group (`branch`, `agents`, `sync`, `backup`, `restore`, `ctx`/`agent`/`skill`) so foreign flags fail immediately with `CTXBIN_ERR INVALID_INPUT` before touching config or network. Rationale: matches existing `ctxbin` CLI determinism.
- [x] **DC-11 (Opt-in `--ext branch` extension skill split)**: Exclude branch-tracking agent rules from core `skills/ctxbin/SKILL.md` and bundle them as a separate optional extension skill `skills/ctxbin-branch/SKILL.md` installed only when the user passes `--ext branch` (or `--ext all`). Rationale: existing open-source `ctxbin` users running `ctxbin help` or `ctxbin agents install` should never have agents unsolicitedly writing to a `branch` Redis hash.
- [x] **DC-12 (Hook-free, untracked-free minimal scope)**: Remove `ctxbin hook`, `.git/ctxbin-pending/` outbox, `branch flush`, and local untracked branch scanning. Rationale: Git hooks introduce substantial cross-platform/Husky/non-shell maintenance risk and violate `ctxbin`'s minimal CLI philosophy, while untracked local branch dumps add noise; agent commit-driven tracking via `--ext branch` matches the user's real workflow cleanly with zero Git mutation.
- [x] **DC-13 (Managed reminder in global instruction files)**: `--ext branch` edits always-loaded instruction files by default, with `--no-instructions` to opt out. Rationale: after `1.7.0`, a Claude Code session committed on a working branch with the skill listed but never invoked it. The trigger is the agent's own commit rather than a user request, so a description alone is a weak signal. `--ext branch` is already explicit opt-in, and edits stay inside marked blocks. Workspace files are excluded because they are usually committed and apply to the whole team. Client lifecycle hooks were not chosen because Antigravity's `PostToolUse` hook can only replace a tool result, not add a reminder.
- [x] **DC-14 (Register on first push, under the pushed name)**: Replaces the first-commit trigger. Rationale: cloud agents may commit on a local branch with a meaningless name and push it under another one, so a commit-time record can point at a branch that does not exist on the remote. Changing the timing alone is not enough, because the local name stays the same after `git push origin HEAD:<name>`. An upstream is not accepted as proof by itself: `git checkout -b topic origin/parent` sets it to the parent, and `branch set` would overwrite the parent's description. Trade-offs: branches that are never pushed are not registered automatically, including cloud tasks where the platform rather than the agent opens the pull request. `ctx` inference stays on the local name because changing it could hide saved handoffs.
