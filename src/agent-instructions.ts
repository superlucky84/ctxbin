import fs from "node:fs/promises";
import path from "node:path";
import { fail } from "./errors";
import { atomicWriteUtf8 } from "./fs-ops";
import { SYNC_TARGETS, type SyncTarget } from "./install-format";

// Home-relative instruction file that each client loads in every session.
export const INSTRUCTION_FILES: Readonly<Record<SyncTarget, string[]>> = {
  claude: [".claude", "CLAUDE.md"],
  codex: [".codex", "AGENTS.md"],
  antigravity: [".gemini", "config", "AGENTS.md"],
};

const CODEX_OVERRIDE = [".codex", "AGENTS.override.md"];

export interface InstructionBlock {
  name: string;
  render: (by: string) => string;
}

export interface InstructionPlan {
  target: SyncTarget;
  name: string;
  path: string;
  action: "create" | "update" | "unchanged";
}

interface InstructionWrite {
  file: string;
  content: string;
  mode?: number;
}

export function renderInstructionBlock(block: InstructionBlock, by: string): string {
  return `<!-- ${block.name}:start -->\n${block.render(by).trim()}\n<!-- ${block.name}:end -->`;
}

function markerLines(content: string, marker: string): Array<{ start: number; end: number }> {
  const pattern = new RegExp(`^[ \\t]*<!-- ${marker} -->[ \\t]*(?=\\r?$)`, "gm");
  return [...content.matchAll(pattern)].map((match) => ({
    start: match.index!,
    end: match.index! + match[0].length,
  }));
}

/** Insert or refresh one managed block, leaving every byte outside its markers untouched. */
export function upsertInstructionBlock(content: string, name: string, block: string, file: string): string {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const text = block.replace(/\n/g, eol);
  const starts = markerLines(content, `${name}:start`);
  const ends = markerLines(content, `${name}:end`);

  if (starts.length === 0 && ends.length === 0) {
    if (!content.replace(/^\uFEFF/, "").trim()) return content + text + eol;
    return content + (content.endsWith("\n") ? "" : eol) + eol + text + eol;
  }
  if (starts.length !== 1 || ends.length !== 1 || ends[0].start < starts[0].end) {
    return fail(
      "INVALID_INPUT",
      `malformed ${name} markers in ${file}; repair or remove them, or rerun with --no-instructions`
    );
  }
  return content.slice(0, starts[0].start) + text + content.slice(ends[0].end);
}

async function realpathOrNull(file: string): Promise<string | null> {
  try {
    return await fs.realpath(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function readInstructionFile(file: string): Promise<{ real: string; content: string; mode?: number }> {
  const real = await realpathOrNull(file);
  if (!real) {
    const dangling = await fs.lstat(file).then(() => true, () => false);
    if (dangling) return fail("INVALID_PATH", `instruction file is a dangling symlink: ${file}`);
    return { real: file, content: "" };
  }
  const stat = await fs.stat(real);
  if (!stat.isFile()) return fail("INVALID_PATH", `instruction path is not a regular file: ${file}`);
  try {
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await fs.readFile(real));
    return { real, content, mode: stat.mode & 0o777 };
  } catch (err) {
    if (err instanceof TypeError) return fail("INVALID_INPUT", `instruction file is not valid UTF-8: ${file}`);
    throw err;
  }
}

/** Resolve every instruction edit up front so a bad file aborts before anything is written. */
export async function planInstructions(
  blocks: InstructionBlock[],
  targets: SyncTarget[],
  home: string
): Promise<{ plans: InstructionPlan[]; writes: InstructionWrite[]; warnings: string[] }> {
  const plans: InstructionPlan[] = [];
  const writes = new Map<string, InstructionWrite>();
  const warnings: string[] = [];
  if (blocks.length === 0) return { plans, writes: [], warnings };

  // Clients may share one file through symlinks. Name all of them in --by so the
  // block does not depend on which client was installed last.
  const allTargets = Object.keys(SYNC_TARGETS) as SyncTarget[];
  const realPaths = new Map<SyncTarget, string>();
  for (const target of allTargets) {
    const file = path.join(home, ...INSTRUCTION_FILES[target]);
    realPaths.set(target, (await realpathOrNull(file).catch(() => null)) ?? file);
  }

  for (const target of targets) {
    const file = path.join(home, ...INSTRUCTION_FILES[target]);
    const { real, content: original, mode } = await readInstructionFile(file);
    const sharers = allTargets.filter((other) => realPaths.get(other) === realPaths.get(target));
    const by = sharers.length > 1 ? `<${sharers.join("|")}>` : target;

    for (const block of blocks) {
      const current = writes.get(real)?.content ?? original;
      const next = upsertInstructionBlock(current, block.name, renderInstructionBlock(block, by), file);
      const action = next === current ? "unchanged" : mode === undefined ? "create" : "update";
      if (action !== "unchanged") writes.set(real, { file: real, content: next, mode });
      plans.push({ target, name: block.name, path: file, action });
    }

    if (target === "codex") {
      const override = path.join(home, ...CODEX_OVERRIDE);
      const text = await fs.readFile(override, "utf8").catch(() => "");
      if (text.trim()) warnings.push(`Codex ignores ${file} while ${override} exists`);
    }
  }
  return { plans, writes: [...writes.values()], warnings };
}

export async function writeInstructions(writes: InstructionWrite[]): Promise<void> {
  for (const write of writes) {
    await fs.mkdir(path.dirname(write.file), { recursive: true });
    await atomicWriteUtf8(write.file, write.content, write.mode);
  }
}
