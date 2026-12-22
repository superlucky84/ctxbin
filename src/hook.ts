import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { randomBytes } from "node:crypto";
import { fail } from "./errors";
import { safeChmod } from "./chmod";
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
const SUPPORTED_SHELLS = new Set(["sh", "bash", "dash", "zsh", "ash", "ksh"]);

function posixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function isEphemeralLauncherPath(filePath: string): boolean {
  return /(?:^|[\\/])(?:_npx|dlx(?:-[^\\/]+)?|pnpm[\\/]dlx|yarn[\\/]dlx)(?:[\\/]|$)/i.test(filePath);
}

export function isSupportedShellShebang(firstLine: string): boolean {
  const trimmed = firstLine.trim();
  if (!trimmed.startsWith("#!")) return true;
  const body = trimmed.slice(2).trim();
  if (!body) return false;
  const tokens = body.split(/\s+/);
  const interpreter = path.basename(tokens[0]);
  if (interpreter === "env") {
    // Skip env flags (e.g. -S) and variable assignments (FOO=bar)
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.startsWith("-") || tok.includes("=")) continue;
      return SUPPORTED_SHELLS.has(path.basename(tok));
    }
    return false;
  }
  return SUPPORTED_SHELLS.has(interpreter);
}

export function buildHookBlock(hook: HookName, cliPath?: string, nodePath?: string): string {
  const effectiveNode = nodePath ?? process.execPath;
  const resolvedCli = cliPath ? path.resolve(cliPath) : undefined;
  const ephemeral = resolvedCli ? isEphemeralLauncherPath(resolvedCli) : false;
  // Redirect stdin from /dev/null so pre-push hooks do not consume refs piped by Git.
  const redir = "</dev/null >/dev/null 2>&1 || true";

  const lines = [HOOK_BLOCK_START];
  if (resolvedCli && !ephemeral) {
    lines.push(`if [ -x ${posixSingleQuote(effectiveNode)} ] && [ -f ${posixSingleQuote(resolvedCli)} ]; then`);
    lines.push(
      `  ${posixSingleQuote(effectiveNode)} ${posixSingleQuote(resolvedCli)} hook run ${hook} ${redir}`
    );
    lines.push(`elif [ -f ${posixSingleQuote(resolvedCli)} ] && command -v node >/dev/null 2>&1; then`);
    lines.push(`  node ${posixSingleQuote(resolvedCli)} hook run ${hook} ${redir}`);
    lines.push(`elif command -v ctxbin >/dev/null 2>&1; then`);
    lines.push(`  ctxbin hook run ${hook} ${redir}`);
    lines.push(`fi`);
  } else {
    lines.push(`if command -v ctxbin >/dev/null 2>&1; then`);
    lines.push(`  ctxbin hook run ${hook} ${redir}`);
    if (resolvedCli) {
      lines.push(`elif [ -x ${posixSingleQuote(effectiveNode)} ] && [ -f ${posixSingleQuote(resolvedCli)} ]; then`);
      lines.push(
        `  ${posixSingleQuote(effectiveNode)} ${posixSingleQuote(resolvedCli)} hook run ${hook} ${redir}`
      );
      lines.push(`elif [ -f ${posixSingleQuote(resolvedCli)} ] && command -v node >/dev/null 2>&1; then`);
      lines.push(`  node ${posixSingleQuote(resolvedCli)} hook run ${hook} ${redir}`);
    }
    lines.push(`fi`);
  }
  lines.push(HOOK_BLOCK_END);
  return lines.join("\n");
}

