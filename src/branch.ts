import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import type { Store } from "./store";
import { fail } from "./errors";
import { runGitOptional } from "./git";

export const BRANCH_HASH = "branch";
export const BRANCH_RECORD_VERSION = 1;
export const MAX_BRANCH_DESC_LENGTH = 500;
export const AUTO_BRANCH_DESC_MAX_LENGTH = 160;
export const PENDING_DIR_NAME = "ctxbin-pending";

export type BranchStatus = "active" | "done";
export type BranchDescSource = "auto" | "manual" | "agent";

export interface BranchRecord {
  version: 1;
  status: BranchStatus;
  desc: string;
  descSource: BranchDescSource;
  createdAt: string;
  updatedAt: string;
  doneAt?: string;
  by?: string;
}

export interface PendingBranchEntry {
  version: 1;
  key: string;
  branch?: string;
  record: BranchRecord;
}

export interface BranchListItem {
  key: string;
  project: string;
  branch: string;
  record: BranchRecord;
  hasCtx: boolean;
  pending: boolean;
}

export interface FlushResult {
  action: "created" | "skipped-existing";
  key: string;
  branch?: string;
}

export function isBranchStatus(value: unknown): value is BranchStatus {
  return value === "active" || value === "done";
}

export function isBranchDescSource(value: unknown): value is BranchDescSource {
  return value === "auto" || value === "manual" || value === "agent";
}

export function normalizeActor(raw?: string): string | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned || undefined;
}

export function normalizeBranchDesc(raw: string, options?: { truncateTo?: number }): string {
  const collapsed = raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return fail("INVALID_INPUT", "branch description (--desc) must not be empty");
  }
  const chars = Array.from(collapsed);
  if (options?.truncateTo && chars.length > options.truncateTo) {
    return chars.slice(0, Math.max(1, options.truncateTo - 3)).join("").trimEnd() + "...";
  }
  if (chars.length > MAX_BRANCH_DESC_LENGTH) {
    return fail("INVALID_INPUT", `branch description must be at most ${MAX_BRANCH_DESC_LENGTH} characters`);
  }
  return collapsed;
}

function findProjectSeparatorIndex(key: string): number {
  const firstSlash = key.indexOf("/");
  if (firstSlash <= 0 || firstSlash === key.length - 1) {
    return -1;
  }
  if (key.startsWith("@")) {
    // Scoped npm package names have the form "@scope/pkg/<branch>".
    const scope = key.slice(1, firstSlash);
    if (!scope) return -1;
    const secondSlash = key.indexOf("/", firstSlash + 1);
    if (secondSlash <= firstSlash + 1 || secondSlash === key.length - 1) {
      return -1;
    }
    return secondSlash;
  }
  return firstSlash;
}

export function validateBranchKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed || trimmed !== key) {
    return fail("INVALID_INPUT", "branch key must not be empty or have surrounding whitespace");
  }
  if (/[\r\n\0]/.test(trimmed)) {
    return fail("INVALID_INPUT", "branch key contains invalid control characters");
  }
  const sepIdx = findProjectSeparatorIndex(trimmed);
  if (sepIdx === -1) {
    return fail("INVALID_INPUT", `branch key must use <project>/<branch> format: ${JSON.stringify(key)}`);
  }
  return trimmed;
}

export function splitBranchKey(key: string): { project: string; branch: string } {
  const sepIdx = findProjectSeparatorIndex(key);
  if (sepIdx === -1) {
    return { project: "", branch: key };
  }
  return {
    project: key.slice(0, sepIdx),
    branch: key.slice(sepIdx + 1),
  };
}

export function serializeBranchRecord(record: BranchRecord): string {
  return JSON.stringify(record);
}

