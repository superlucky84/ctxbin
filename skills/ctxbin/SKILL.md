# ctxbin Skill

## Sandbox/Network Policy (Important)
All `ctx`, `agent`, and `skill` `save`, `load`, `list`, and `delete` commands require outbound HTTPS to the remote Upstash store.
`branch` (`set`, `done`, `load`, `list`, `delete`), `sync`, `backup`, and `restore` also require remote-store access, including previews.
Sync downloads selected skillrefs from GitHub; backup/restore preserve their stored references.
Do not run those commands first in a restricted sandbox, network-disabled runner, or any environment that is likely to block outbound HTTPS.
`help` and `agents install` are local-only; the remote store is not involved.

> Quick decision:
> - Remote command? Run it first in an `unrestricted` or `network-enabled` environment.
> - Timeout, `fetch failed`, or `CTXBIN_ERR NETWORK` in `restricted`? Do not retry there. Switch immediately.
> - Network unavailable? Save to a local file now and sync later.

Launcher choice:
1. If `ctxbin` is already installed locally, prefer `pnpm exec ctxbin ...`.
2. If it is not installed locally, use `npx ctxbin ...`.
3. If it is installed locally but you want `npx`, use `npx --no-install ctxbin ...`.

Failure triage:
### `npx` package installation failure
This fails before the CLI starts, usually with npm registry DNS/TLS/timeout errors and no `CTXBIN_ERR` prefix.
Immediate action: switch to an `unrestricted` or `network-enabled` environment and rerun. If the package is already present locally, use `pnpm exec ctxbin ...` or `npx --no-install ctxbin ...`.

### `CTXBIN_ERR NETWORK`
This means the CLI started, but the remote store API call failed.
Immediate action: do not retry in the restricted sandbox. Switch immediately to an `unrestricted` or `network-enabled` environment and rerun the same command once.

### Local-file fallback when network is unavailable
Keep the handoff in a local file first, then upload it as soon as network access is available.

```bash
# Save locally while blocked
printf '%s\n' "summary + next steps" > ctx-pending.md

# Upload later from a network-enabled environment
# If installed locally
pnpm exec ctxbin ctx save --file ctx-pending.md

# Otherwise
npx ctxbin ctx save --file ctx-pending.md
```

## Purpose
Help agents preserve and restore branch-scoped project context so the next agent can continue work without re-explanation.
Store reusable skills and agent rules remotely, install them into local Claude Code, Codex, or Antigravity via `sync`,
or install this bundled `ctxbin` skill locally via `agents install`.

## Command overview

| Command | Purpose |
| --- | --- |
| `ctx save/load/list/delete` | Store and retrieve branch context |
| `branch set/done/load/list/delete` | Track working branches (`active`/`done`) in the `branch` hash (on explicit request; automatic tracking requires `--ext branch`) |
| `agent save/load/list/delete` | Manage remote agent Markdown |
| `skill save/load/list/delete` | Manage remote Markdown, directory bundles, and GitHub references |
| `agents install [--ext branch]` | Install bundled `ctxbin` skill locally (add `--ext branch` for optional branch tracking skill) |
| `sync --target claude\|codex\|antigravity\|all` | Install all or explicitly selected remote skills/agents locally |
| `backup --file <path> [--all \| --include <res>]` | Export remote skills/agents (default), all 4 hashes (`--all`), or selected resources (`skill`, `agent`, `branch`, `ctx`) |
| `restore --file <path> [--only <res>]` | Recover backed-up values (all or selected `--only` resources) into the configured remote store |
| `viewer [--port] [--no-open] [--project] [--readonly]` | Launch a local interactive web UI (`127.0.0.1`) for human users to inspect and manage Redis entries |
| `help` | Print this bundled guide without remote access |
| `init` | Configure remote-store credentials interactively |

`sync` uses existing `CTXBIN_STORE_URL` / `CTXBIN_STORE_TOKEN` or
`~/.ctxbin/config.json`, including for `--dry-run`. It does not require a Git
repository or key. Context replication between local and remote stores is provided
by the companion `ctxloc`; `ctxbin sync` installs skills and agents.

