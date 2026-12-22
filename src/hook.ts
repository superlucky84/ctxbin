import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fail } from "./errors";
import { loadConfig } from "./config";
import { createStore, type Store } from "./store";
import { getGitHooksDir, runGitOptional, tryGetGitContext } from "./git";
import {
  AUTO_BRANCH_DESC_MAX_LENGTH,
  flushPendingBranches,
  normalizeBranchDesc,
  readPendingBranches,
  writePendingBranch,
  type BranchDescSource,
  type BranchRecord,
  type FlushResult,
} from "./branch";

export const HOOK_BLOCK_START = "# >>> ctxbin-hook start (v1)";
export const HOOK_BLOCK_END = "# <<< ctxbin-hook end";
export const DEFAULT_PROTECTED_BRANCHES = ["main", "master", "develop"];
export const HOOK_POST_COMMIT_TIMEOUT_MS = 2000;
export const HOOK_PRE_PUSH_TIMEOUT_MS = 3000;

export type HookName = "post-commit" | "pre-push";

export interface HookManageOptions {
  cwd?: string;
  dryRun?: boolean;
  cliPath?: string;
  nodePath?: string;
}

export interface HookManageAction {
  action: "create" | "update" | "delete" | "unchanged";
  hook: HookName;
  path: string;
}

export interface PostCommitHookResult {
  action: "synced" | "pending" | "skipped";
  reason?: string;
  key?: string;
  record?: BranchRecord;
}

const HOOK_NAMES: HookName[] = ["post-commit", "pre-push"];

function posixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function buildHookBlock(hook: HookName, cliPath?: string, nodePath?: string): string {
  const effectiveNode = nodePath ?? process.execPath;
  const resolvedCli = cliPath ? path.resolve(cliPath) : undefined;
  const isEphemeralNpx = resolvedCli ? /[\\/]_npx[\\/]/.test(resolvedCli) : false;

  const lines = [HOOK_BLOCK_START];
  if (resolvedCli && !isEphemeralNpx) {
    lines.push(`if [ -f ${posixSingleQuote(resolvedCli)} ]; then`);
    lines.push(
      `  ${posixSingleQuote(effectiveNode)} ${posixSingleQuote(resolvedCli)} hook run ${hook} >/dev/null 2>&1 || true`
    );
    lines.push(`elif command -v ctxbin >/dev/null 2>&1; then`);
    lines.push(`  ctxbin hook run ${hook} >/dev/null 2>&1 || true`);
    lines.push(`fi`);
  } else {
    lines.push(`if command -v ctxbin >/dev/null 2>&1; then`);
    lines.push(`  ctxbin hook run ${hook} >/dev/null 2>&1 || true`);
    if (resolvedCli) {
      lines.push(`elif [ -f ${posixSingleQuote(resolvedCli)} ]; then`);
      lines.push(
        `  ${posixSingleQuote(effectiveNode)} ${posixSingleQuote(resolvedCli)} hook run ${hook} >/dev/null 2>&1 || true`
      );
    }
    lines.push(`fi`);
  }
  lines.push(HOOK_BLOCK_END);
  return lines.join("\n");
}

function upsertManagedBlock(existing: string | null, block: string): { content: string; changed: boolean } {
  if (existing === null) {
    return { content: `#!/bin/sh\n\n${block}\n`, changed: true };
  }

  const pattern = new RegExp(
    `${escapeRegExp(HOOK_BLOCK_START)}[\\s\\S]*?${escapeRegExp(HOOK_BLOCK_END)}`,
    "m"
  );
  if (pattern.test(existing)) {
    const replaced = existing.replace(pattern, block);
    return { content: replaced, changed: replaced !== existing };
  }

  const sep = existing.endsWith("\n") ? "\n" : "\n\n";
  return { content: `${existing}${sep}${block}\n`, changed: true };
}

