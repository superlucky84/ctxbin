import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import type { Store } from "./store";
import { CtxbinError, fail } from "./errors";

export const ALL_BACKUP_RESOURCES = ["skill", "agent", "branch", "ctx"] as const;
export const DEFAULT_BACKUP_RESOURCES = ["skill", "agent"] as const;
export type BackupResource = (typeof ALL_BACKUP_RESOURCES)[number];

type Entry = { field: string; value: string };
const VALID_RESOURCE_SET = new Set<string>(ALL_BACKUP_RESOURCES);
const V1_RESOURCES = ["skill", "agent"] as const;
const compareFields = (a: Entry, b: Entry): number =>
  a.field < b.field ? -1 : a.field > b.field ? 1 : 0;

export interface ResourceBackupV1 {
  format: "ctxbin-backup";
  version: 1;
  createdAt: string;
  sourceId: string;
  resources: { skill: Entry[]; agent: Entry[] };
  checksum: string;
}

export interface ResourceBackupV2 {
  format: "ctxbin-backup";
  version: 2;
  createdAt: string;
  sourceId: string;
  resources: Partial<Record<BackupResource, Entry[]>>;
  checksum: string;
}

export type ResourceBackup = ResourceBackupV1 | ResourceBackupV2;

function getResourceEntries(backup: ResourceBackup, resource: BackupResource): Entry[] | undefined {
  return (backup.resources as Partial<Record<BackupResource, Entry[]>>)[resource];
}

export interface BackupResult {
  path: string;
  version: 1 | 2;
  skills: number;
  agents: number;
  counts: Partial<Record<BackupResource, number>>;
}

export interface RestoreAction {
  action: "create" | "replace" | "unchanged";
  resource: BackupResource;
  name: string;
}

export function isBackupResource(value: unknown): value is BackupResource {
  return typeof value === "string" && VALID_RESOURCE_SET.has(value);
}

function parseResourceSelector(values: unknown, flagName: string): BackupResource[] {
  if (!Array.isArray(values) || values.length === 0) {
    fail("INVALID_INPUT", `--${flagName} requires at least one resource (skill, agent, branch, ctx)`);
  }
  const seen = new Set<BackupResource>();
  for (const raw of values) {
    if (!isBackupResource(raw)) {
      fail(
        "INVALID_INPUT",
        `invalid --${flagName} resource: ${JSON.stringify(raw)}; expected skill, agent, branch, or ctx`
      );
    }
    seen.add(raw);
  }
  return ALL_BACKUP_RESOURCES.filter((r) => seen.has(r));
}

export function resolveBackupResources(opts?: {
  all?: boolean;
  include?: string[];
}): { resources: BackupResource[]; version: 1 | 2 } {
  const hasAll = Boolean(opts?.all);
  const hasInclude = opts?.include !== undefined;
  if (hasAll && hasInclude) {
    fail("INVALID_INPUT", "backup cannot combine --all with --include");
  }
  if (hasAll) {
    return { resources: [...ALL_BACKUP_RESOURCES], version: 2 };
  }
  if (hasInclude) {
    return { resources: parseResourceSelector(opts!.include, "include"), version: 2 };
  }
  return { resources: [...DEFAULT_BACKUP_RESOURCES], version: 1 };
}

export function resolveRestoreOnly(only?: string[]): BackupResource[] | undefined {
  if (only === undefined) return undefined;
  return parseResourceSelector(only, "only");
}

function digest(value: ResourceBackup["resources"]): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function entries(value: unknown, resource: BackupResource): Entry[] {
  if (!Array.isArray(value)) {
    fail("INVALID_INPUT", `backup ${resource} entries must be an array`);
  }
  const names = new Set<string>();
  return value.map((entry) => {
    if (
      !entry ||
      typeof entry.field !== "string" ||
      typeof entry.value !== "string" ||
      Object.keys(entry).some((key) => key !== "field" && key !== "value")
    ) {
      fail("INVALID_INPUT", `backup ${resource} entries require string field/value pairs`);
    }
    if (names.has(entry.field)) {
      fail("INVALID_INPUT", `duplicate backup ${resource} field ${JSON.stringify(entry.field)}`);
    }
    names.add(entry.field);
    return { field: entry.field, value: entry.value };
  });
}