function upsertManagedBlock(
  existing: string | null,
  block: string,
  hookPath: string
): { content: string; changed: boolean } {
  if (existing === null || !existing.trim()) {
    const content = `#!/bin/sh\n\n${block}\n`;
    return { content, changed: existing !== content };
  }

  const newline = existing.includes("\r\n") ? "\r\n" : "\n";
  const firstLineEnd = existing.indexOf(newline);
  const firstLine = firstLineEnd === -1 ? existing : existing.slice(0, firstLineEnd);

  if (firstLine.trim().startsWith("#!") && !isSupportedShellShebang(firstLine)) {
    return fail(
      "INVALID_INPUT",
      `refusing to modify non-shell hook (${firstLine.trim()}): ${hookPath}`
    );
  }

  const normalizedBlock = newline === "\r\n" ? block.replace(/\n/g, "\r\n") : block;
  const pattern = new RegExp(
    `${escapeRegExp(HOOK_BLOCK_START)}[\\s\\S]*?${escapeRegExp(HOOK_BLOCK_END)}`,
    "m"
  );
  if (pattern.test(existing)) {
    // Use callback replacer so `$` sequences in file paths are inserted literally.
    const replaced = existing.replace(pattern, () => normalizedBlock);
    return { content: replaced, changed: replaced !== existing };
  }

  // Insert right after the shebang (or at top for shebang-less hooks such as Husky v9) so
  // user commands run last, preserving their exit status and running even if they `exit 0`.
  if (firstLine.trim().startsWith("#!")) {
    const rest = firstLineEnd === -1 ? "" : existing.slice(firstLineEnd + newline.length);
    const trimmedRest = rest.replace(/^(?:\r?\n)+/, "");
    const suffix = trimmedRest
      ? `${newline}${newline}${trimmedRest.endsWith(newline) ? trimmedRest : trimmedRest + newline}`
      : newline;
    const content = `${firstLine}${newline}${normalizedBlock}${suffix}`;
    return { content, changed: content !== existing };
  }

  const trimmedExisting = existing.replace(/^(?:\r?\n)+/, "");
  const body = trimmedExisting.endsWith(newline) ? trimmedExisting : trimmedExisting + newline;
  const content = `${normalizedBlock}${newline}${newline}${body}`;
  return { content, changed: content !== existing };
}

