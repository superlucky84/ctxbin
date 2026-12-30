# <img src="https://superlucky84.github.io/ctxbin/ctxbin.png" alt="ctxbin" width="24" height="24" style="vertical-align: -4px; margin-right: 8px;" /> ctxbin

Minimal, deterministic CLI to save and load **context**, **agents**, and **skills** in Upstash Redis hashes,
and install remote skills and agents into local **Claude Code**, **Codex**, and **Antigravity**.
It is designed for fast handoff between AI agents working on the same repo/branch,
with branch-based [context keys inferred](https://superlucky84.github.io/ctxbin/#/guide/key-inference) inside git repositories.

Docs: https://superlucky84.github.io/ctxbin/

> Companion: for local-first `ctx` workflows with explicit sync, see [ctxloc](https://github.com/superlucky84/ctxloc).

> **Core idea:** ctxbin exists to make AI-agent handoffs reliable and repeatable.

> ⚠️ **Prerequisite:** ctxbin requires [Upstash Redis](https://upstash.com/) for storage.
> Create a free database, then run `npx ctxbin init` to configure.

## Agent workflow (core)
This is the most important usage. Let agents consistently save and load branch context.

### Option 1: Zero-setup (simplest)
Just ask your AI agent directly:
```
"Run `npx ctxbin help`, read the output, then save the current context."
```
The agent will self-discover the usage guide and follow it.

### Option 2: Add-on file
For consistent behavior across sessions, copy the add-on into your agent instruction file:

- Add: [agent add-on guide](https://superlucky84.github.io/ctxbin/#/guide/agent-addon) → copy the block into your project's agent instruction file
  (e.g. `AGENT.md`, `CLAUDE.md`, or any equivalent).
- Then you can simply ask:
  - "Use npx ctxbin to save the current context."
  - "Use npx ctxbin to load the current context."

The add-on tells agents how to format context (summary, next steps, decisions) and how to use
`npx ctxbin ctx save/load` correctly.

You can also ask agents to save/load skills with simple commands like `--url` or `--dir`. See [Quick Start](https://superlucky84.github.io/ctxbin/#/guide/quick-start) for examples.
To install all remote skills and agents into local Claude Code/Codex/Antigravity, preview with
`npx ctxbin sync --target all --dry-run`, then run `npx ctxbin sync --target all`.
See the [sync command guide](https://superlucky84.github.io/ctxbin/#/commands/sync)
([한국어](https://superlucky84.github.io/ctxbin/#/ko/commands/sync)).

## Features
- Branch-scoped `ctx` keys (auto-inferred from git repo + branch)
- `agent` and `skill` storage for reusable prompts and workflows
- `skillpack`: tar.gz + Base64 directory bundles (deterministic)
- `skillref`: GitHub directory reference (default branch or pinned commit)
- `list` command with type mapping (`--value`, `--dir`, `--url`)
- Global bundled `ctxbin` skill installer (`agents install`) for Claude Code, Codex, and Antigravity (no remote store required)
- Remote-to-local skill/agent installation for Claude Code, Codex, and Antigravity (`sync`)
- Select individual remote skills/agents with repeatable `--skill` / `--agent` flags
- Original-value local JSON backup and remote recovery (`backup` / `restore`: skills/agents by default, `--all` for full store, `--include` / `--only` per resource)
- Optional branch tracking extension (`agents install --ext branch` and `branch set/done/load/list/delete`)
- Local web viewer (`viewer`) to browse and manage `branch`, `ctx`, `skill`, and `agent` entries from `127.0.0.1`

## Companion Project: ctxloc
- `ctxbin` is the remote-storage-oriented CLI.
- [`ctxloc`](https://github.com/superlucky84/ctxloc) is a local-first companion focused on `ctx` + explicit sync.
- Context replication lives in `ctxloc` (`ctxloc sync`). `ctxbin sync` installs
  remote skills and agents into Claude Code/Codex/Antigravity and does not access `ctx`.

## Install
Recommended (no install):
```bash
npx ctxbin --version
```

Or add it to your toolchain:
```bash
pnpm add -g ctxbin
```

## Upstash requirement
ctxbin stores data in **Upstash Redis**. You need an Upstash database and its REST URL/token.

- Create a database at: https://upstash.com/
- Use the REST URL and token as `CTXBIN_STORE_URL` / `CTXBIN_STORE_TOKEN`

## Configure storage
Use environment variables (recommended):
```bash
export CTXBIN_STORE_URL="https://..."
export CTXBIN_STORE_TOKEN="..."
```

Or create `~/.ctxbin/config.json` via interactive init:
```bash
npx ctxbin init
```

## Quick usage
### ctx (branch-scoped, key optional in git repos)
```bash
npx ctxbin ctx save --value "summary / next steps"
npx ctxbin ctx load
npx ctxbin ctx list
npx ctxbin ctx delete
```

When the key is omitted, ctxbin infers it **only inside a git repository**.
See [Key Inference](https://superlucky84.github.io/ctxbin/#/guide/key-inference) for details.

Explicit key example (useful outside git repos; not recommended for normal use):
```bash
npx ctxbin ctx save my-project/main --value "summary / next steps"
npx ctxbin ctx load my-project/main
npx ctxbin ctx delete my-project/main
```

Raw passthrough (exact payload I/O for string values):
```bash
# Save exactly as provided (no metadata injection/update)
npx ctxbin ctx save my-project/main --raw --file context.raw

# Load exactly as stored (no metadata stripping)
npx ctxbin ctx load my-project/main --raw
```

`--raw` is intended for sync/migration tooling. It prints a warning by default.
For automation, suppress this warning with `CTXBIN_SUPPRESS_RAW_WARN=1`.

### Local web viewer (`viewer`)
Launch a lightweight local web dashboard to browse and manage stored `branch` and `ctx` entries, and inspect `skill` (`markdown`, `skillref`, `skillpack`) and `agent` entries:

```bash
npx ctxbin viewer
npx ctxbin viewer --port 4317 --no-open
npx ctxbin viewer --project my-project
npx ctxbin viewer --readonly
```

| Option | Purpose |
| --- | --- |
| `--port <port>` | Bind to a specific local port (`0..65535`). Defaults to `4317` with automatic fallback to a free port when omitted |
| `--no-open` | Print the URL without launching the system browser |
| `--project <name>` | Initial project filter for `Branches` and `Contexts` (defaults to current git project when inside git) |
| `--readonly` | Disable all write endpoints (`403`) and hide edit/delete controls in the UI |

Security notes:
- Binds strictly to `127.0.0.1` and keeps Upstash credentials server-side (never exposed to the browser).
- Validates `Host`, `Origin`, and a per-session `X-Ctxbin-Token` header on all `/api/*` requests.
- `Branches` (`active`/`done`, edit, delete with opt-in `withCtx`, opt-in `Check git` against current repo `origin`, `Copy resume`) and `Contexts` (bidirectional `branch` status badges/filters, `Open branch →`, `+ Track branch`, `Copy resume`, create/edit/delete) support management actions; `Skills` and `Agents` are read-only.

### Install bundled ctxbin skill globally (`agents install`)
Install the bundled core `ctxbin` skill (`ctxbin help`) into Claude Code, Codex, and Antigravity without Upstash credentials:
```bash
npx ctxbin agents install --dry-run
npx ctxbin agents install
npx ctxbin agents install --target all
npx ctxbin agents install --local
```

### agent (string-only)
```bash
npx ctxbin agent save reviewer --value "# Agent role"
npx ctxbin agent load reviewer
npx ctxbin agent list
npx ctxbin agent delete reviewer
```

### skill (string, skillpack, or skillref)
```bash
npx ctxbin skill save my-skill --value "# Skill markdown"
npx ctxbin skill load my-skill
npx ctxbin skill list
npx ctxbin skill delete my-skill
```

Skillpack (directory bundle):
```bash
npx ctxbin skill save fp-pack --dir ./skills/fp-pack
npx ctxbin skill load fp-pack --dir ./tmp/fp-pack
```

Skillref (GitHub directory reference):
```bash
# Track default branch
npx ctxbin skill save fp-pack \
  --url https://github.com/OWNER/REPO \
  --path skills/fp-pack

# Pin to a commit
npx ctxbin skill save fp-pack \
  --url https://github.com/OWNER/REPO \
  --ref <40-hex-commit-sha> \
  --path skills/fp-pack
```

> `skill load` for skillpack/skillref requires `--dir`.

### Install remote skills and agents locally

`sync` installs all stored skills and agents by default. Use repeatable selectors
for individual entries. Choose a target explicitly:
It uses the existing store credentials, including for preview; no Git repository
or key argument is required.

```bash
npx ctxbin sync --target all --dry-run
npx ctxbin sync --target all
npx ctxbin sync --target claude
npx ctxbin sync --target codex --prune
npx ctxbin sync --target antigravity
```

> **1.6.0 change:** `--target all` now installs into Claude Code, Codex, **and Antigravity**.
> It previously meant Claude Code and Codex only; use single targets to keep that behavior.

| Option | Purpose |
| --- | --- |
| `--target claude\|codex\|antigravity\|all` | Required installation target |
| `--dry-run` | Download, validate, and preview without destination changes |
| `--prune` | Delete this store's tracked installs that are now absent remotely |
| `--force` | Allow replacement of matching local items not tracked by ctxbin |
| `--skill <name>` | Select one exact skill key; repeat for more |
| `--agent <name>` | Select one exact agent key; repeat for more |
| `--skills-dir <path>` | Override skill root for one target |
| `--agents-dir <path>` | Override agent root for one target |

Target/selector/path/prune flags belong to sync only; save/load input flags are rejected. Path overrides
require a single target. `--raw` is not needed for installation.

Any selector enables selection mode: omitted resources are excluded, duplicate
names are deduplicated, and unselected content is not validated/downloaded from
GitHub. Excluded resource hashes and installation roots are unused. Combine
selection with project paths, for example:

```bash
npx ctxbin sync --target claude --skill workflow --skill reference --agent reviewer \
  --skills-dir .claude/skills --agents-dir .claude/agents --dry-run
```

Missing selected names return `NOT_FOUND` before changes. With `--prune`, an absent
name needs same-source installation tracking in at least one selected target.
Unknown/already pruned names fail; unmanaged/other-store installations remain untouched. Unselected tracking
survives for future full-store pruning.

Matching skill directories are replaced completely, including removal of stale
files inside them. Identical managed items are reported `unchanged` without rewriting.
Unmanaged collisions appear as `replace-unmanaged` in preview and require `--force`
to apply; inspect that preview before authorizing whole-item replacement. Local-only
skills/agents remain. `--prune` deletes only items
previously installed by ctxbin from the same remote store and now absent remotely.
Without `--prune`, removed remote items remain installed and tracked for later pruning.
`--dry-run` downloads and validates content and prints actions without changing
installation directories or tracking state. Sync only reads the remote store.

| Target | Skills | Agents |
| --- | --- | --- |
| Claude Code | `~/.claude/skills/<name>/SKILL.md` | `~/.claude/agents/<name>.md` |
| Codex | `~/.agents/skills/<name>/SKILL.md` | `~/.codex/agents/<name>.toml` |
| Antigravity | `~/.gemini/config/skills/<name>/SKILL.md` | `~/.gemini/config/agents/<name>.md` |

Override destinations for a single target, for example an existing Codex layout:

```bash
npx ctxbin sync --target codex --skills-dir "~/.codex/skills"
npx ctxbin sync --target claude --skills-dir ./local-skills --agents-dir ./local-agents
# Antigravity workspace folders
npx ctxbin sync --target antigravity --skills-dir .agents/skills --agents-dir .agents/agents
```

Codex and Antigravity both read project skills from `.agents/skills`. Each root is
tracked for the target that first synced into it, and another target fails there
with `INVALID_INPUT` naming the owner. Skill files are identical for every target,
so sync skills into a shared root once.

Skills may be Markdown strings, skillpacks, or skillrefs. Bundles must include a
root `SKILL.md`; supporting files and normalized executable permissions are kept.
Portable remote keys use 1–64 lowercase letters/digits with single `-` or `_`
separators. Unsafe/reserved names fail. A supplied frontmatter `name` must match the key.

Author one shared agent Markdown source with YAML `name` and `description`
frontmatter, followed by the rules. Describe the role and when an AI should use it.
Sync generates Claude/Antigravity Markdown with YAML frontmatter, or Codex TOML whose
`developer_instructions` contains the Markdown body. Save the shared Markdown
source when updating Codex rules; TOML is the generated installation format.
Antigravity-only agent settings (`model`, `tools`, ...) are not mapped and keep
Antigravity defaults:

```markdown
---
name: reviewer
description: Review code changes for correctness and missing tests.
---

Inspect changed code and report actionable findings.
```

Save with `ctxbin agent save reviewer --file reviewer.md`. Legacy Markdown without
frontmatter works too: sync fills the name from the key, preserves a valid existing
local agent description when the remote description is missing, then falls back to
`Agent rules for <name>.` (agent) or `Reusable instructions for <name>.` (skill)
as the default description. Other skill frontmatter fields are preserved.
Existing skill frontmatter is kept without reserialization; a plain single-line
description containing unquoted colon-space is quoted locally when that alone fixes
the YAML. Other malformed documents fail. All item preflight errors are collected.
Provider-specific agent model/tool settings are not translated; unsupported
shared agent frontmatter fails with an error.
Default `agent load` removes only ctxbin's savedAt/by wrapper; the authored YAML
frontmatter remains. That wrapper and the agent's name/description are separate.

Sync stages and validates every item before replacement, locks each destination,
and rolls back entries/manifests on ordinary apply failures. Tracking is stored in
`.ctxbin-sync.json` within each destination; it contains source URL digests, never
credentials. Whole-command crash atomicity is not guaranteed: after an interrupted
run, inspect leftover `.ctxbin-sync.lock` and `.ctxbin-sync-txn-*` backups before retrying.
Root/agent symlinks and overlapping overrides are refused. Skill-entry symlinks are
replaced or pruned as links, leaving their target directories untouched. Quoted
leading tilde paths expand to the user home. Bundles require exact `SKILL.md` casing.
Cleanup faults emit `CTXBIN_WARN` without masking an apply error or changing a
successful apply into a failure. Skillrefs still download on every run to check freshness.
Recovery transaction directories contain `journal.json` mapping backups to their
destinations. Installing a same-name item from another store transfers tracking
ownership to that store. Empty stores succeed and can prune this store's tracked
entries when `--prune` is supplied.
Output is tab-separated action, target, resource, name, and absolute path;
preview adds a leading `dry-run` field.
Existing `skill load --dir` keeps extra destination files; sync replaces matching
skill directories completely. The bundled fallback skill is not automatically added
to the remote sync list.

See [feature design](docs/local-sync/DESIGN.md) and
[release checks](docs/local-sync/MANUAL_TEST_CHECKLIST.md).

## Remote data backup and recovery (`backup` / `restore`)

Backup preserves ctxbin data for recovery and does not install client definitions.
By default it exports every `skill` and `agent` key and original value (`version: 1`)
without touching `branch` or `ctx`. Pass `--all` to capture all four hashes
(`skill`, `agent`, `branch`, `ctx`; `version: 2`) or repeatable `--include <resource>`
to back up only selected resources. Store credentials are never written. Skillpacks
include stored bundles/assets; skillrefs retain stored references only, without
downloading external repository files.

```bash
# Default: skills and agents only (v1)
npx ctxbin backup --file ./backups/ctxbin.json

# Full store snapshot: skill + agent + branch + ctx (v2)
npx ctxbin backup --all --file ./backups/ctxbin-full.json

# Selected resources only: branch + ctx (v2)
npx ctxbin backup --include branch --include ctx --file ./backups/work-state.json

# Preview and restore (supports both v1 and v2; optional repeatable --only <resource>)
npx ctxbin restore --file ./backups/ctxbin-full.json --dry-run
npx ctxbin restore --file ./backups/ctxbin-full.json --only skill --only agent
npx ctxbin restore --file ./backups/ctxbin-full.json
```

The backup has a versioned schema (`1` or `2`), timestamp, source URL digest, and payload
checksum. Original metadata/frontmatter, branch JSON, and legacy values are kept exactly.
Existing backup files require `backup --force` to replace; a complete file is
published with private permissions after capture succeeds.
Even force cannot replace a valid other-store backup or empty/omit a previously populated
resource; retain those snapshots under a new filename. On drives without
hard-link support, the error explains how to use explicit force/staged rename or
choose another directory. Leading UTF-8 BOMs are accepted; ordering is locale-independent.

Restore validates the file (and any `--only` selectors) before remote access, then creates
missing keys and skips identical values. Conflicting existing values require `restore --force`;
preview reports replacements without writing. Remote names absent from the file
remain. Recovery targets the currently configured store, including a new store.
No fresh savedAt/by metadata is injected. No target, sync selector, or prune flags apply.

Restore rechecks changed keys and attempts rollback on ordinary failures. Incomplete
rollback is reported; the backup remains available.
The original apply error code is retained. After the first NETWORK rollback failure,
remaining attempted keys are reported without waiting for a timeout for each key.
Capture/recovery is not atomic
against concurrent edits, process interruption, or network outages. Avoid editing
the store during recovery and inspect its state before retrying after an error.

See [backup design](docs/backup-restore/DESIGN.md) and
[recovery checks](docs/backup-restore/MANUAL_TEST_CHECKLIST.md).

## Optional: Branch tracking

Branch tracking is completely opt-in and stored in a dedicated Redis hash (`branch`), separate from `ctx` handoff documents. Default `ctxbin agents install` installs only the core `ctxbin` skill without branch-tracking rules.

To opt in with the bundled `ctxbin-branch` extension skill:
```bash
npx ctxbin agents install --ext branch --dry-run
npx ctxbin agents install --ext branch
```

Agents read a skill body only after invoking the skill, so a global `--ext branch` install
also adds a one-line reminder to the instruction file each client always loads:

| Client | File |
| --- | --- |
| Claude Code | `~/.claude/CLAUDE.md` |
| Codex | `~/.codex/AGENTS.md` |
| Antigravity | `~/.gemini/config/AGENTS.md` |

The reminder sits between `<!-- ctxbin-branch:start -->` and `<!-- ctxbin-branch:end -->`.
Reinstalling refreshes only that block; everything else in the file is preserved. Pass
`--no-instructions` to install the skill alone. `--local` and `--skills-dir` installs print
the block instead of editing files. To remove the reminder, delete the block by hand.

Start a new agent session after installing. After upgrading ctxbin, run
`npx ctxbin@latest agents install --ext branch` again to refresh the skill and the reminder.

Agents register a branch once per session, right after its first push. Branches that are never
pushed are not registered automatically; ask the agent or run `branch set` yourself.

Track active and completed working branches manually or through your agent:
```bash
npx ctxbin branch set --desc "Fix scroll event listener memory leak" --by claude
npx ctxbin branch done --desc "Scroll leak fix verified" --by claude
npx ctxbin branch list
npx ctxbin branch list --status done
npx ctxbin branch list --all --json
npx ctxbin branch delete my-project/feat/scroll --with-ctx
```

Without an explicit key, `branch` commands use the name the branch was pushed as. After
`git push origin HEAD:feat/scroll` from a local branch named `work`, the key is
`<project>/feat/scroll`. The local name is used when nothing was pushed from this clone or the
remote name is ambiguous. `ctx` keys always use the local name.

> `branch done` only marks a branch as completed — it never deletes git branches or `branch`/`ctx` keys automatically.

See [branch tracking design](docs/branch-tracking/DESIGN.md) and
[manual checks](docs/branch-tracking/MANUAL_TEST_CHECKLIST.md).

## Built-in guidance
Print the bundled ctxbin usage guide:
```bash
npx ctxbin help
```

## Development
```bash
pnpm install
pnpm build
pnpm test
```

For npm and documentation-site releases after merging, see the
[release guide](docs/RELEASING.md).
Documentation changes under `docs/**` on main automatically build/deploy the site,
update the generated `gh-pages` snapshot, and remove obsolete published assets.
Manual main deployments are available through `gh workflow run deploy-docs.yml --ref main`.

## License
MIT
