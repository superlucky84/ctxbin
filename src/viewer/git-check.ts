import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fail } from "../errors";

const execFileAsync = promisify(execFile);

export const GIT_CHECK_TIMEOUT_MS = 10_000;
const GIT_CHECK_MAX_BUFFER = 2 * 1024 * 1024;
const MAX_ERROR_DETAIL_CHARS = 300;

export function sanitizeGitError(raw: string): string {
  const redacted = raw
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@'"]+)@/g, "$1***@")
    .replace(/\s+/g, " ")
    .trim();
  if (redacted.length <= MAX_ERROR_DETAIL_CHARS) return redacted;
  return redacted.slice(0, MAX_ERROR_DETAIL_CHARS - 3) + "...";
}

export function parseLsRemoteHeads(stdout: string): string[] {
  const branches = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const tabIdx = line.indexOf("\t");
    if (tabIdx === -1) continue;
    const ref = line.slice(tabIdx + 1).trim();
    if (ref.startsWith("refs/heads/")) {
      const name = ref.slice("refs/heads/".length);
      if (name) branches.add(name);
    }
  }
  return Array.from(branches).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export async function listOriginBranches(
  repoRoot: string,
  timeoutMs = GIT_CHECK_TIMEOUT_MS
): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync("git", ["ls-remote", "--heads", "origin"], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: GIT_CHECK_MAX_BUFFER,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "never",
        SSH_ASKPASS_REQUIRE: "never",
        GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || "ssh -o BatchMode=yes",
      },
    });
    return parseLsRemoteHeads(stdout);
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { killed?: boolean; stderr?: string };
    if (e?.killed && e?.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      return fail("NETWORK", `git ls-remote timed out after ${timeoutMs}ms`);
    }
    const detail = sanitizeGitError(e?.stderr || e?.message || String(err));
    return fail("NETWORK", `git ls-remote origin failed: ${detail}`);
  }
}