function removeManagedBlock(existing: string): { content: string | null; changed: boolean } {
  const newline = existing.includes("\r\n") ? "\r\n" : "\n";
  const pattern = new RegExp(
    `(?:^|\\r?\\n)${escapeRegExp(HOOK_BLOCK_START)}[\\s\\S]*?${escapeRegExp(HOOK_BLOCK_END)}(?:\\r?\\n)*`,
    "m"
  );
  if (!pattern.test(existing)) {
    return { content: existing, changed: false };
  }
  const stripped = existing
    .replace(pattern, (match) => (match.startsWith("\r") || match.startsWith("\n") ? newline : ""))
    .replace(/(?:\r?\n){3,}/g, `${newline}${newline}`)
    .trim();
  if (!stripped || /^#!\s*\/[^\r\n]*$/.test(stripped)) {
    return { content: null, changed: true };
  }
  return { content: stripped + newline, changed: true };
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

async function atomicWriteHookFile(filePath: string, content: string, mode: number): Promise<void> {
  const tmp = `${filePath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await fs.writeFile(tmp, content, { encoding: "utf8", mode });
    await safeChmod(tmp, mode);
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

export async function installHooks(opts: HookManageOptions = {}): Promise<HookManageAction[]> {
  const hooksDir = await getGitHooksDir(opts.cwd);
  const plans: Array<{
    action: HookManageAction["action"];
    hook: HookName;
    path: string;
    content: string;
    changed: boolean;
    mode: number;
  }> = [];

  // Phase 1: Preflight validate every hook destination before any write.
  for (const hook of HOOK_NAMES) {
    const hookPath = path.join(hooksDir, hook);
    const stat = await lstatOrNull(hookPath);
    if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
      return fail("INVALID_PATH", `refusing unexpected hook destination or symlink: ${hookPath}`);
    }

    const existing = stat ? await fs.readFile(hookPath, "utf8") : null;
    const block = buildHookBlock(hook, opts.cliPath, opts.nodePath);
    const { content, changed } = upsertManagedBlock(existing, block, hookPath);

    const action: HookManageAction["action"] =
      existing === null ? "create" : changed ? "update" : "unchanged";
    const mode = stat ? (stat.mode & 0o777) | 0o111 : 0o755;
    plans.push({ action, hook, path: hookPath, content, changed, mode });
  }

  // Phase 2: Apply writes only after all preflight checks pass.
  if (!opts.dryRun) {
    const needsWrite = plans.some((p) => p.changed);
    if (needsWrite) {
      await fs.mkdir(hooksDir, { recursive: true });
    }
    for (const plan of plans) {
      if (!plan.changed) continue;
      await atomicWriteHookFile(plan.path, plan.content, plan.mode);
    }
  }

  return plans.map(({ action, hook, path: hookPath }) => ({ action, hook, path: hookPath }));
}

export async function uninstallHooks(opts: Pick<HookManageOptions, "cwd" | "dryRun"> = {}): Promise<HookManageAction[]> {
  const hooksDir = await getGitHooksDir(opts.cwd);
  const plans: Array<{
    action: HookManageAction["action"];
    hook: HookName;
    path: string;
    content: string | null;
    changed: boolean;
    mode: number;
  }> = [];

  // Phase 1: Preflight validate every hook destination before any write/delete.
  for (const hook of HOOK_NAMES) {
    const hookPath = path.join(hooksDir, hook);
    const stat = await lstatOrNull(hookPath);
    if (!stat) {
      plans.push({ action: "unchanged", hook, path: hookPath, content: null, changed: false, mode: 0o755 });
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return fail("INVALID_PATH", `refusing unexpected hook destination or symlink: ${hookPath}`);
    }

    const existing = await fs.readFile(hookPath, "utf8");
    const { content, changed } = removeManagedBlock(existing);
    if (!changed) {
      plans.push({ action: "unchanged", hook, path: hookPath, content: existing, changed: false, mode: stat.mode & 0o777 });
      continue;
    }

    plans.push({
      action: content === null ? "delete" : "update",
      hook,
      path: hookPath,
      content,
      changed: true,
      mode: stat.mode & 0o777,
    });
  }

  // Phase 2: Apply updates/deletions.
  if (!opts.dryRun) {
    for (const plan of plans) {
      if (!plan.changed) continue;
      if (plan.content === null) {
        await fs.unlink(plan.path);
      } else {
        await atomicWriteHookFile(plan.path, plan.content, plan.mode);
      }
    }
  }

  return plans.map(({ action, hook, path: hookPath }) => ({ action, hook, path: hookPath }));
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
    ["-c", "core.quotePath=false", "diff-tree", "--no-commit-id", "--name-only", "-r", "--root", "HEAD"],
    cwd
  );
  if (!diffOut) return [];
  return diffOut
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

async function isMergeCommitHead(cwd: string): Promise<boolean> {
  const line = await runGitOptional(["rev-list", "--parents", "-n", "1", "HEAD"], cwd);
  if (!line) return false;
  // Format: "<commit> <parent1> [<parent2> ...]"; > 2 tokens means 2+ parents (merge commit).
  return line.trim().split(/\s+/).length > 2;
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
      const extraCount = files.length - 1;
      text = `${text} (${files[0]} +${extraCount} ${extraCount === 1 ? "file" : "files"})`;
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
  const markers = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD"];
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
  // Git removes MERGE_HEAD before post-commit runs, so inspect HEAD parents directly.
  if (await isMergeCommitHead(ctx.root)) {
    return { action: "skipped", reason: "merge-commit" };
  }

  const key = `${ctx.project}/${ctx.branch}`;
  const initFlag = await runGitOptional(
    ["config", "--local", "--get", `branch.${ctx.branch}.ctxbin-init`],
    ctx.root
  );
  // Key-qualified flag ensures `git branch -m` re-tracks the renamed branch under its new key.
  if (initFlag === `synced:${key}` || initFlag === `pending:${key}`) {
    return { action: "skipped", reason: "already-initialized" };
  }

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
  await runGitOptional(["config", "--local", `branch.${ctx.branch}.ctxbin-init`, `pending:${key}`], ctx.root);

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
