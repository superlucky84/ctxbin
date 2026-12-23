import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { planInstructions, renderInstructionBlock, writeInstructions, type InstructionBlock } from "./agent-instructions";
import { fail } from "./errors";
import { atomicWriteUtf8 } from "./fs-ops";
import { isSyncTarget, validateInstallName, SYNC_TARGETS, type SyncTarget } from "./install-format";
import { canonicalDirectory } from "./sync-files";

export const BUNDLED_SKILL_NAME = "ctxbin";
export const BUNDLED_MANIFEST = ".ctxbin-bundled.json";
const SYNC_MANIFEST = ".ctxbin-sync.json";

export const BUNDLED_EXTENSIONS = {
  branch: "ctxbin-branch",
} as const;

export type BundledExtension = keyof typeof BUNDLED_EXTENSIONS;

// Always-loaded reminder per extension. Clients read skill bodies only after a skill is
// invoked, so rules triggered by the agent's own actions need a line outside the skill.
const EXTENSION_INSTRUCTIONS: Readonly<Record<BundledExtension, (by: string) => string>> = {
  branch: (by) =>
    `After your first successful \`git push\` of a session to a working branch (not main/master/develop), run \`npx ctxbin branch set --desc "<one-line summary>" --by ${by}\` once. It needs network access; see the \`ctxbin-branch\` skill for details.`,
};

function instructionBlock(ext: BundledExtension): InstructionBlock {
  return { name: BUNDLED_EXTENSIONS[ext], render: EXTENSION_INSTRUCTIONS[ext] };
}

/** Block to paste by hand when the installer does not edit instruction files. */
export function extensionInstructions(ext: BundledExtension, by: string): string {
  return renderInstructionBlock(instructionBlock(ext), by);
}

export const AGENTS_TARGET_ERROR = "agents install --target must be claude, codex, antigravity, or all";

export interface BundledSkillEntry {
  name: string;
  content: string;
}

export interface AgentsInstallOptions {
  skillContent: string;
  extraSkills?: BundledSkillEntry[];
  /** Extensions whose reminder is added to each client's global instruction file. */
  instructions?: BundledExtension[];
  target?: SyncTarget | "all";
  home?: string;
  cwd?: string;
  local?: boolean;
  skillsDir?: string;
  dryRun?: boolean;
  force?: boolean;
  onWarning?: (message: string) => void;
}

export interface AgentsInstallAction {
  /** `update` applies to instructions only: a managed block changed inside an existing file. */
  action: "create" | "replace" | "replace-unmanaged" | "update" | "unchanged";
  target: SyncTarget;
  resource: "skill" | "instructions";
  name: string;
  path: string;
}

interface BundledManifestData {
  version: 1;
  items: Record<string, { sha256: string; installedAt: string }>;
}

const LOCAL_SKILL_DIRS: Readonly<Record<SyncTarget, string[]>> = {
  claude: [".claude", "skills"],
  codex: [".agents", "skills"],
  antigravity: [".agents", "skills"],
};

const DETECT_DIRS: Readonly<Record<SyncTarget, string[][]>> = {
  claude: [[".claude"]],
  codex: [[".codex"], [".agents"]],
  antigravity: [[".gemini", "config"], [".gemini", "antigravity"], [".gemini", "antigravity-cli"]],
};

export function resolveBundledExtensions(rawExts?: string[]): BundledExtension[] {
  if (!rawExts || rawExts.length === 0) return [];
  const allKeys = Object.keys(BUNDLED_EXTENSIONS) as BundledExtension[];
  const selected = new Set<BundledExtension>();
  for (const raw of rawExts) {
    const normalized = typeof raw === "string" ? raw.trim() : "";
    if (!normalized) {
      return fail("INVALID_INPUT", `--ext must not be empty (expected ${allKeys.join(", ")}, or all)`);
    }
    if (normalized === "all") {
      for (const key of allKeys) selected.add(key);
      continue;
    }
    if (Object.hasOwn(BUNDLED_EXTENSIONS, normalized)) {
      selected.add(normalized as BundledExtension);
      continue;
    }
    return fail(
      "INVALID_INPUT",
      `unknown --ext extension: ${JSON.stringify(raw)} (expected ${allKeys.join(", ")}, or all)`
    );
  }
  return allKeys.filter((key) => selected.has(key));
}

