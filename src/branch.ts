import type { Store } from "./store";
import { fail } from "./errors";

export const BRANCH_HASH = "branch";
export const BRANCH_RECORD_VERSION = 1;
export const MAX_BRANCH_DESC_LENGTH = 500;

export type BranchStatus = "active" | "done";

export interface BranchRecord {
  version: 1;
  status: BranchStatus;
  desc: string;
  createdAt: string;
  updatedAt: string;
  doneAt?: string;
  by?: string;
}

export interface BranchListItem {
  key: string;
  project: string;
  branch: string;
  record: BranchRecord;
  hasCtx: boolean;
}

export function isBranchStatus(value: unknown): value is BranchStatus {
  return value === "active" || value === "done";
}

export function normalizeActor(raw?: string): string | undefined {
  if (raw === undefined) return undefined;
  const cleaned = raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  return cleaned || undefined;
}

export function normalizeBranchDesc(raw: string): string {
  const collapsed = raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return fail("INVALID_INPUT", "branch description (--desc) must not be empty");
  }
  if (Array.from(collapsed).length > MAX_BRANCH_DESC_LENGTH) {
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
  if (findProjectSeparatorIndex(trimmed) === -1) {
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
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };
  if (obj.doneAt) record.doneAt = obj.doneAt;
  const cleanedBy = normalizeActor(obj.by as string | undefined);
  if (cleanedBy) record.by = cleanedBy;
  return record;
}

export interface SetBranchOptions {
  desc: string;
  status?: BranchStatus;
  by?: string;
  now?: Date;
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
  }

  const cleanedBy = normalizeActor(opts.by);
  const status: BranchStatus = opts.status ?? existing?.status ?? "active";

  const record: BranchRecord = {
    version: 1,
    status,
    desc,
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
  return record;
}

export interface MarkBranchDoneOptions {
  desc?: string;
  by?: string;
  now?: Date;
}

export async function markBranchDone(
  store: Store,
  key: string,
  opts: MarkBranchDoneOptions = {}
): Promise<BranchRecord> {
  const validKey = validateBranchKey(key);
  const nowIso = (opts.now ?? new Date()).toISOString();
  const cleanedBy = normalizeActor(opts.by);

  const rawExisting = await store.get(BRANCH_HASH, validKey);
  const existing = rawExisting !== null ? parseBranchRecord(rawExisting, validKey) : null;

  if (!existing && opts.desc === undefined) {
    return fail(
      "NOT_FOUND",
      `no branch record for branch:${validKey}; pass --desc "<summary>" to mark it done`
    );
  }

  const desc = opts.desc !== undefined ? normalizeBranchDesc(opts.desc) : existing!.desc;

  const record: BranchRecord = {
    version: 1,
    status: "done",
    desc,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
    doneAt: existing?.status === "done" && existing.doneAt ? existing.doneAt : nowIso,
  };

  const actor = cleanedBy ?? existing?.by;
  if (actor) {
    record.by = actor;
  }

  await store.set(BRANCH_HASH, validKey, serializeBranchRecord(record));
  return record;
}

export async function loadBranch(
  store: Store,
  key: string
): Promise<{ key: string; record: BranchRecord }> {
  const validKey = validateBranchKey(key);
  const raw = await store.get(BRANCH_HASH, validKey);
  if (raw === null) {
    return fail("NOT_FOUND", `no value for ${BRANCH_HASH}:${validKey}`);
  }
  return { key: validKey, record: parseBranchRecord(raw, validKey) };
}

export interface ListBranchesOptions {
  project?: string;
  all?: boolean;
  status?: BranchStatus;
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

  const [branchEntries, ctxKeys] = await Promise.all([
    store.list(BRANCH_HASH),
    fetchCtxKeysBestEffort(store, opts.onWarning),
  ]);

  let items: BranchListItem[] = [];
  for (const { field, value } of branchEntries) {
    try {
      const record = parseBranchRecord(value, field);
      const { project, branch } = splitBranchKey(field);
      items.push({
        key: field,
        project,
        branch,
        record,
        hasCtx: ctxKeys.has(field),
      });
    } catch {
      opts.onWarning?.(`skipping malformed branch entry: ${field}`);
    }
  }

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
  opts?: { withCtx?: boolean }
): Promise<void> {
  const validKey = validateBranchKey(key);
  await store.delete(BRANCH_HASH, validKey);
  if (opts?.withCtx) {
    await store.delete("ctx", validKey);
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
  for (const group of groups) {
    const groupItems = items.filter((item) => item.record.status === group.status);
    if (groupItems.length === 0) continue;

    const lines = [group.heading];
    for (const item of groupItems) {
      const label = showProject ? item.key : item.branch;
      const ctxTag = item.hasCtx ? "[ctx] " : "";
      const dateShort = item.record.updatedAt.slice(0, 10);
      const meta = item.record.by ? `${dateShort} · ${item.record.by}` : dateShort;
      lines.push(`  ${label}\t${ctxTag}${item.record.desc}\t(${meta})`);
    }
    sections.push(lines.join("\n"));
  }

  return sections.join("\n\n") + "\n";
}

export function formatBranchDetail(item: { key: string; record: BranchRecord }): string {
  const lines = [
    `key: ${item.key}`,
    `status: ${item.record.status}`,
    `desc: ${item.record.desc}`,
    `createdAt: ${item.record.createdAt}`,
    `updatedAt: ${item.record.updatedAt}`,
  ];
  if (item.record.doneAt) lines.push(`doneAt: ${item.record.doneAt}`);
  if (item.record.by) lines.push(`by: ${item.record.by}`);
  return lines.join("\n") + "\n";
}