function removeManagedBlock(existing: string): { content: string | null; changed: boolean } {
  const pattern = new RegExp(
    `\\n?${escapeRegExp(HOOK_BLOCK_START)}[\\s\\S]*?${escapeRegExp(HOOK_BLOCK_END)}\\n?`,
    "m"
  );
  if (!pattern.test(existing)) {
    return { content: existing, changed: false };
  }
  const stripped = existing.replace(pattern, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!stripped || /^#!\/bin\/(sh|bash)\s*$/.test(stripped)) {
    return { content: null, changed: true };
  }
  return { content: stripped + "\n", changed: true };
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function lstatOrNull(filePath: string) {
  try {
    return await fs.lstat(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

export async function installHooks(opts: HookManageOptions = {}): Promise<HookManageAction[]> {
  const hooksDir = await getGitHooksDir(opts.cwd);
  const actions: HookManageAction[] = [];

  for (const hook of HOOK_NAMES) {
    const hookPath = path.join(hooksDir, hook);
    const stat = await lstatOrNull(hookPath);
    if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
      return fail("INVALID_PATH", `refusing unexpected hook destination or symlink: ${hookPath}`);
    }

    const existing = stat ? await fs.readFile(hookPath, "utf8") : null;
    const block = buildHookBlock(hook, opts.cliPath, opts.nodePath);
    const { content, changed } = upsertManagedBlock(existing, block);

    const action: HookManageAction["action"] =
      existing === null ? "create" : changed ? "update" : "unchanged";
    actions.push({ action, hook, path: hookPath });

    if (!opts.dryRun && changed) {
      await fs.mkdir(hooksDir, { recursive: true });
      const tmp = `${hookPath}.${process.pid}.${Date.now()}.tmp`;
      const mode = stat ? (stat.mode & 0o777) | 0o111 : 0o755;
      await fs.writeFile(tmp, content, { encoding: "utf8", mode });
      if (process.platform !== "win32") {
        await fs.chmod(tmp, mode);
      }
      await fs.rename(tmp, hookPath);
    }
  }

  return actions;
}

export async function uninstallHooks(opts: Pick<HookManageOptions, "cwd" | "dryRun"> = {}): Promise<HookManageAction[]> {
  const hooksDir = await getGitHooksDir(opts.cwd);
  const actions: HookManageAction[] = [];

  for (const hook of HOOK_NAMES) {
    const hookPath = path.join(hooksDir, hook);
    const stat = await lstatOrNull(hookPath);
    if (!stat) {
      actions.push({ action: "unchanged", hook, path: hookPath });
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return fail("INVALID_PATH", `refusing unexpected hook destination or symlink: ${hookPath}`);
    }

    const existing = await fs.readFile(hookPath, "utf8");
    const { content, changed } = removeManagedBlock(existing);
    if (!changed) {
      actions.push({ action: "unchanged", hook, path: hookPath });
      continue;
    }

    if (content === null) {
      actions.push({ action: "delete", hook, path: hookPath });
      if (!opts.dryRun) {
        await fs.unlink(hookPath);
      }
    } else {
      actions.push({ action: "update", hook, path: hookPath });
      if (!opts.dryRun) {
        const tmp = `${hookPath}.${process.pid}.${Date.now()}.tmp`;
        const mode = stat.mode & 0o777;
        await fs.writeFile(tmp, content, { encoding: "utf8", mode });
        await fs.rename(tmp, hookPath);
      }
    }
  }

  return actions;
}

export function isGenericCommitSubject(subject: string): boolean {
  const trimmed = subject.trim();
  if (trimmed.length < 10) return true;
  if (/^wip\b/i.test(trimmed)) return true;
  if (/^(fix|test|tests|update|temp|tmp|init|initial|chore|save|draft|misc|debug)\s*[:\-!]?\s*$/i.test(trimmed)) {
    return true;
  }
  return false;
}

async function getChangedFilesInHead(cwd: string): Promise<string[]> {
  const diffOut = await runGitOptional(
    ["diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "HEAD"],
    cwd
  );
  if (!diffOut) return [];
  return diffOut
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export async function buildHookDraftDescription(
  cwd: string,
  branch: string
): Promise<{ desc: string; descSource: BranchDescSource }> {
  const branchDesc = await runGitOptional(["config", "--get", `branch.${branch}.description`], cwd);
  if (branchDesc && branchDesc.trim()) {
    const firstLine = branchDesc.split(/\r?\n/).find((line) => line.trim()) ?? branchDesc;
    return {
      desc: normalizeBranchDesc(firstLine, { truncateTo: AUTO_BRANCH_DESC_MAX_LENGTH }),
      descSource: "manual",
    };
  }

  const subject = (await runGitOptional(["log", "-1", "--pretty=%s"], cwd))?.trim() ?? "";
  let text = subject || `Work on ${branch}`;

  if (isGenericCommitSubject(text)) {
    const files = await getChangedFilesInHead(cwd);
    if (files.length === 1) {
      text = `${text} (${files[0]})`;
    } else if (files.length > 1) {
      text = `${text} (${files[0]} +${files.length - 1} files)`;
    }
  }

  return {
    desc: normalizeBranchDesc(text, { truncateTo: AUTO_BRANCH_DESC_MAX_LENGTH }),
    descSource: "auto",
  };
}

function getProtectedBranches(): Set<string> {
  const envVal = process.env.CTXBIN_PROTECTED_BRANCHES;
  if (envVal && envVal.trim()) {
    return new Set(
      envVal
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    );
  }
  return new Set(DEFAULT_PROTECTED_BRANCHES);
}

async function isGitOperationInProgress(gitDir: string): Promise<boolean> {
  const markers = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD"];
  for (const marker of markers) {
    if (await lstatOrNull(path.join(gitDir, marker))) {
      return true;
    }
  }
  return false;
}

export interface RunHookOptions {
  cwd?: string;
  store?: Store;
  timeoutMs?: number;
  now?: Date;
}

export async function runPostCommitHook(opts: RunHookOptions = {}): Promise<PostCommitHookResult> {
  const ctx = await tryGetGitContext(opts.cwd, { quiet: true });
  if (!ctx) return { action: "skipped", reason: "not-in-git" };
  if (ctx.detached) return { action: "skipped", reason: "detached" };
  if (getProtectedBranches().has(ctx.branch)) {
    return { action: "skipped", reason: "protected" };
  }
  if (await isGitOperationInProgress(ctx.gitDir)) {
    return { action: "skipped", reason: "git-operation" };
  }

  const initFlag = await runGitOptional(
    ["config", "--local", "--get", `branch.${ctx.branch}.ctxbin-init`],
    ctx.root
  );
  if (initFlag === "synced" || initFlag === "pending") {
    return { action: "skipped", reason: "already-initialized" };
  }

  const key = `${ctx.project}/${ctx.branch}`;
  const { desc, descSource } = await buildHookDraftDescription(ctx.root, ctx.branch);
  const nowIso = (opts.now ?? new Date()).toISOString();
  const record: BranchRecord = {
    version: 1,
    status: "active",
    desc,
    descSource,
    createdAt: nowIso,
    updatedAt: nowIso,
    by: "git-hook",
  };

  await writePendingBranch(ctx.gitCommonDir, key, record, ctx.branch);
  await runGitOptional(["config", "--local", `branch.${ctx.branch}.ctxbin-init`, "pending"], ctx.root);

  try {
    let store = opts.store;
    if (!store) {
      const config = await loadConfig();
      store = createStore(config.url, config.token, {
        timeoutMs: opts.timeoutMs ?? HOOK_POST_COMMIT_TIMEOUT_MS,
      });
    }
    await flushPendingBranches(store, ctx.gitCommonDir, { cwd: ctx.root });
    return { action: "synced", key, record };
  } catch {
    // Sandbox or offline: keep local pending file and never block git commit.
    return { action: "pending", key, record };
  }
}

export async function runPrePushHook(opts: RunHookOptions = {}): Promise<FlushResult[]> {
  const ctx = await tryGetGitContext(opts.cwd, { quiet: true });
  if (!ctx) return [];

  const pending = await readPendingBranches(ctx.gitCommonDir);
  if (pending.length === 0) return [];

  try {
    let store = opts.store;
    if (!store) {
      const config = await loadConfig();
      store = createStore(config.url, config.token, {
        timeoutMs: opts.timeoutMs ?? HOOK_PRE_PUSH_TIMEOUT_MS,
      });
    }
    return await flushPendingBranches(store, ctx.gitCommonDir, { cwd: ctx.root });
  } catch {
    // Never block git push when offline or unconfigured.
    return [];
  }
}
