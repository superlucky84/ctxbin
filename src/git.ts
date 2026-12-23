import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fail } from "./errors";

const execFileAsync = promisify(execFile);

// Shared branches that a working branch may track or start from. `HEAD` covers `origin/HEAD`.
const SHARED_BRANCHES = new Set(["main", "master", "develop", "HEAD"]);

// Untranslated reflog message Git writes when a push from this clone moves a remote-tracking ref.
const PUSH_REFLOG = "update by push";

export interface GitContext {
  root: string;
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

/**
 * Name the current branch has on the remote. Cloud agents often work on a placeholder local
 * branch and push it as `HEAD:<name>`. Falls back to the local name unless a push from this
 * clone shows another one, because an upstream alone proves nothing: `git checkout -b topic
 * origin/parent` also sets it, and using it would overwrite the parent's record.
 */
async function pushedBranchName({ root, branch }: GitContext): Promise<string> {
  const lines = async (...args: string[]) =>
    (await git(args, root).catch(() => "")).split("\n").filter(Boolean);
  const pushedHere = async (ref: string) =>
    (await lines("log", "-g", "--format=%gs", ref, "--")).includes(PUSH_REFLOG);
  // A name that is also another local branch belongs to that branch, not this one.
  const claimable = async (name: string) =>
    !SHARED_BRANCHES.has(name) &&
    (await lines("rev-parse", "--verify", "--quiet", `refs/heads/${name}`)).length === 0;

  for (const ref of await lines("for-each-ref", "--format=%(refname)", `refs/remotes/*/${branch}`)) {
    if (await pushedHere(ref)) return branch;
  }

  // Read from config: single-branch clones have no tracking ref for the pushed branch.
  const [remote] = await lines("config", `branch.${branch}.remote`);
  const [merge] = await lines("config", `branch.${branch}.merge`);
  if (remote && remote !== "." && merge?.startsWith("refs/heads/")) {
    const upstream = merge.slice("refs/heads/".length);
    if (upstream === branch && !SHARED_BRANCHES.has(branch)) return branch;
    if (upstream !== branch && (await claimable(upstream))) {
      const [ref] = await lines("for-each-ref", "--format=%(refname)", `refs/remotes/${remote}/${upstream}`);
      if (!ref || (await pushedHere(ref))) return upstream;
    }
  }

  // No usable upstream: look for the one remote branch this clone just moved to HEAD. A tip
  // committed on this branch can only be there because it was pushed. That still holds when a
  // sandbox blocks `git push` from writing the tracking ref and a later fetch creates it.
  const [lastMove] = await lines("log", "-g", "-1", "--format=%gs", `refs/heads/${branch}`, "--");
  const committedHere = lastMove?.startsWith("commit") ?? false;
  const pushed = new Set<string>();
  for (const line of await lines(
    "for-each-ref", "--points-at", "HEAD", "--format=%(refname) %(refname:lstrip=3)", "refs/remotes"
  )) {
    const [ref, name] = line.split(" ");
    if (SHARED_BRANCHES.has(name)) return branch;
    if ((await claimable(name)) && (committedHere || (await pushedHere(ref)))) pushed.add(name);
  }
  return pushed.size === 1 ? [...pushed][0] : branch;
}

export async function branchKeyFor(ctx: GitContext): Promise<string> {
  if (ctx.detached) {
    return fail("INVALID_INPUT", "cannot infer branch key on detached HEAD; pass an explicit <project>/<branch> key");
  }
  return `${ctx.project}/${await pushedBranchName(ctx)}`;
}

export async function inferBranchKey(cwd?: string): Promise<string> {
  return branchKeyFor(await getGitContext(cwd));
}