async function statOrNull(filePath: string) {
  try {
    return await fs.lstat(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

function sha256Hex(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

export async function detectInstalledClients(home: string = os.homedir()): Promise<SyncTarget[]> {
  const detected: SyncTarget[] = [];
  for (const target of Object.keys(SYNC_TARGETS) as SyncTarget[]) {
    for (const segments of DETECT_DIRS[target]) {
      const stat = await statOrNull(path.join(home, ...segments));
      if (stat && stat.isDirectory()) {
        detected.push(target);
        break;
      }
    }
  }
  return detected;
}

async function readBundledManifest(rootDir: string): Promise<BundledManifestData> {
  const manifestPath = path.join(rootDir, BUNDLED_MANIFEST);
  const stat = await statOrNull(manifestPath);
  if (!stat) return { version: 1, items: {} };
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return fail("INVALID_PATH", `invalid bundled install manifest: ${manifestPath}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  } catch {
    return fail("INVALID_INPUT", `invalid JSON in bundled install manifest: ${manifestPath}`);
  }
  const obj = parsed as Record<string, unknown>;
  if (obj?.version !== 1 || !obj.items || typeof obj.items !== "object" || Array.isArray(obj.items)) {
    return fail("INVALID_INPUT", `invalid bundled install manifest schema: ${manifestPath}`);
  }
  const items: BundledManifestData["items"] = {};
  for (const [name, entry] of Object.entries(obj.items as Record<string, unknown>)) {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof (entry as Record<string, unknown>).sha256 !== "string" ||
      typeof (entry as Record<string, unknown>).installedAt !== "string"
    ) {
      return fail("INVALID_INPUT", `invalid entry in bundled install manifest: ${manifestPath}`);
    }
    items[name] = {
      sha256: (entry as Record<string, string>).sha256,
      installedAt: (entry as Record<string, string>).installedAt,
    };
  }
  return { version: 1, items };
}

async function isTrackedByRemoteSync(rootDir: string, skillName: string): Promise<boolean> {
  const syncManifestPath = path.join(rootDir, SYNC_MANIFEST);
  const stat = await statOrNull(syncManifestPath);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) return false;
  try {
    const parsed = JSON.parse(await fs.readFile(syncManifestPath, "utf8"));
    return Boolean(parsed?.items && typeof parsed.items === "object" && Object.hasOwn(parsed.items, skillName));
  } catch {
    return false;
  }
}

async function removeFromRemoteSyncManifest(rootDir: string, skillName: string): Promise<void> {
  const syncManifestPath = path.join(rootDir, SYNC_MANIFEST);
  const stat = await statOrNull(syncManifestPath);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) return;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(await fs.readFile(syncManifestPath, "utf8")) as Record<string, unknown>;
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== "object" || !parsed.items || typeof parsed.items !== "object" || Array.isArray(parsed.items)) {
    return;
  }
  const items = parsed.items as Record<string, unknown>;
  if (!Object.hasOwn(items, skillName)) return;
  delete items[skillName];
  const sortedItems = Object.fromEntries(Object.entries(items).sort(([a], [b]) => a.localeCompare(b)));
  const updated = { ...parsed, items: sortedItems };
  await atomicWriteUtf8(syncManifestPath, JSON.stringify(updated, null, 2) + "\n");
}

export async function installBundledAgentSkill(
  opts: AgentsInstallOptions
): Promise<AgentsInstallAction[]> {
  if (!opts.skillContent || !opts.skillContent.trim()) {
    return fail("IO", "bundled skill content is empty");
  }

  const skills: Array<{ name: string; content: string; hash: string }> = [
    { name: BUNDLED_SKILL_NAME, content: opts.skillContent, hash: sha256Hex(opts.skillContent) },
  ];
  const seenSkillNames = new Set<string>([BUNDLED_SKILL_NAME]);
  for (const extra of opts.extraSkills ?? []) {
    validateInstallName(extra.name);
    if (!extra.content || !extra.content.trim()) {
      return fail("IO", `bundled extension skill content is empty: ${extra.name}`);
    }
    if (seenSkillNames.has(extra.name)) continue;
    seenSkillNames.add(extra.name);
    skills.push({ name: extra.name, content: extra.content, hash: sha256Hex(extra.content) });
  }

  if (opts.target !== undefined && opts.target !== "all" && !isSyncTarget(opts.target)) {
    return fail("INVALID_INPUT", AGENTS_TARGET_ERROR);
  }
  if (opts.skillsDir !== undefined) {
    if (opts.skillsDir === "") {
      return fail("INVALID_PATH", "--skills-dir must not be empty");
    }
    if (opts.local) {
      return fail("INVALID_INPUT", "--skills-dir cannot be combined with --local");
    }
    if (opts.target === "all") {
      return fail("INVALID_INPUT", "--skills-dir requires a single --target");
    }
    if (!opts.target) {
      return fail("INVALID_INPUT", "--skills-dir requires a single --target");
    }
  }

  if (opts.instructions?.length && (opts.local || opts.skillsDir !== undefined)) {
    return fail("INVALID_INPUT", "instruction files are only updated for global installs");
  }

  const home = opts.home ?? os.homedir();
  const cwd = opts.cwd ?? process.cwd();

  let targets: SyncTarget[];
  if (opts.target === "all") {
    targets = Object.keys(SYNC_TARGETS) as SyncTarget[];
  } else if (opts.target) {
    targets = [opts.target];
  } else if (opts.local) {
    targets = Object.keys(SYNC_TARGETS) as SyncTarget[];
  } else {
    targets = await detectInstalledClients(home);
    if (targets.length === 0) {
      return fail(
        "INVALID_INPUT",
        "no supported AI client folders found in home (~/.claude, ~/.codex, ~/.agents, ~/.gemini/config); pass --target claude|codex|antigravity|all or --local"
      );
    }
  }

  const seenRoots = new Set<string>();
  const rootPlans: Array<{
    target: SyncTarget;
    rootDir: string;
    manifest: BundledManifestData;
    items: Array<{
      name: string;
      content: string;
      hash: string;
      skillDir: string;
      skillFile: string;
      action: AgentsInstallAction["action"];
      remoteSynced: boolean;
    }>;
  }> = [];

  for (const target of targets) {
    const rawRoot = opts.skillsDir
      ? opts.skillsDir
      : opts.local
        ? path.join(cwd, ...LOCAL_SKILL_DIRS[target])
        : path.join(home, ...SYNC_TARGETS[target].skills);
    const rootDir = await canonicalDirectory(rawRoot, home);
    // Deduplicate shared local roots (e.g. <cwd>/.agents/skills for codex & antigravity).
    if (seenRoots.has(rootDir)) continue;
    seenRoots.add(rootDir);

    const manifest = await readBundledManifest(rootDir);
    const plannedItems: (typeof rootPlans)[number]["items"] = [];

    for (const skill of skills) {
      const remoteSynced = await isTrackedByRemoteSync(rootDir, skill.name);
      const skillDir = path.join(rootDir, skill.name);
      const skillFile = path.join(skillDir, "SKILL.md");

      const dirStat = await statOrNull(skillDir);
      let action: AgentsInstallAction["action"];

      if (!dirStat) {
        action = "create";
      } else if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        return fail("INVALID_PATH", `refusing unexpected destination type or symlink: ${skillDir}`);
      } else {
        const fileStat = await statOrNull(skillFile);
        if (!fileStat) {
          action = "replace-unmanaged";
        } else if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
          return fail("INVALID_PATH", `refusing unexpected skill file or symlink: ${skillFile}`);
        } else {
          const currentContent = await fs.readFile(skillFile, "utf8");
          const currentHash = sha256Hex(currentContent);
          if (currentHash === skill.hash && !remoteSynced) {
            action = "unchanged";
          } else if (!remoteSynced && manifest.items[skill.name]?.sha256 === currentHash) {
            action = "replace";
          } else {
            action = "replace-unmanaged";
          }
        }
      }

      plannedItems.push({
        name: skill.name,
        content: skill.content,
        hash: skill.hash,
        skillDir,
        skillFile,
        action,
        remoteSynced,
      });
    }

    rootPlans.push({ target, rootDir, manifest, items: plannedItems });
  }

  const actions: AgentsInstallAction[] = [];
  for (const rootPlan of rootPlans) {
    for (const item of rootPlan.items) {
      actions.push({
        action: item.action,
        target: rootPlan.target,
        resource: "skill",
        name: item.name,
        path: item.skillDir,
      });
    }
  }

  const instructions = await planInstructions((opts.instructions ?? []).map(instructionBlock), targets, home);
  for (const plan of instructions.plans) {
    actions.push({ action: plan.action, target: plan.target, resource: "instructions", name: plan.name, path: plan.path });
  }
  for (const message of instructions.warnings) opts.onWarning?.(message);

  if (opts.dryRun) {
    return actions;
  }

  const unmanaged = rootPlans.flatMap((rp) => rp.items.filter((i) => i.action === "replace-unmanaged"));
  if (unmanaged.length > 0 && !opts.force) {
    return fail(
      "INVALID_INPUT",
      `unmanaged or modified bundled skill exists at ${unmanaged.map((i) => i.skillDir).join(", ")}; rerun with --force to replace`
    );
  }

  const nowIso = new Date().toISOString();
  for (const rootPlan of rootPlans) {
    let manifestDirty = false;
    for (const item of rootPlan.items) {
      if (item.action === "unchanged") continue;
      if (item.remoteSynced) {
        await fs.rm(item.skillDir, { recursive: true, force: true });
        await removeFromRemoteSyncManifest(rootPlan.rootDir, item.name);
      }
      await fs.mkdir(item.skillDir, { recursive: true });
      await atomicWriteUtf8(item.skillFile, item.content);

      rootPlan.manifest.items[item.name] = {
        sha256: item.hash,
        installedAt: nowIso,
      };
      manifestDirty = true;
    }

    if (manifestDirty) {
      const sortedItems = Object.fromEntries(
        Object.entries(rootPlan.manifest.items).sort(([a], [b]) => a.localeCompare(b))
      );
      const manifestPath = path.join(rootPlan.rootDir, BUNDLED_MANIFEST);
      await atomicWriteUtf8(
        manifestPath,
        JSON.stringify({ version: 1, items: sortedItems }, null, 2) + "\n"
      );
    }
  }

  await writeInstructions(instructions.writes);

  return actions;
}