## Core Usage (ctx)
`ctx` automatically derives a key from the current Git repo and branch when omitted.
Examples below use `npx` for portability.

```text
key = {project}/{branch}
project = package.json "name" field, or folder name if no package.json
branch  = git rev-parse --abbrev-ref HEAD
```

> If the package name differs from the folder name, a warning is printed.
> Use an explicit key to override inference.

### Save (most common)
```bash
# Auto-key (inferred from git)
npx ctxbin ctx save --value "summary / next steps / notes"

# Explicit key (when folder name differs or outside git)
npx ctxbin ctx save my-project/main --value "summary / next steps / notes"
```
Or via stdin:
```bash
echo "summary" | npx ctxbin ctx save
```

### Load
```bash
npx ctxbin ctx load
```

### Metadata (`--meta`, `--by`)
`ctx save`, `agent save`, and string-based `skill save` automatically add metadata:
- `savedAt`: ISO timestamp
- `by` (optional): agent identifier from `--by`

Default load hides metadata and prints only body text.
Use `--meta` to include metadata in output.
This savedAt/by wrapper is separate from YAML frontmatter: default agent load
preserves the agent's name/description frontmatter. Backup/restore preserve both.

```bash
# Save with actor id
npx ctxbin ctx save --by codex --value "summary / next steps"

# Load with metadata block
npx ctxbin ctx load --meta
```

### Raw passthrough (`--raw`)
Use `--raw` when you need exact stored payload I/O (including metadata wrapper).

```bash
# Save exact payload (no savedAt/by injection or update)
npx ctxbin ctx save my-project/main --raw --value "ctxbin-meta@1
{\"savedAt\":\"2025-01-01T00:00:00.000Z\"}
---
body"

# Load exact payload (no metadata stripping)
npx ctxbin ctx load my-project/main --raw
```

Rules:
- `save --raw` only applies to string input methods (`--value`, `--file`, or stdin)
- `save --raw` cannot be combined with `--append` or `--by`
- `load --raw` cannot be combined with `--meta` or `--dir`
- `--raw` is for sync/migration exact-payload workflows; normal agent work should use default `save`/`load`
- `--raw` prints `CTXBIN_WARN` by default; automation can set `CTXBIN_SUPPRESS_RAW_WARN=1`

### If load returns NOT_FOUND
`CTXBIN_ERR NOT_FOUND: no value for ctx:<project>/<branch>` means nothing has been saved for this branch yet.
Tell the user and suggest:
- `npx ctxbin ctx save --value "<summary + next steps>"`, or
- Provide the current context directly.

### If load returns NOT_IN_GIT
`CTXBIN_ERR NOT_IN_GIT` means the command ran outside a git repository.
Tell the user to run it inside the project repo, or use an explicit key:
```bash
npx ctxbin ctx load <project>/<branch>
```

### If load returns INVALID_INPUT
`CTXBIN_ERR INVALID_INPUT` usually means flags were used incorrectly.
For `ctx load`, do not pass `--value`, `--file`, or other input flags.

### List
```bash
npx ctxbin ctx list
```

### Delete
```bash
# Auto-key
npx ctxbin ctx delete

# Explicit key
npx ctxbin ctx delete my-project/main
```

## agent Save/Load
`agent` requires a key and stores string values only.
For agents intended for sync, author shared Markdown with YAML name/description
as shown under Shared rule format. Describe the role and when an AI should use it.

```bash
npx ctxbin agent save reviewer --value "# Agent role"
npx ctxbin agent load reviewer
npx ctxbin agent list
npx ctxbin agent delete reviewer
```

## Install remote skills and agents locally

Use sync when the user explicitly requests local installation or synchronization.
Select the target explicitly; sync reads only the remote `skill` and `agent` hashes.
Prefer already installed definitions during ordinary work.

```bash
npx ctxbin sync --target all --dry-run
npx ctxbin sync --target all
npx ctxbin sync --target claude
npx ctxbin sync --target codex --prune
npx ctxbin sync --target antigravity
# Existing local layout (single-target override)
npx ctxbin sync --target codex --skills-dir ~/.codex/skills
```

