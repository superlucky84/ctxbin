# Skill and agent backup/restore — requirements

Canonical documents live in `docs/backup-restore/`. Scope: `src/backup.ts`, CLI
routing, backup/restore tests, help/README, and bilingual documentation pages.
Work branch: `feat/selective-sync-and-backup`, based on `ctxbin@1.4.1` (`182e181`).
The same branch also adds [selective installation](../local-sync/REQUIREMENTS.md).

## Requirements

- B1: `ctxbin backup --file <path>` saves every remote skill/agent into one JSON
  file. It only reads the store and does not install anything into client directories.
- B2: Preserve raw remote keys/values, including ctxbin metadata, YAML frontmatter,
  skillpack payloads/assets, malformed legacy content, and skillref reference values.
  Do not convert to native client formats or download skillref repositories.
- B3: A versioned format identifies the backup, records creation time and a source
  URL digest, and checksums the resource payload. Do not add configured URL/token credentials.
  Represent entries as arrays so arbitrary Redis fields, including prototype names,
  cannot affect object ownership. No `ctx` hash is included (default v1; see B9/BD8 for v2).
- B4: Publish a complete backup file atomically with private permissions. Refuse
  existing destinations unless `--force`; refuse directory/symlink destinations.
  Failed snapshots or writes preserve the existing backup.
  Even force cannot replace a valid backup from another source or empty a previously
  populated resource; choose a new filename for those snapshots. A filesystem without
  hard links gets an actionable error; explicit force uses staged rename instead.
- B5: `ctxbin restore --file <path> [--dry-run] [--force]` validates the entire
  backup before remote access, plans changes, and writes exact backed-up values.
  Restore uses the currently configured store; a backup can recover into a new store.
- B6: Restore creates missing entries, skips identical values, and preserves remote
  names absent from the backup. Conflicting values require force; without it, fail
  before any write. Preview reports conflicts without applying them.
- B7: Recheck changed keys before writes. On ordinary apply failure, attempt to
  restore previous values/delete newly created values, including ambiguous failed
  writes. Preserve observed concurrent third-party changes during rollback. Report
  incomplete rollback explicitly. No crash/network-outage atomicity guarantee.
  Preserve the original apply error code and emit one CTXBIN_ERR prefix. Stop rollback
  requests at the first NETWORK failure and report all remaining attempted keys.
- B8: Help and site guides distinguish backup/restore from native installation.
  Backup covers data stored in ctxbin; skillref remains a reference, not an external
  repository snapshot. Full remote export is not a server-side transaction snapshot.
- B9 (Optional `branch` and `ctx` backup/restore — v2 schema with v1 compatibility):
  - Default `ctxbin backup --file <path>` keeps its exact v1 behavior and schema
    (`skill` and `agent` only, never touching `branch` or `ctx`).
  - `ctxbin backup --all --file <path>` exports all four Redis hashes
    (`skill`, `agent`, `branch`, `ctx`) in one v2 JSON file.
  - `ctxbin backup --include <resource> --file <path>` (repeatable; valid values:
    `skill`, `agent`, `branch`, `ctx`) exports only the requested resource hashes
    in a v2 JSON file. Combining `--all` and `--include` fails with `INVALID_INPUT`.
  - `ctxbin restore --file <path> [--dry-run] [--force] [--only <resource>]`
    accepts both v1 and v2 backup files and restores all resources in the file, or
    only the requested `--only` subset (failing with `INVALID_INPUT` before remote
    access if a requested `--only` resource is absent from the file).
- B10 (Agent-first discoverability for backup/restore):
  - Bundled `skills/ctxbin/SKILL.md` (`ctxbin help` and `ctxbin agents install`) and
    `skills/ctxbin-branch/SKILL.md` (`ctxbin agents install --ext branch`) clearly
    document default vs `--all` vs `--include` backups and `--only` / `--dry-run`
    safe restores so agents can execute backups on behalf of users accurately.

## Decisions

- [x] BD1: One portable JSON file, separate from Claude/Codex installation paths.
- [x] BD2: Both skill/agent hashes, opaque values and keys, no ctx or native conversion (default v1; extended by BD8 for v2).
- [x] BD3: Checksum and schema validation precede remote changes.
- [x] BD4: Restore merges backup names only; force is required for conflicting values.
- [x] BD5: Ordinary failures use best-effort rollback; interruptions remain recoverable
  by checking the current store and rerunning from the retained backup.
- [x] BD6: Protect valid backups from source changes/empty-resource replacement even
  with force; new filenames explicitly retain such snapshots. Preserve atomic staged
  publication instead of falling back to a partially visible copy on unsupported drives.
- [x] BD7: Accept a leading UTF-8 BOM and use locale-independent code-unit sorting.
  Checksums of existing files still validate in their original array order.
- [x] BD8: Keep default `backup` on v1 (`skill` + `agent`) for full backward
  compatibility, and use v2 (`version: 2`) whenever `--all` or `--include` is
  specified so users can separate static assets (`skill`/`agent`) from ephemeral
  work state (`branch`/`ctx`) or capture a single full-store snapshot.
- [x] BD9: Support repeatable `--only <resource>` on `restore` so users and agents
  can recover selected resources (e.g. `--only skill --only agent`) from a full v2
  backup without risking conflicts against newer `branch`/`ctx` state.

Validation: exact-value round trips, skillpacks/refs, file overwrite/write failures,
malformed/checksum/duplicate-key rejection, conflict/preview/no-op cases, rollback and
concurrent-write faults, CLI mock-store recovery, and packaged help/launcher checks.