export function parseBranchRecord(raw: string, key?: string): BranchRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail("INVALID_INPUT", `corrupt branch record${key ? ` for ${key}` : ""}: invalid JSON`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("INVALID_INPUT", `corrupt branch record${key ? ` for ${key}` : ""}: expected object`);
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.version !== BRANCH_RECORD_VERSION) {
    return fail("INVALID_INPUT", `unsupported branch record version${key ? ` for ${key}` : ""}`);
  }
  if (!isBranchStatus(obj.status)) {
    return fail("INVALID_INPUT", `invalid branch status${key ? ` for ${key}` : ""}`);
  }
  if (typeof obj.desc !== "string" || !obj.desc.trim()) {
    return fail("INVALID_INPUT", `invalid branch description${key ? ` for ${key}` : ""}`);
  }
  if (!isBranchDescSource(obj.descSource)) {
    return fail("INVALID_INPUT", `invalid branch descSource${key ? ` for ${key}` : ""}`);
  }
  if (typeof obj.createdAt !== "string" || typeof obj.updatedAt !== "string") {
    return fail("INVALID_INPUT", `missing timestamps in branch record${key ? ` for ${key}` : ""}`);
  }
  if (obj.doneAt !== undefined && typeof obj.doneAt !== "string") {
    return fail("INVALID_INPUT", `invalid doneAt in branch record${key ? ` for ${key}` : ""}`);
  }
  if (obj.by !== undefined && typeof obj.by !== "string") {
    return fail("INVALID_INPUT", `invalid by in branch record${key ? ` for ${key}` : ""}`);
  }

  const record: BranchRecord = {
    version: 1,
    status: obj.status,
    desc: obj.desc,
    descSource: obj.descSource,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };
  if (obj.doneAt) record.doneAt = obj.doneAt;
  const cleanedBy = normalizeActor(obj.by as string | undefined);
  if (cleanedBy) record.by = cleanedBy;
  return record;
}

export function pendingDirPath(gitCommonDir: string): string {
  return path.join(gitCommonDir, PENDING_DIR_NAME);
}

export function pendingFilePath(gitCommonDir: string, key: string): string {
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 16);
  return path.join(pendingDirPath(gitCommonDir), `${hash}.json`);
}

async function atomicWriteFile(filePath: string, content: string, mode?: number): Promise<void> {
  const tmp = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tmp, content, mode !== undefined ? { encoding: "utf8", mode } : "utf8");
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

export async function writePendingBranch(
  gitCommonDir: string,
  key: string,
  record: BranchRecord,
  branch?: string
): Promise<string> {
  const validKey = validateBranchKey(key);
  const dir = pendingDirPath(gitCommonDir);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const target = pendingFilePath(gitCommonDir, validKey);
  const payload: PendingBranchEntry = {
    version: 1,
    key: validKey,
    ...(branch ? { branch } : {}),
    record,
  };
  await atomicWriteFile(target, JSON.stringify(payload, null, 2) + "\n", 0o600);
  return target;
}

export async function readPendingBranch(
  gitCommonDir: string,
  key: string
): Promise<PendingBranchEntry | null> {
  const file = pendingFilePath(gitCommonDir, key);
  try {
    const raw = await fs.readFile(file, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || typeof parsed.key !== "string") {
      return null;
    }
    const validKey = validateBranchKey(parsed.key);
    const record = parseBranchRecord(JSON.stringify(parsed.record), validKey);
    return {
      version: 1,
      key: validKey,
      ...(typeof parsed.branch === "string" ? { branch: parsed.branch } : {}),
      record,
    };
  } catch {
    return null;
  }
}

export async function readPendingBranches(
  gitCommonDir: string,
  onWarning?: (message: string) => void
): Promise<Array<{ file: string; entry: PendingBranchEntry }>> {
  const dir = pendingDirPath(gitCommonDir);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }

  const results: Array<{ file: string; entry: PendingBranchEntry }> = [];
  for (const name of names.sort()) {
    if (!name.endsWith(".json")) continue;
    const file = path.join(dir, name);
    try {
      const raw = await fs.readFile(file, "utf8");
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || parsed.version !== 1 || typeof parsed.key !== "string") {
        onWarning?.(`skipping malformed pending branch file: ${name}`);
        continue;
      }
      const key = validateBranchKey(parsed.key);
      const record = parseBranchRecord(JSON.stringify(parsed.record), key);
      results.push({
        file,
        entry: {
          version: 1,
          key,
          ...(typeof parsed.branch === "string" ? { branch: parsed.branch } : {}),
          record,
        },
      });
    } catch {
      onWarning?.(`skipping malformed pending branch file: ${name}`);
    }
  }
  return results;
}