- Claude paths: `~/.claude/skills/<name>/SKILL.md`, `~/.claude/agents/<name>.md`.
- Codex paths: `~/.agents/skills/<name>/SKILL.md`, `~/.codex/agents/<name>.toml`.
- Antigravity paths: `~/.gemini/config/skills/<name>/SKILL.md`, `~/.gemini/config/agents/<name>.md`.
- `--target all` installs into Claude, Codex, and Antigravity. Before 1.6.0 it meant
  Claude and Codex only; choose single targets to keep the old two-client behavior.
- Keys: 1–64 lowercase letters/digits with single `-`/`_` separators; unsafe/reserved names fail.

### Sync options

| Option | Meaning |
| --- | --- |
| `--target claude\|codex\|antigravity\|all` | Required; select one client or all three |
| `--dry-run` | Download, validate, and preview without destination changes |
| `--prune` | Remove tracked installs from this store that are now absent remotely |
| `--force` | Allow whole-item replacement of unmanaged matching local entries |
| `--skill <name>` | Select one exact skill key; repeat for more skills |
| `--agent <name>` | Select one exact agent key; repeat for more agents |
| `--skills-dir <path>` | Override the skills root for a single target |
| `--agents-dir <path>` | Override the agents root for a single target |

Target/selector/path/prune flags apply only to `sync`. Backup/restore define their
own --force/--dry-run behavior below. Directory overrides cannot be used with
`--target all`. Save/load flags such as `--file`, `--dir`, `--raw`, and `--append`
are not accepted by sync. Sync never uploads or accesses `ctx`.
Preview labels unmanaged collisions `replace-unmanaged`; apply requires `--force`
for them. Identical managed entries are `unchanged` without rewrites. Quoted leading
`~` paths expand to the user home.

Without selectors, install all remote skills/agents. Any --skill/--agent enables
selection mode: only named entries are installed, and an omitted resource is excluded.
Names are exact keys, not comma-separated lists or wildcards; duplicates are deduplicated.
Unselected content is not validated or fetched from GitHub, and excluded resource
hashes/installation roots are unused. Selection retains unselected installation tracking.

```bash
# Project-specific installation of two skills and one agent
npx ctxbin sync --target claude --skill workflow --skill reference --agent reviewer \
  --skills-dir .claude/skills --agents-dir .claude/agents --dry-run
# Antigravity workspace folders
npx ctxbin sync --target antigravity --skills-dir .agents/skills --agents-dir .agents/agents
```

Codex and Antigravity both read project skills from `.agents/skills`. A root is tracked
for the target that first synced into it; another target fails there with
`INVALID_INPUT` naming the owner. Skill files are identical for every target, so sync
skills into a shared root once and use the other target only for its agents.

Missing selected names return NOT_FOUND before changes, except with --prune:
an absent name needs this store's installation tracking in a selected target.
Selective prune touches only named items; unknown/already pruned names fail, and
unmanaged/other-store installations remain untouched.

### Shared rule format

Save the following as `reviewer.md`, then use
`npx ctxbin agent save reviewer --file reviewer.md` before syncing:

```markdown
---
name: reviewer
description: Review code changes for correctness and missing tests.
---

Inspect changed code and report actionable findings.
```

The remote source is one shared Markdown document with YAML frontmatter for every client.
Shared agents accept only `name` and `description`; name must match the remote key.
Sync generates Claude/Antigravity Markdown with YAML frontmatter or Codex TOML with name,
description, and developer_instructions (the Markdown body). Upload the shared
Markdown source when editing Codex rules; native Codex TOML is an installation format.
Provider-specific model/tool frontmatter fields cause an error; Antigravity-only agent
settings such as `model` or `tools` keep Antigravity defaults.
Missing remote agent descriptions first preserve valid local native descriptions.
Fallback descriptions are `Agent rules for <name>.` for agents and
`Reusable instructions for <name>.` for skills; supply a description to improve discovery.
Skills support strings, packs, and refs, preserving frontmatter and supporting files.
Bundles need exact root `SKILL.md`; sync never adds the bundled ctxbin fallback to the remote list.
Existing skill frontmatter is not reserialized. A plain single-line description
containing an unquoted colon-space is quoted locally if that repair fixes the YAML;
other malformed documents fail. All item preflight errors are reported together.

