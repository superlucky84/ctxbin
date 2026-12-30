# Skill and agent backup/restore — design

## Commands

```sh
ctxbin backup --file ./backups/ctxbin.json [--force]
ctxbin backup --all --file ./backups/ctxbin-full.json [--force]
ctxbin backup --include branch --include ctx --file ./backups/work-state.json [--force]
ctxbin restore --file ./backups/ctxbin.json --dry-run
ctxbin restore --file ./backups/ctxbin.json [--force]
ctxbin restore --file ./backups/ctxbin-full.json --only skill --only agent [--dry-run] [--force]
```

Backup accepts `file`, `force`, `all`, and repeatable `include` (`skill|agent|branch|ctx`);
`--all` and `--include` are mutually exclusive. Restore accepts `file`, `dry-run`, `force`,
and repeatable `only` (`skill|agent|branch|ctx`). Reject positionals, unknown resource names,
selector/target/save flags, and empty file paths before configuration access. Backup needs
configured store access; restore preview also reads that store. Leading quoted `~` expands
to the user home.

Default v1 backup (`skill` + `agent` with neither `--all` nor `--include`) prints the exact
legacy tab-separated line `backup`, JSON-quoted absolute path, skill count, agent count.
v2 backups (`--all` or `--include`) print `backup`, JSON-quoted absolute path, followed by
tab-separated `<resource>=<count>` fields in canonical order (`skill`, `agent`, `branch`,
`ctx`). Restore prints action (`create`, `replace`, `unchanged`), resource, and JSON-quoted
field; preview prefixes `dry-run`. Output never includes values or credentials.

## File contract

```json
{
  "format": "ctxbin-backup",
  "version": 1,
  "createdAt": "2026-10-12T00:00:00.000Z",
  "sourceId": "sha256-of-store-url",
  "resources": {
    "skill": [{"field": "workflow", "value": "raw stored value"}],
    "agent": [{"field": "reviewer", "value": "raw stored value"}]
  },
  "checksum": "sha256-of-JSON-stringified-resources"
}
```

Require the format/version (`1` or `2`), valid timestamp/digests, string
fields/values, unique fields within each resource, and matching payload checksum.
- **`version: 1`** (default `backup`): `resources` must contain exact keys `skill` and
  `agent` (both arrays).
- **`version: 2`** (`--all` or `--include`): `resources` must contain 1..4 keys from
  `["skill", "agent", "branch", "ctx"]` (each an array of `{ field, value }` entries),
  serialized in canonical key order (`skill`, `agent`, `branch`, `ctx`) when newly written.
Checksum serialization uses `sha256(JSON.stringify(resources))` in canonical resource order
and field/value pairs in that order; entry array order remains part of the checksum.
Accept one leading UTF-8 BOM before JSON parsing. New snapshots and restore plans
sort field strings by JavaScript code-unit comparison, independent of locale.
Empty arrays/values and arbitrary Redis field names are valid. Preserve values
exactly, without injecting fresh metadata or interpreting installation frontmatter.
Skillpacks remain self-contained encoded bundles; skillrefs retain only stored pointers.

Read each selected hash once and sort entries. Validate the resulting snapshot before
writing. Write and flush a mode-0600 temporary file beside the destination, then
publish by exclusive hard link (new file) or rename (force). Clean staging without
masking the primary result. Existing backup bytes survive failed capture/publication.
When replacing a valid backup, reject a different sourceId or any previously populated
resource becoming empty or omitted in the new snapshot, even with force. Recheck this
guard immediately before publication.
The user can retain the new snapshot under another filename. Existing invalid files
can still be repaired with force. Without force, an existing file is INVALID_INPUT.
On a filesystem that rejects hard links, report how to use explicit force/staged
rename or select another directory. Do not publish by a partially visible copy.

## Restore flow

1. Read and fully validate the file (v1 or v2), including checksum, before loading credentials.
   If `--only` is specified, verify every requested resource exists in `backup.resources`.
2. Read current hashes represented by selected nonempty backup arrays and plan exact-key writes.
3. Preview returns create/replace/unchanged. Normal restore rejects every conflicting
   replacement before applying unless force is explicit.
4. For each change, verify the current value still matches preflight, record the old
   value before attempting the write, then set the raw backed-up value.
5. On failure, visit attempted writes in reverse. If the current value equals the
   old value, skip. If it equals the restored value, restore/delete the old state.
   Any other value or inaccessible key is unresolved; report incomplete rollback.
   On the first NETWORK rollback error, stop sending requests and mark the remaining
   attempted writes unresolved. Preserve the original apply code and message without
   nesting CTXBIN_ERR markers; append the rollback status and affected names.

The local backup always survives restore. No remote names outside the file are
deleted. Data can recover into a different configured store; sourceId is provenance,
not an authorization lock. Reads across hashes and multi-key writes are not atomic
against process termination or concurrent remote edits.

## Integration

`src/backup.ts` owns serialization, file publication, validation, planning, and
best-effort rollback using the existing Store interface. It does not call sync,
native renderers, GitHub downloaders, or ctx operations. Existing commands and the
packaging launcher protections remain intact. No new dependency is required.

Store responses must contain an own `result` property, and HGETALL must return an
array. Missing/null/scalar responses fail with NETWORK before an existing backup
can be replaced. A missing hash is represented by an empty array, as documented by
[Upstash REST](https://upstash.com/docs/redis/features/restapi) and
[Redis HGETALL](https://redis.io/docs/latest/commands/hgetall/).