export async function removePendingBranch(gitCommonDir: string, key: string): Promise<void> {
  const file = pendingFilePath(gitCommonDir, key);
  try {
    await fs.unlink(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

export async function flushPendingBranches(
  store: Store,
  gitCommonDir: string,
  options?: { cwd?: string; onWarning?: (message: string) => void }
): Promise<FlushResult[]> {
  const items = await readPendingBranches(gitCommonDir, options?.onWarning);
  const results: FlushResult[] = [];

  for (const { file, entry } of items) {
    const serialized = serializeBranchRecord(entry.record);
    let created: boolean;
    if (store.setIfAbsent) {
      // Atomic Redis HSETNX: never overwrites an existing richer remote branch record.
      created = await store.setIfAbsent(BRANCH_HASH, entry.key, serialized);
    } else {
      const existing = await store.get(BRANCH_HASH, entry.key);
      if (existing === null) {
        await store.set(BRANCH_HASH, entry.key, serialized);
        created = true;
      } else {
        created = false;
      }
    }
    const action: FlushResult["action"] = created ? "created" : "skipped-existing";

    try {
      await fs.unlink(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }

    const branchName = entry.branch ?? splitBranchKey(entry.key).branch;
    if (options?.cwd && branchName) {
      await runGitOptional(
        ["config", "--local", `branch.${branchName}.ctxbin-init`, `synced:${entry.key}`],
        options.cwd
      );
    }

    results.push({ action, key: entry.key, branch: entry.branch });
  }

  return results;
}

export interface SetBranchOptions {
  desc: string;
  status?: BranchStatus;
  descSource?: BranchDescSource;
  by?: string;
  gitCommonDir?: string;
  now?: Date;
}

function inferDescSource(actor?: string): BranchDescSource {
  if (!actor) return "manual";
  if (actor === "git-hook") return "auto";
  return "agent";
}

export async function setBranch(
  store: Store,
  key: string,
  opts: SetBranchOptions
): Promise<BranchRecord> {
  const validKey = validateBranchKey(key);
  const desc = normalizeBranchDesc(opts.desc);
  if (opts.status !== undefined && !isBranchStatus(opts.status)) {
    return fail("INVALID_INPUT", `invalid branch status: ${String(opts.status)}; expected active or done`);
  }

  const nowIso = (opts.now ?? new Date()).toISOString();
  const rawExisting = await store.get(BRANCH_HASH, validKey);
  let existing: BranchRecord | null = null;
  if (rawExisting !== null) {
    try {
      existing = parseBranchRecord(rawExisting, validKey);
    } catch {
      existing = null;
    }
  } else if (opts.gitCommonDir) {
    const pending = await readPendingBranch(opts.gitCommonDir, validKey);
    if (pending) {
      existing = pending.record;
    }
  }

  const cleanedBy = normalizeActor(opts.by);
  const status: BranchStatus = opts.status ?? existing?.status ?? "active";
  const descSource: BranchDescSource = opts.descSource ?? inferDescSource(cleanedBy);

  const record: BranchRecord = {
    version: 1,
    status,
    desc,
    descSource,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };

  if (status === "done") {
    record.doneAt = existing?.status === "done" && existing.doneAt ? existing.doneAt : nowIso;
  }
  const actor = cleanedBy ?? existing?.by;
  if (actor) {
    record.by = actor;
  }

  await store.set(BRANCH_HASH, validKey, serializeBranchRecord(record));
  if (opts.gitCommonDir) {
    await removePendingBranch(opts.gitCommonDir, validKey);
  }
  return record;
}

export interface MarkBranchDoneOptions {
  desc?: string;
  by?: string;
  gitCommonDir?: string;
  now?: Date;
  onWarning?: (message: string) => void;
}

export async function markBranchDone(
  store: Store,
  key: string,
  opts: MarkBranchDoneOptions = {}
): Promise<{ record: BranchRecord; warnedAutoDesc: boolean }> {
  const validKey = validateBranchKey(key);
  const nowIso = (opts.now ?? new Date()).toISOString();
  const cleanedBy = normalizeActor(opts.by);

  const rawExisting = await store.get(BRANCH_HASH, validKey);
  let existing: BranchRecord | null = null;
  if (rawExisting !== null) {
    existing = parseBranchRecord(rawExisting, validKey);
  } else if (opts.gitCommonDir) {
    const pending = await readPendingBranch(opts.gitCommonDir, validKey);
    if (pending) {
      existing = pending.record;
    }
  }

  if (!existing && opts.desc === undefined) {
    return fail(
      "NOT_FOUND",
      `no branch record for branch:${validKey}; pass --desc "<summary>" to mark it done`
    );
  }

  const suppliedDesc = opts.desc !== undefined ? normalizeBranchDesc(opts.desc) : undefined;
  let desc: string;
  let descSource: BranchDescSource;
  let warnedAutoDesc = false;

  if (suppliedDesc !== undefined) {
    desc = suppliedDesc;
    descSource = inferDescSource(cleanedBy);
  } else {
    desc = existing!.desc;
    descSource = existing!.descSource;
    if (descSource === "auto") {
      warnedAutoDesc = true;
      opts.onWarning?.(
        `branch "${validKey}" still has an auto-generated draft description; refine it with \`ctxbin branch done ${validKey} --desc "<summary>"\``
      );
    }
  }

  const record: BranchRecord = {
    version: 1,
    status: "done",
    desc,
    descSource,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
    doneAt: existing?.status === "done" && existing.doneAt ? existing.doneAt : nowIso,
  };

  const actor = cleanedBy ?? existing?.by;
  if (actor) {
    record.by = actor;
  }

  await store.set(BRANCH_HASH, validKey, serializeBranchRecord(record));
  if (opts.gitCommonDir) {
    await removePendingBranch(opts.gitCommonDir, validKey);
  }

  return { record, warnedAutoDesc };
}

export async function loadBranch(
  store: Store,
  key: string,
  opts?: { gitCommonDir?: string }
): Promise<{ key: string; record: BranchRecord; pending: boolean }> {
  const validKey = validateBranchKey(key);
  const raw = await store.get(BRANCH_HASH, validKey);
  if (raw !== null) {
    return { key: validKey, record: parseBranchRecord(raw, validKey), pending: false };
  }
  if (opts?.gitCommonDir) {
    const pending = await readPendingBranch(opts.gitCommonDir, validKey);
    if (pending) {
      return { key: validKey, record: pending.record, pending: true };
    }
  }
  return fail("NOT_FOUND", `no value for ${BRANCH_HASH}:${validKey}`);
}

export interface ListBranchesOptions {
  project?: string;
  all?: boolean;
  status?: BranchStatus;
  gitCommonDir?: string;
  noFlush?: boolean;
  cwd?: string;
  onWarning?: (message: string) => void;
}

async function fetchCtxKeysBestEffort(
  store: Store,
  onWarning?: (message: string) => void
): Promise<Set<string>> {
  try {
    if (store.keys) {
      return new Set(await store.keys("ctx"));
    }
    const entries = await store.list("ctx");
    return new Set(entries.map((entry) => entry.field));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    onWarning?.(`unable to check ctx presence for branch list: ${msg}`);
    return new Set();
  }
}

export async function listBranches(
  store: Store,
  opts: ListBranchesOptions = {}
): Promise<BranchListItem[]> {
  if (opts.status !== undefined && !isBranchStatus(opts.status)) {
    return fail("INVALID_INPUT", `invalid status filter: ${String(opts.status)}; expected active or done`);
  }

  if (opts.gitCommonDir && !opts.noFlush) {
    try {
      await flushPendingBranches(store, opts.gitCommonDir, {
        cwd: opts.cwd,
        onWarning: opts.onWarning,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      opts.onWarning?.(`unable to flush pending branches before list: ${msg}`);
    }
  }

  const [branchEntries, ctxKeys] = await Promise.all([
    store.list(BRANCH_HASH),
    fetchCtxKeysBestEffort(store, opts.onWarning),
  ]);

  const itemsByKey = new Map<string, BranchListItem>();

  for (const { field, value } of branchEntries) {
    try {
      const record = parseBranchRecord(value, field);
      const { project, branch } = splitBranchKey(field);
      itemsByKey.set(field, {
        key: field,
        project,
        branch,
        record,
        hasCtx: ctxKeys.has(field),
        pending: false,
      });
    } catch {
      opts.onWarning?.(`skipping malformed branch entry: ${field}`);
    }
  }

  if (opts.gitCommonDir) {
    const pendingItems = await readPendingBranches(opts.gitCommonDir, opts.onWarning);
    for (const { entry } of pendingItems) {
      if (itemsByKey.has(entry.key)) continue;
      const { project, branch } = splitBranchKey(entry.key);
      itemsByKey.set(entry.key, {
        key: entry.key,
        project,
        branch,
        record: entry.record,
        hasCtx: ctxKeys.has(entry.key),
        pending: true,
      });
    }
  }

  let items = Array.from(itemsByKey.values());
  if (!opts.all && opts.project) {
    items = items.filter((item) => item.project === opts.project);
  }
  if (opts.status) {
    items = items.filter((item) => item.record.status === opts.status);
  }

  items.sort((a, b) => {
    if (a.record.status !== b.record.status) {
      return a.record.status === "active" ? -1 : 1;
    }
    if (b.record.updatedAt !== a.record.updatedAt) {
      return b.record.updatedAt < a.record.updatedAt ? -1 : 1;
    }
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  return items;
}

export async function deleteBranch(
  store: Store,
  key: string,
  opts?: { withCtx?: boolean; gitCommonDir?: string }
): Promise<void> {
  const validKey = validateBranchKey(key);
  await store.delete(BRANCH_HASH, validKey);
  if (opts?.withCtx) {
    await store.delete("ctx", validKey);
  }
  if (opts?.gitCommonDir) {
    await removePendingBranch(opts.gitCommonDir, validKey);
  }
}

export function formatBranchList(
  items: BranchListItem[],
  opts?: { showProject?: boolean }
): string {
  if (items.length === 0) {
    return "No tracked branches.\n";
  }

  const showProject = opts?.showProject ?? true;
  const groups: Array<{ status: BranchStatus; heading: string }> = [
    { status: "active", heading: "[active]" },
    { status: "done", heading: "[done]" },
  ];

  const sections: string[] = [];
  let hasAuto = false;

  for (const group of groups) {
    const groupItems = items.filter((item) => item.record.status === group.status);
    if (groupItems.length === 0) continue;

    const lines = [group.heading];
    for (const item of groupItems) {
      const label = showProject ? item.key : item.branch;
      const tags: string[] = [];
      if (item.record.descSource === "auto") {
        tags.push("[auto]");
        hasAuto = true;
      }
      if (item.pending) tags.push("[pending]");
      if (item.hasCtx) tags.push("[ctx]");
      const tagPrefix = tags.length > 0 ? `${tags.join(" ")} ` : "";
      const dateShort = item.record.updatedAt.slice(0, 10);
      const meta = item.record.by ? `${dateShort} · ${item.record.by}` : dateShort;
      lines.push(`  ${label}\t${tagPrefix}${item.record.desc}\t(${meta})`);
    }
    sections.push(lines.join("\n"));
  }

  let output = sections.join("\n\n") + "\n";
  if (hasAuto) {
    output +=
      '\nTip: [auto] entries use hook-generated draft descriptions. Refine with `ctxbin branch set <key> --desc "<summary>"`.\n';
  }
  return output;
}

export function formatBranchDetail(
  item: { key: string; record: BranchRecord; pending: boolean }
): string {
  const lines = [
    `key: ${item.key}`,
    `status: ${item.record.status}${item.pending ? " (pending)" : ""}`,
    `desc: ${item.record.desc}`,
    `descSource: ${item.record.descSource}`,
    `createdAt: ${item.record.createdAt}`,
    `updatedAt: ${item.record.updatedAt}`,
  ];
  if (item.record.doneAt) lines.push(`doneAt: ${item.record.doneAt}`);
  if (item.record.by) lines.push(`by: ${item.record.by}`);
  return lines.join("\n") + "\n";
}