Existing `skill load <key> --dir <path>` copies matching files and leaves extra files
alone. Sync replaces complete matching skill directories, so removed remote files
inside those directories also disappear locally; agents are replaced as complete files.
Upload local changes with existing
`skill save --dir` / `agent save --file` commands, using shared Markdown for agents.

### Tracking and recovery

Each destination root keeps `.ctxbin-sync.json` with item ownership and a digest of
the store URL. No URL/token or rule content is stored in this manifest. Without
`--prune`, removed remote entries stay installed and tracked for later pruning.
Prune preserves unmanaged and other-store items. Installing a same-name item from a
different store transfers ownership to that store. Empty stores succeed with no
actions, or prune this store's tracked entries when requested.

All downloads, validation, and replacement preparation precede destructive moves.
Ordinary apply errors restore replaced/deleted items and manifests. Process termination
and power loss are outside that rollback guarantee. An existing `.ctxbin-sync.lock`
returns an `IO` error; inspect it before retrying. If rollback cannot finish, the
error reports retained `.ctxbin-sync-txn-*` backups. Their `journal.json` maps the
destination and backup paths for manual recovery. Root/parent and agent symlinks,
overlapping roots, and malformed manifests are rejected. Skill-entry links are
replaced or pruned as links; their target folders are untouched. Cleanup faults emit
`CTXBIN_WARN`, preserving the original apply result/error. Skillrefs still download
on every run, including preview, to check freshness.

Output fields: action (`create`, `replace`, `replace-unmanaged`, `unchanged`, `delete`), target, resource, name, and
absolute path, separated by tabs. Preview adds a leading `dry-run` field:

```text
dry-run	create	claude	skill	my-skill	/Users/example/.claude/skills/my-skill
dry-run	create	codex	agent	reviewer	/Users/example/.codex/agents/reviewer.toml
dry-run	create	antigravity	agent	reviewer	/Users/example/.gemini/config/agents/reviewer.md
```

Malformed metadata/options return `INVALID_INPUT`; unsafe names/destinations return
`INVALID_PATH`; store/GitHub failures return `NETWORK`. Errors go to stderr and exit 1;
action output appears only after successful validation/apply. Preview has the same
validation and network error behavior.

## Back up and restore remote data (`backup` / `restore`)

Backup is for recovering ctxbin data, separate from installing client definitions.
By default it exports `skill` and `agent` entries (`version: 1`) without touching `branch` or `ctx`.
Pass `--all` for a full-store snapshot (`skill`, `agent`, `branch`, `ctx`; `version: 2`) or repeatable `--include <resource>` (`skill`, `agent`, `branch`, `ctx`) for a selected subset. Credentials are never written to backup files.

```bash
# Default: skills and agents only (v1 format)
npx ctxbin backup --file ./backups/ctxbin.json

# Full store snapshot: skill, agent, branch, and ctx (v2 format)
npx ctxbin backup --all --file ./backups/ctxbin-full.json

# Working state only: branch and ctx (v2 format)
npx ctxbin backup --include branch --include ctx --file ./backups/work-state.json

# Preview recovery into the currently configured store (works for both v1 and v2)
npx ctxbin restore --file ./backups/ctxbin-full.json --dry-run
npx ctxbin restore --file ./backups/ctxbin-full.json

# Restore only selected resources from a backup (e.g. avoid overwriting newer ctx/branch)
npx ctxbin restore --file ./backups/ctxbin-full.json --only skill --only agent --dry-run
npx ctxbin restore --file ./backups/ctxbin-full.json --only branch --only ctx
```