export function parseResourceBackup(raw: string): ResourceBackup {
  let value: any;
  try {
    value = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    return fail("INVALID_INPUT", "backup file must be valid JSON");
  }
  if (
    !value ||
    value.format !== "ctxbin-backup" ||
    (value.version !== 1 && value.version !== 2) ||
    typeof value.createdAt !== "string" ||
    !Number.isFinite(Date.parse(value.createdAt)) ||
    typeof value.sourceId !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.sourceId) ||
    typeof value.checksum !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.checksum) ||
    !value.resources ||
    typeof value.resources !== "object" ||
    Array.isArray(value.resources)
  ) {
    fail("INVALID_INPUT", "unsupported or invalid ctxbin backup schema");
  }

  const rawKeys = Object.keys(value.resources);
  const payload: Partial<Record<BackupResource, Entry[]>> = {};

  if (value.version === 1) {
    if (rawKeys.some((key) => !V1_RESOURCES.includes(key as (typeof V1_RESOURCES)[number]))) {
      fail("INVALID_INPUT", "unsupported or invalid ctxbin backup schema");
    }
    const v1Payload = {
      skill: entries(value.resources.skill, "skill"),
      agent: entries(value.resources.agent, "agent"),
    };
    if (digest(v1Payload) !== value.checksum) {
      fail("INVALID_INPUT", "backup payload checksum mismatch");
    }
    return {
      format: "ctxbin-backup",
      version: 1,
      createdAt: value.createdAt,
      sourceId: value.sourceId,
      resources: v1Payload,
      checksum: value.checksum,
    };
  }

  if (rawKeys.length === 0 || rawKeys.some((key) => !VALID_RESOURCE_SET.has(key))) {
    fail("INVALID_INPUT", "unsupported or invalid ctxbin backup schema");
  }
  for (const resource of ALL_BACKUP_RESOURCES) {
    if (Object.hasOwn(value.resources, resource)) {
      payload[resource] = entries(value.resources[resource], resource);
    }
  }

  if (digest(payload) !== value.checksum) {
    fail("INVALID_INPUT", "backup payload checksum mismatch");
  }
  return {
    format: "ctxbin-backup",
    version: 2,
    createdAt: value.createdAt,
    sourceId: value.sourceId,
    resources: payload,
    checksum: value.checksum,
  };
}

export function resolveBackupFile(input: string): string {
  if (typeof input !== "string" || !input) {
    fail("INVALID_INPUT", "backup and restore require --file <path>");
  }
  return path.resolve(
    input === "~" || /^~[\\/]/.test(input) ? path.join(os.homedir(), input.slice(2)) : input
  );
}

async function backupDestination(file: string, force: boolean): Promise<void> {
  const stat = await fs.lstat(file).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) {
    fail("INVALID_PATH", `backup destination must be a regular file: ${file}`);
  }
  if (stat && !force) {
    fail("INVALID_INPUT", `backup already exists; choose a new file or use --force: ${file}`);
  }
}

async function guardBackupReplacement(file: string, backup: ResourceBackup): Promise<void> {
  const raw = await fs.readFile(file, "utf8").catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (raw === null) return;
  let previous: ResourceBackup;
  try {
    previous = parseResourceBackup(raw);
  } catch (error) {
    if (error instanceof CtxbinError && error.code === "INVALID_INPUT") return;
    throw error;
  }
  if (previous.sourceId !== backup.sourceId) {
    fail("INVALID_INPUT", "backup belongs to another store; choose a new filename to preserve it");
  }
  for (const resource of ALL_BACKUP_RESOURCES) {
    const prevEntries = getResourceEntries(previous, resource);
    const nextEntries = getResourceEntries(backup, resource);
    if (prevEntries && prevEntries.length && (!nextEntries || !nextEntries.length)) {
      fail(
        "INVALID_INPUT",
        `backup would replace nonempty ${resource} data with an empty or omitted snapshot; choose a new filename`
      );
    }
  }
}

export async function backupResources(
  store: Store,
  opts: {
    file: string;
    sourceId: string;
    force?: boolean;
    all?: boolean;
    include?: string[];
  }
): Promise<BackupResult> {
  const file = resolveBackupFile(opts.file);
  if (!/^[a-f0-9]{64}$/.test(opts.sourceId)) {
    fail("INVALID_INPUT", "invalid backup source identity");
  }
  const selection = resolveBackupResources({ all: opts.all, include: opts.include });
  await backupDestination(file, Boolean(opts.force));

  const fetched = await Promise.all(
    selection.resources.map(async (resource) => [resource, await store.list(resource)] as const)
  );
  const payload: Partial<Record<BackupResource, Entry[]>> = {};
  const counts: Partial<Record<BackupResource, number>> = {};
  for (const [resource, list] of fetched) {
    const validated = entries(list, resource).sort(compareFields);
    payload[resource] = validated;
    counts[resource] = validated.length;
  }

  const backup: ResourceBackup =
    selection.version === 1
      ? {
          format: "ctxbin-backup",
          version: 1,
          createdAt: new Date().toISOString(),
          sourceId: opts.sourceId,
          resources: {
            skill: payload.skill ?? [],
            agent: payload.agent ?? [],
          },
          checksum: digest(payload),
        }
      : {
          format: "ctxbin-backup",
          version: 2,
          createdAt: new Date().toISOString(),
          sourceId: opts.sourceId,
          resources: payload,
          checksum: digest(payload),
        };
  if (opts.force) await guardBackupReplacement(file, backup);

  const parent = path.dirname(file);
  await fs.mkdir(parent, { recursive: true });
  const temp = await fs.mkdtemp(path.join(parent, ".ctxbin-backup-"));
  try {
    const staged = path.join(temp, "backup.json");
    const handle = await fs.open(staged, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(backup, null, 2) + "\n", "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await backupDestination(file, Boolean(opts.force));
    if (opts.force) {
      await guardBackupReplacement(file, backup);
      await fs.rename(staged, file);
    } else {
      try {
        await fs.link(staged, file);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM", "EINVAL", "EXDEV"].includes(code ?? "")) {
          fail(
            "IO",
            `backup hard-link publication failed (${code}); choose another directory or use --force for staged rename after checking the destination`
          );
        }
        throw error;
      }
    }
    return {
      path: file,
      version: selection.version,
      skills: counts.skill ?? 0,
      agents: counts.agent ?? 0,
      counts,
    };
  } finally {
    try {
      await fs.rm(temp, { recursive: true, force: true });
    } catch {
      try {
        process.stderr.write("CTXBIN_WARN: backup staging cleanup failed\n");
      } catch {
        /* A cleanup diagnostic must not mask the backup result. */
      }
    }
  }
}

