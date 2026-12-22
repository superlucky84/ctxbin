import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fail } from "./errors";

const execFileAsync = promisify(execFile);

export interface GitContext {
  root: string;
  gitDir: string;
  gitCommonDir: string;
  project: string;
  branch: string;
  detached: boolean;
}

async function git(args: string[], cwd?: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", args, { encoding: "utf8", cwd });
    return stdout.trim();
  } catch {
    return fail("NOT_IN_GIT", "not inside a git repository");
  }
}

export async function runGitOptional(args: string[], cwd?: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", args, { encoding: "utf8", cwd });
    return stdout.trim();
  } catch {
    return null;
  }
}

async function getPackageJsonName(root: string): Promise<string | null> {
  try {
    const content = await readFile(path.join(root, "package.json"), "utf8");
    const pkg = JSON.parse(content);
    return typeof pkg.name === "string" && pkg.name.trim() ? pkg.name.trim() : null;
  } catch {
    return null;
  }
}

export async function getGitContext(
  cwd?: string,
  options?: { quiet?: boolean }
): Promise<GitContext> {
  const effectiveCwd = cwd ?? process.cwd();
  const root = await git(["rev-parse", "--show-toplevel"], effectiveCwd);
  const branch = await git(["rev-parse", "--abbrev-ref", "HEAD"], effectiveCwd);
  const rawGitDir = await git(["rev-parse", "--git-dir"], effectiveCwd);
  const rawCommonDir = (await runGitOptional(["rev-parse", "--git-common-dir"], effectiveCwd)) ?? rawGitDir;
  const folderName = path.basename(root);

  if (!folderName || !branch) {
    return fail("NOT_IN_GIT", "unable to infer ctx key from git repository");
  }

  const pkgName = await getPackageJsonName(root);
  let project = folderName;
  if (pkgName) {
    if (pkgName !== folderName && !options?.quiet) {
      process.stderr.write(
        `CTXBIN_WARN: package.json name "${pkgName}" differs from folder name "${folderName}". Using "${pkgName}".\n`
      );
    }
    project = pkgName;
  }

  return {
    root,
    gitDir: path.resolve(effectiveCwd, rawGitDir),
    gitCommonDir: path.resolve(effectiveCwd, rawCommonDir),
    project,
    branch,
    detached: branch === "HEAD",
  };
}

export async function tryGetGitContext(
  cwd?: string,
  options?: { quiet?: boolean }
): Promise<GitContext | null> {
  try {
    return await getGitContext(cwd, options);
  } catch {
    return null;
  }
}

export async function inferCtxKey(cwd?: string): Promise<string> {
  const ctx = await getGitContext(cwd);
  return `${ctx.project}/${ctx.branch}`;
}

export async function inferBranchKey(cwd?: string): Promise<string> {
  const ctx = await getGitContext(cwd);
  if (ctx.detached) {
    return fail("INVALID_INPUT", "cannot infer branch key on detached HEAD; pass an explicit <project>/<branch> key");
  }
  return `${ctx.project}/${ctx.branch}`;
}

async function canonicalExistingOrParent(targetPath: string): Promise<string> {
  const { realpath, lstat } = await import("node:fs/promises");
  const resolved = path.resolve(targetPath);
  let cursor = resolved;
  const tail: string[] = [];
  while (true) {
    try {
      await lstat(cursor);
      return path.join(await realpath(cursor), ...tail);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        return resolved;
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) return resolved;
      tail.unshift(path.basename(cursor));
      cursor = parent;
    }
  }
}

function isWithinDir(target: string, base: string): boolean {
  const rel = path.relative(base, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export async function getGitHooksDir(cwd?: string): Promise<string> {
  const effectiveCwd = cwd ?? process.cwd();
  const ctx = await getGitContext(effectiveCwd, { quiet: true });
  const raw = await git(["rev-parse", "--git-path", "hooks"], effectiveCwd);
  let hooksDir = path.resolve(effectiveCwd, raw);

  // Husky v9 sets core.hooksPath to ".husky/_", where files are auto-generated shims that
  // source "h" and exit before any appended code. User hooks belong in the parent ".husky/".
  if (path.basename(hooksDir) === "_" && path.basename(path.dirname(hooksDir)) === ".husky") {
    hooksDir = path.dirname(hooksDir);
  }

  const [canonHooks, canonRoot, canonGitDir, canonCommonDir] = await Promise.all([
    canonicalExistingOrParent(hooksDir),
    canonicalExistingOrParent(ctx.root),
    canonicalExistingOrParent(ctx.gitDir),
    canonicalExistingOrParent(ctx.gitCommonDir),
  ]);

  if (
    !isWithinDir(canonHooks, canonRoot) &&
    !isWithinDir(canonHooks, canonGitDir) &&
    !isWithinDir(canonHooks, canonCommonDir)
  ) {
    return fail(
      "INVALID_PATH",
      `core.hooksPath (${hooksDir}) points outside this repository; refusing to modify external or global hooks`
    );
  }

  return hooksDir;
}