Agent guidance for backup/restore:
- If the user asks to back up "everything", "all data", or mentions branches/contexts, use `npx ctxbin backup --all --file <path>` (or `--include branch --include ctx` if they want only working state).
- If the user asks to back up skills/agents (or does not specify branches/contexts), default `npx ctxbin backup --file <path>` keeps static assets separate from ephemeral work state.
- Always preview with `restore --dry-run` first, and prefer `--only <resource>` when restoring into an active store so stale `branch`/`ctx` snapshots do not accidentally overwrite newer work.

- Backup accepts `--file`, optional `--force`, and either `--all` or repeatable `--include <skill|agent|branch|ctx>` (cannot combine `--all` and `--include`). Existing files require `--force` to replace;
  new files have private permissions and are published only after complete capture.
  Force cannot replace a valid other-store backup or empty/omit a previously populated
  resource; choose a new filename. Unsupported hard links report an error; explicit
  force uses staged rename after checking the destination.
- The JSON file includes format/version (`1` for default `skill`+`agent`, `2` for `--all`/`--include`), creation time, a source URL digest, raw
  resource entries, and a checksum. Values retain original metadata/frontmatter and branch JSON.
  Skillpacks include stored bundles/assets; skillrefs include pointers only, without
  downloading GitHub files. Native installation name/format checks do not apply.
  A leading UTF-8 BOM is accepted; new entry ordering is independent of locale.
- Restore accepts `--file`, `--dry-run`, `--force`, and repeatable `--only <skill|agent|branch|ctx>`. Schema/checksum and `--only` validation precede
  remote access (requesting a resource absent from the file fails with `INVALID_INPUT`). It creates missing names, skips identical values, and preserves
  remote names outside the backup. Different existing values require `--force`; preview
  reports replacements without writing. Backup source identity does not restrict recovery
  into a different configured store. Restore never injects fresh savedAt/by metadata.
- Restore rechecks changed keys and attempts rollback on ordinary apply failures.
  Incomplete rollback is reported explicitly; the backup remains available for retry.
  The original error code is retained. Rollback stops after its first NETWORK failure
  and reports all unresolved keys, avoiding a separate timeout for each remaining key.
  Process interruption, network outage, and concurrent writes are not transaction-atomic.
  Avoid editing the store during capture/recovery; cross-hash reads are not one snapshot.
- These commands use no target, sync selectors, prune, or native installation directories.
  Default v1 backup output is `backup\t<path>\t<skill-count>\t<agent-count>`; v2 output is `backup\t<path>\t<resource>=<count>...`; restore output is
  `create|replace|unchanged\t<resource>\t<name>`, tab-separated, with JSON-quoted paths/names.
  Preview prefixes restore actions with `dry-run`. Errors use existing `CTXBIN_ERR` codes.

Use a new filename for each retained backup. If you intentionally replace a backup
file or conflicting remote values, repeat the relevant command with --force.

## skill Save/Load
`skill` requires a key.

```bash
npx ctxbin skill save my-skill --value "# Skill markdown"
npx ctxbin skill load my-skill
npx ctxbin skill list
npx ctxbin skill delete my-skill
```

## Input Options (`--file`, `--value`, `--dir`, `--url`)
Use exactly one input method.

- `--value`: store a literal string

- `--file`: store file contents
  ```bash
  npx ctxbin ctx save --file context.md
  npx ctxbin skill save my-skill --file SKILL.md
  ```

- `--dir`: store a directory as a skillpack (skill-only)
  ```bash
  npx ctxbin skill save my-skill --dir ./skills/my-skill
  npx ctxbin skill load my-skill --dir ./tmp/my-skill
  ```

- `--url` (+ `--path`, optional `--ref`): GitHub directory reference (skill-only)
  ```bash
  # Pin to a specific commit
  npx ctxbin skill save my-skill \
    --url https://github.com/OWNER/REPO \
    --ref <40-hex-commit-sha> \
    --path skills/my-skill

  # Track default branch (omit --ref)
  npx ctxbin skill save my-skill \
    --url https://github.com/OWNER/REPO \
    --path skills/my-skill
  ```

## `--append` Examples
`--append` works with string inputs only.