export async function readResourceBackup(file: string): Promise<ResourceBackup> {
  return parseResourceBackup(await fs.readFile(resolveBackupFile(file), "utf8"));
}

export function selectRestoreResources(
  backup: ResourceBackup,
  only?: string[]
): BackupResource[] {
  const requested = resolveRestoreOnly(only);
  if (requested) {
    for (const resource of requested) {
      if (getResourceEntries(backup, resource) === undefined) {
        fail("INVALID_INPUT", `backup file does not contain resource: ${resource}`);
      }
    }
    return requested;
  }
  return ALL_BACKUP_RESOURCES.filter((resource) => getResourceEntries(backup, resource) !== undefined);
}

export async function restoreResources(
  store: Store,
  input: ResourceBackup,
  opts: { dryRun?: boolean; force?: boolean; only?: string[] } = {}
): Promise<RestoreAction[]> {
  // Library callers receive the same full schema/checksum validation as CLI file input.
  const backup = parseResourceBackup(JSON.stringify(input));
  const selectedResources = selectRestoreResources(backup, opts.only);
  const plans: Array<RestoreAction & { value: string; previous: string | null }> = [];
  for (const resource of selectedResources) {
    const items = getResourceEntries(backup, resource) ?? [];
    if (!items.length) continue;
    const current = new Map(
      entries(await store.list(resource), resource).map((entry) => [entry.field, entry.value])
    );
    for (const { field, value } of [...items].sort(compareFields)) {
      const previous = current.get(field) ?? null;
      plans.push({
        resource,
        name: field,
        value,
        previous,
        action: previous === value ? "unchanged" : previous === null ? "create" : "replace",
      });
    }
  }
  const actions = plans.map(({ action, resource, name }) => ({ action, resource, name }));
  if (opts.dryRun) return actions;
  const conflicts = plans.filter((plan) => plan.action === "replace");
  if (conflicts.length && !opts.force) {
    fail(
      "INVALID_INPUT",
      "restore would replace existing values; preview and use --force: " +
        conflicts.map((plan) => `${plan.resource}:${JSON.stringify(plan.name)}`).join(", ")
    );
  }
  const attempted: typeof plans = [];
  try {
    for (const plan of plans) {
      if (plan.action === "unchanged") continue;
      if ((await store.get(plan.resource, plan.name)) !== plan.previous) {
        fail(
          "IO",
          `remote value changed during restore: ${plan.resource}:${JSON.stringify(plan.name)}`
        );
      }
      attempted.push(plan);
      await store.set(plan.resource, plan.name, plan.value);
    }
  } catch (error) {
    const unresolved: string[] = [];
    let rollbackNetwork: CtxbinError | undefined;
    const rollback = attempted.reverse();
    for (let index = 0; index < rollback.length; index++) {
      const plan = rollback[index];
      try {
        const current = await store.get(plan.resource, plan.name);
        if (current === plan.previous) continue;
        if (current !== plan.value) throw new Error("concurrent change");
        if (plan.previous === null) await store.delete(plan.resource, plan.name);
        else await store.set(plan.resource, plan.name, plan.previous);
      } catch (rollbackError) {
        unresolved.push(`${plan.resource}:${JSON.stringify(plan.name)}`);
        if (rollbackError instanceof CtxbinError && rollbackError.code === "NETWORK") {
          rollbackNetwork = rollbackError;
          unresolved.push(
            ...rollback.slice(index + 1).map((item) => `${item.resource}:${JSON.stringify(item.name)}`)
          );
          break;
        }
      }
    }
    if (unresolved.length) {
      const code = error instanceof CtxbinError ? error.code : "IO";
      const message = error instanceof Error ? error.message : String(error);
      const stopped = rollbackNetwork
        ? `; rollback stopped after NETWORK: ${rollbackNetwork.message}`
        : "";
      throw new CtxbinError(
        code,
        `${message}; restore rollback incomplete${stopped}; inspect remote values before retrying: ${unresolved.join(", ")}`
      );
    }
    throw error;
  }
  return actions;
}