```bash
npx ctxbin ctx save --append --value "more notes"
npx ctxbin agent save reviewer --append --value "extra role details"
npx ctxbin skill save my-skill --append --value "extra string"
```

## What agents must include in ctx
Use this format so the next agent can continue immediately:

```markdown
# summary
Brief description of what was done and current state.

# decisions
Key decisions made and why (alternatives considered, trade-offs).

# open
Unresolved issues, open questions, or blocked items.

# next
What to do next, in priority order.

# risks
Potential problems, warnings, or things to watch out for.
```

**Guidelines:**
- Omit sections that don't apply (e.g., no `# risks` if none)
- Keep each section concise but informative
- `# decisions` is most valuable for handoffs; capture the why

## Branch Tracking Reference (`branch`)
`ctxbin branch` tracks working branch status (`active` / `done`) and one-line summaries in a dedicated Upstash Redis hash `branch` (`{project}/{branch}`), separate from `ctx` handoffs.

```bash
# Register or update branch summary (key inferred from pushed remote branch or passed explicitly)
npx ctxbin branch set --desc "Fix scroll event listener memory leak" --by claude
npx ctxbin branch set my-project/feat/scroll --desc "Fix scroll listener leak" --by antigravity

# Mark branch completed (never deletes git branches, branch records, or ctx)
npx ctxbin branch done --desc "Scroll listener cleanup merged and verified" --by claude

# Inspect or list tracked branches
npx ctxbin branch load
npx ctxbin branch list
npx ctxbin branch list --status done
npx ctxbin branch list --all --json

# Explicitly delete a tracked branch record after user review (optional --with-ctx)
npx ctxbin branch delete my-project/feat/scroll
npx ctxbin branch delete my-project/feat/scroll --with-ctx
```

- Without the optional `ctxbin-branch` extension (`agents install --ext branch`), run `branch` commands only when the user explicitly requests them — do not auto-run `branch set` on `git push` or auto-delete git branches/`ctx`.
- For automatic first-push registration and workflow rules, install the `ctxbin-branch` extension via `npx ctxbin agents install --ext branch`.

## Install bundled ctxbin skill locally (`agents install`)
Install this bundled `ctxbin` skill directly into Claude Code, Codex, or Antigravity without Upstash credentials or network access:

```bash
npx ctxbin agents install --dry-run
npx ctxbin agents install
npx ctxbin agents install --target all
npx ctxbin agents install --local
# Optional: also install the branch-tracking extension skill (`ctxbin-branch`)
npx ctxbin agents install --ext branch
# Extension skill only, without editing global instruction files
npx ctxbin agents install --ext branch --no-instructions
```

- Default `agents install` installs only the core `ctxbin` skill (context handoff, skills/agents, sync, backup/restore).
- Pass `--ext branch` (or `--ext all`) to also install the optional `ctxbin-branch` extension skill for tracking active/completed branches (`ctxbin branch`).
- A global `--ext` install also maintains a marked reminder block in `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, and `~/.gemini/config/AGENTS.md` for the selected clients. Text outside the markers is preserved. `--no-instructions` skips it; `--local` and `--skills-dir` print the block instead.
- When `--target` is omitted, `agents install` auto-detects installed clients in `$HOME` (`~/.claude`, `~/.codex` or `~/.agents`, `~/.gemini/config` / `~/.gemini/antigravity` / `~/.gemini/antigravity-cli`).
- Bundled installs are tracked in `.ctxbin-bundled.json` (separate from `.ctxbin-sync.json`), so `ctxbin sync --prune` never deletes them.

## Local Web Viewer (`viewer`)
`npx ctxbin viewer [--port <port>] [--no-open] [--project <name>] [--readonly]` launches a local HTTP dashboard on `127.0.0.1` for human users to browse and manage `branch` and `ctx` entries and inspect `skill` and `agent` entries.
It is an interactive long-running server; agents should not run `viewer` during non-interactive automation unless explicitly asked by the user.

## Storage Model (ctx)
Context is stored in Upstash Redis hash `ctx` under field `{project}/{branch}`.

## Do Not
- Do not store secrets.
- Do not overwrite useful context with trivial messages.
