#!/usr/bin/env node
import { parseArgs } from "node:util";
import process from "node:process";
import path from "node:path";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import { formatError, fail } from "./errors";
import { loadConfig, writeConfig } from "./config";
import { createStore } from "./store";
import { branchKeyFor, inferCtxKey, tryGetGitContext } from "./git";
import { extractSkillpackToDir } from "./skillpack";
import { loadSkillrefToDir } from "./skillref";
import { detectSkillValueType } from "./value";
import { resolveSaveInput } from "./input";
import { injectMetadata, stripMetadata, extractMetadata, formatMetadataBlock } from "./metadata";
import { resolveSyncSelection, syncResources, syncSourceId, SyncOptions, SYNC_TARGET_ERROR } from "./sync";
import { isSyncTarget } from "./install-format";
import {
  ALL_BACKUP_RESOURCES,
  backupResources,
  readResourceBackup,
  resolveBackupFile,
  resolveBackupResources,
  resolveRestoreOnly,
  restoreResources,
  selectRestoreResources,
} from "./backup";
import {
  setBranch,
  markBranchDone,
  loadBranch,
  listBranches,
  deleteBranch,
  formatBranchList,
  formatBranchDetail,
  isBranchStatus,
  normalizeBranchDesc,
  validateBranchKey,
  type BranchStatus,
} from "./branch";
import {
  BUNDLED_EXTENSIONS,
  extensionInstructions,
  installBundledAgentSkill,
  resolveBundledExtensions,
  type AgentsInstallOptions,
} from "./agents-install";

type CliOptions = {
  append: boolean;
  meta: boolean;
  raw: boolean;
  by?: string;
  file?: string;
  value?: string;
  dir?: string;
  url?: string;
  ref?: string;
  path?: string;
};

async function main(): Promise<void> {
  let positionals: string[];
  let values: Record<string, unknown>;
  try {
    ({ positionals, values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        append: { type: "boolean" },
        version: { type: "boolean", short: "v" },
        meta: { type: "boolean" },
        raw: { type: "boolean" },
        by: { type: "string" },
        file: { type: "string" },
        value: { type: "string" },
        dir: { type: "string" },
        url: { type: "string" },
        ref: { type: "string" },
        path: { type: "string" },
        target: { type: "string" },
        "dry-run": { type: "boolean" },
        prune: { type: "boolean" },
        force: { type: "boolean" },
        "skills-dir": { type: "string" },
        "agents-dir": { type: "string" },
        skill: { type: "string", multiple: true },
        agent: { type: "string", multiple: true },
        desc: { type: "string" },
        status: { type: "string" },
        all: { type: "boolean" },
        project: { type: "string" },
        json: { type: "boolean" },
        "with-ctx": { type: "boolean" },
        local: { type: "boolean" },
        ext: { type: "string", multiple: true },
        "no-instructions": { type: "boolean" },
        port: { type: "string" },
        "no-open": { type: "boolean" },
        readonly: { type: "boolean" },
        include: { type: "string", multiple: true },
        only: { type: "string", multiple: true },
      },
      allowPositionals: true,
    }));
  } catch (err) {
    return fail("INVALID_INPUT", err instanceof Error ? err.message : "invalid arguments");
  }

  const [resource, command, keyArg, ...extra] = positionals;
  if (values.version) {
    process.stdout.write(getVersion() + "\n");
    return;
  }
  if (!resource) {
    return fail("INVALID_INPUT", "missing resource");
  }

  const syncFlags = ["target", "dry-run", "prune", "force", "skills-dir", "agents-dir", "skill", "agent"];
  const branchOnlyFlags = ["desc", "status", "all", "project", "json", "with-ctx"];
  const agentsOnlyFlags = ["local", "ext", "no-instructions"];
  const viewerOnlyFlags = ["port", "no-open", "readonly"];
  const backupOnlyFlags = ["include", "only"];

  if (resource === "viewer") {
    await handleViewerCli(command, keyArg, extra, values);
    return;
  }

  if (resource === "agents") {
    await handleAgentsCli(command, keyArg, extra, values);
    return;
  }

  if (resource === "branch") {
    await handleBranchCli(command, keyArg, extra, values);
    return;
  }

  if (resource === "backup" || resource === "restore") {
    if (command || keyArg || extra.length) return fail("INVALID_INPUT", `${resource} does not accept positional arguments`);
    const allowed = resource === "backup" ? ["file", "force", "all", "include"] : ["file", "force", "dry-run", "only"];
    const unexpected = Object.keys(values).filter(flag => !allowed.includes(flag));
    if (unexpected.length) return fail("INVALID_INPUT", `${resource} does not accept --${unexpected[0]}`);
    const file = resolveBackupFile(values.file as string);
    if (resource === "backup") {
      resolveBackupResources({
        all: Boolean(values.all),
        include: values.include as string[] | undefined,
      });
    } else {
      resolveRestoreOnly(values.only as string[] | undefined);
    }
    const backup = resource === "restore" ? await readResourceBackup(file) : undefined;
    if (resource === "restore") {
      selectRestoreResources(backup!, values.only as string[] | undefined);
    }
    const config = await loadConfig();
    const store = createStore(config.url, config.token);
    if (resource === "backup") {
      const result = await backupResources(store, {
        file,
        sourceId: syncSourceId(config.url),
        force: Boolean(values.force),
        all: Boolean(values.all),
        include: values.include as string[] | undefined,
      });
      if (result.version === 1) {
        process.stdout.write(`backup\t${JSON.stringify(result.path)}\t${result.skills}\t${result.agents}\n`);
      } else {
        const countCols = ALL_BACKUP_RESOURCES
          .filter((r) => result.counts[r] !== undefined)
          .map((r) => `${r}=${result.counts[r]}`)
          .join("\t");
        process.stdout.write(`backup\t${JSON.stringify(result.path)}\t${countCols}\n`);
      }
      emitOk("backup", "saved", result.path);
    } else {
      const actions = await restoreResources(store, backup!, {
        dryRun: Boolean(values["dry-run"]),
        force: Boolean(values.force),
        only: values.only as string[] | undefined,
      });
      for (const action of actions) {
        process.stdout.write(`${values["dry-run"] ? "dry-run\t" : ""}${action.action}\t${action.resource}\t${JSON.stringify(action.name)}\n`);
      }
    }
    return;
  }
  if (resource === "sync") {
    if (command || keyArg || extra.length) return fail("INVALID_INPUT", "sync does not accept positional arguments");
    const unexpected = Object.keys(values).filter(flag => !syncFlags.includes(flag));
    if (unexpected.length) return fail("INVALID_INPUT", `sync does not accept --${unexpected[0]}`);
    if (values.target !== "all" && !isSyncTarget(values.target)) {
      return fail("INVALID_INPUT", SYNC_TARGET_ERROR);
    }
    if (values.target === "all" && (values["skills-dir"] !== undefined || values["agents-dir"] !== undefined)) {
      return fail("INVALID_INPUT", "directory overrides require a single --target");
    }
    const selection = {
      skills: values.skill as string[] | undefined,
      agents: values.agent as string[] | undefined,
    };
    resolveSyncSelection(selection);
    const config = await loadConfig();
    const actions = await syncResources(createStore(config.url, config.token), {
      target: values.target as SyncOptions["target"],
      sourceId: syncSourceId(config.url),
      dryRun: Boolean(values["dry-run"]),
      prune: Boolean(values.prune),
      force: Boolean(values.force),
      skillsDir: values["skills-dir"] as string | undefined,
      agentsDir: values["agents-dir"] as string | undefined,
      ...selection,
    });
    for (const action of actions) {
      const prefix = values["dry-run"] ? "dry-run\t" : "";
      process.stdout.write(`${prefix}${action.action}\t${action.target}\t${action.resource}\t${action.name}\t${action.path}\n`);
    }
    return;
  }
  if (syncFlags.some(flag => values[flag] !== undefined)) {
    return fail("INVALID_INPUT", "sync flags are only valid for sync");
  }
  if (branchOnlyFlags.some(flag => values[flag] !== undefined)) {
    const bad = branchOnlyFlags.find(flag => values[flag] !== undefined)!;
    if (bad === "all") {
      return fail("INVALID_INPUT", "--all is only valid for branch list and backup");
    }
    return fail("INVALID_INPUT", `--${bad} is only valid for branch commands`);
  }
  if (agentsOnlyFlags.some(flag => values[flag] !== undefined)) {
    const bad = agentsOnlyFlags.find(flag => values[flag] !== undefined)!;
    return fail("INVALID_INPUT", `--${bad} is only valid for agents install`);
  }
  if (viewerOnlyFlags.some(flag => values[flag] !== undefined)) {
    const bad = viewerOnlyFlags.find(flag => values[flag] !== undefined)!;
    return fail("INVALID_INPUT", `--${bad} is only valid for viewer`);
  }
  if (backupOnlyFlags.some(flag => values[flag] !== undefined)) {
    const bad = backupOnlyFlags.find(flag => values[flag] !== undefined)!;
    return fail("INVALID_INPUT", `--${bad} is only valid for ${bad === "include" ? "backup" : "restore"}`);
  }

  if (resource === "init") {
    if (command || keyArg || extra.length) {
      return fail("INVALID_INPUT", "init does not accept additional arguments");
    }
    await runInit();
    return;
  }

  if (resource === "help") {
    if (command || keyArg || extra.length) {
      return fail("INVALID_INPUT", "help does not accept additional arguments");
    }
    const content = await loadBundledSkill();
    if (content) {
      process.stdout.write(content);
      return;
    }
    return fail("IO", "bundled skill not found");
  }

  if (!command) {
    return fail("INVALID_INPUT", "missing command");
  }
  if (extra.length > 0) {
    return fail("INVALID_INPUT", "too many positional arguments");
  }

  const opts: CliOptions = {
    append: Boolean(values.append),
    meta: Boolean(values.meta),
    raw: Boolean(values.raw),
    by: values.by as string | undefined,
    file: values.file as string | undefined,
    value: values.value as string | undefined,
    dir: values.dir as string | undefined,
    url: values.url as string | undefined,
    ref: values.ref as string | undefined,
    path: values.path as string | undefined,
  };

  let store: ReturnType<typeof createStore>;
  try {
    const storeConfig = await loadConfig();
    store = createStore(storeConfig.url, storeConfig.token);
  } catch (err) {
    if (resource === "skill" && command === "load" && keyArg === "ctxbin") {
      const fallback = await loadBundledSkill();
      if (fallback) {
        process.stdout.write(fallback);
        return;
      }
    }
    throw err;
  }

  const hash = resolveHash(resource);

  if (command === "list") {
    if (keyArg) {
      return fail("INVALID_INPUT", "list does not accept a key");
    }
    ensureNoListFlags(opts);
    await handleList(store, resource, hash);
    return;
  }

  const key = await resolveKey(resource, keyArg);

  switch (command) {
    case "load":
      await handleLoad(store, resource, hash, key, opts);
      return;
    case "save":
      await handleSave(store, resource, hash, key, opts);
      return;
    case "delete":
      await handleDelete(store, resource, hash, key, opts);
      return;
    default:
      return fail("INVALID_INPUT", `unknown command: ${command}`);
  }
}

async function runInit(): Promise<void> {
  const readline = await import("node:readline/promises");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const url = (await rl.question("CTXBIN_STORE_URL: ")).trim();
  const token = (await rl.question("CTXBIN_STORE_TOKEN: ")).trim();
  await rl.close();

  if (!url || !token) {
    return fail("INVALID_INPUT", "both URL and token are required");
  }

  await writeConfig({ url, token });
}

function resolveHash(resource: string): "ctx" | "agent" | "skill" {
  if (resource === "ctx" || resource === "agent" || resource === "skill") {
    return resource;
  }
  return fail("INVALID_INPUT", `unknown resource: ${resource}`);
}

async function resolveKey(resource: string, keyArg?: string): Promise<string> {
  if (resource === "ctx") {
    if (keyArg) return keyArg;
    return inferCtxKey();
  }
  if (!keyArg) {
    return fail("MISSING_KEY", "key is required");
  }
  return keyArg;
}

async function handleLoad(
  store: ReturnType<typeof createStore>,
  resource: string,
  hash: string,
  key: string,
  opts: CliOptions
): Promise<void> {
  ensureNoSaveInput(opts, "load");

  const value = await store.get(hash, key);
  if (value === null) {
    if (resource === "skill" && key === "ctxbin") {
      const fallback = await loadBundledSkill();
      if (fallback) {
        process.stdout.write(fallback);
        return;
      }
    }
    return fail("NOT_FOUND", `no value for ${hash}:${key}`);
  }

  if (opts.raw) {
    if (opts.meta) {
      return fail("INVALID_INPUT", "--raw cannot be used with --meta");
    }
    if (opts.dir) {
      return fail("INVALID_INPUT", "--raw cannot be used with --dir");
    }
    warnRawUsage("load");
    process.stdout.write(value);
    return;
  }

  if (resource === "skill") {
    const kind = detectSkillValueType(value);
    if (kind === "string") {
      if (opts.dir) {
        return fail("TYPE_MISMATCH", "--dir cannot be used with string values");
      }
      outputWithMeta(value, opts.meta);
      return;
    }
    if (!opts.dir) {
      return fail("TYPE_MISMATCH", "--dir is required for skillpack/skillref load");
    }
    if (kind === "skillpack") {
      await extractSkillpackToDir(value, opts.dir);
      return;
    }
    if (kind === "skillref") {
      await loadSkillrefToDir(value, opts.dir);
      return;
    }
  }

  if (opts.dir) {
    return fail("TYPE_MISMATCH", "--dir is only valid for skill values");
  }
  outputWithMeta(value, opts.meta);
}

function outputWithMeta(value: string, showMeta: boolean): void {
  if (showMeta) {
    const meta = extractMetadata(value);
    const body = stripMetadata(value);
    if (meta) {
      process.stdout.write(formatMetadataBlock(meta) + body);
    } else {
      process.stdout.write(body);
    }
  } else {
    process.stdout.write(stripMetadata(value));
  }
}

async function handleSave(
  store: ReturnType<typeof createStore>,
  resource: string,
  hash: string,
  key: string,
  opts: CliOptions
): Promise<void> {
  if (opts.raw && opts.append) {
    return fail("INVALID_INPUT", "--raw cannot be used with --append");
  }
  if (opts.raw && opts.by) {
    return fail("INVALID_INPUT", "--raw cannot be used with --by");
  }

  const input = await resolveSaveInput(resource, opts);

  if (opts.raw) {
    if (input.kind !== "string") {
      return fail("INVALID_INPUT", "--raw only applies to string inputs");
    }
    warnRawUsage("save");
    await store.set(hash, key, input.value);
    emitOk(resource, "saved", key);
    return;
  }

  if (opts.append) {
    if (input.kind !== "string") {
      return fail("INVALID_INPUT", "--append only applies to string inputs");
    }
    const existing = await store.get(hash, key);
    if (resource === "skill" && existing && detectSkillValueType(existing) !== "string") {
      return fail("TYPE_MISMATCH", "cannot append to skillpack/skillref values");
    }
    const existingBody = existing ? stripMetadata(existing) : "";
    const merged = existing ? `${existingBody}\n\n${input.value}` : input.value;
    await store.set(hash, key, injectMetadata(merged, buildMetadata(opts.by)));
    emitOk(resource, "saved", key);
    return;
  }

  if (input.kind !== "string" && resource !== "skill") {
    return fail("TYPE_MISMATCH", "non-string inputs are only valid for skill");
  }

  if (input.kind === "string") {
    await store.set(hash, key, injectMetadata(input.value, buildMetadata(opts.by)));
    emitOk(resource, "saved", key);
    return;
  }

  await store.set(hash, key, input.value);
  emitOk(resource, "saved", key, input.kind);
}

async function handleDelete(
  store: ReturnType<typeof createStore>,
  resource: string,
  hash: string,
  key: string,
  opts: CliOptions
): Promise<void> {
  ensureNoSaveInput(opts, "delete");
  if (opts.dir) {
    return fail("INVALID_INPUT", "--dir is not valid for delete");
  }
  await store.delete(hash, key);
  emitOk(resource, "deleted", key);
}

async function handleList(
  store: ReturnType<typeof createStore>,
  resource: string,
  hash: string
): Promise<void> {
  const entries = await store.list(hash);
  if (entries.length === 0) return;

  const lines = entries.map(({ field, value }) => {
    let type = "--value";
    if (resource === "skill") {
      const kind = detectSkillValueType(value);
      if (kind === "skillpack") type = "--dir";
      if (kind === "skillref") type = "--url";
    }
    return `${field}\t${type}`;
  });

  process.stdout.write(lines.join("\n") + "\n");
}

function ensureNoSaveInput(opts: CliOptions, command: "load" | "delete"): void {
  if (
    opts.append ||
    opts.file ||
    opts.value ||
    opts.url ||
    opts.ref ||
    opts.path ||
    opts.by ||
    (command === "delete" && opts.meta) ||
    (command === "delete" && opts.raw)
  ) {
    return fail("INVALID_INPUT", `${command} does not accept input flags`);
  }
}

function ensureNoListFlags(opts: CliOptions): void {
  if (
    opts.append ||
    opts.meta ||
    opts.raw ||
    opts.by ||
    opts.file ||
    opts.value ||
    opts.dir ||
    opts.url ||
    opts.ref ||
    opts.path
  ) {
    return fail("INVALID_INPUT", "list does not accept input flags");
  }
}

function buildMetadata(by?: string): { savedAt: string; by?: string } {
  const meta: { savedAt: string; by?: string } = { savedAt: new Date().toISOString() };
  if (by) {
    meta.by = by;
  }
  return meta;
}

function emitOk(resource: string, command: "saved" | "deleted", key: string, inputKind?: string): void {
  if (isEnvTruthy(process.env.CTXBIN_QUIET)) return;
  const suffix = inputKind && inputKind !== "string" ? `, --${inputKind === "skillpack" ? "dir" : inputKind === "skillref" ? "url" : inputKind}` : "";
  process.stderr.write(`CTXBIN_OK: ${resource} ${command} (${key}${suffix})\n`);
}

function warnRawUsage(command: "load" | "save"): void {
  if (isEnvTruthy(process.env.CTXBIN_SUPPRESS_RAW_WARN)) return;
  process.stderr.write(
    `CTXBIN_WARN: --raw ${command} is intended for sync/migration exact-payload workflows. Use default ${command} for normal agent context operations.\n`
  );
}

function isEnvTruthy(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

async function handleBranchCli(
  command: string | undefined,
  keyArg: string | undefined,
  extra: string[],
  values: Record<string, unknown>
): Promise<void> {
  if (!command) {
    return fail("INVALID_INPUT", "missing branch command (expected set, done, load, list, or delete)");
  }
  if (extra.length > 0) {
    return fail("INVALID_INPUT", "too many positional arguments");
  }

  const allowedByCmd: Record<string, string[]> = {
    set: ["desc", "status", "by"],
    done: ["desc", "by"],
    load: ["json"],
    list: ["all", "project", "status", "json"],
    delete: ["with-ctx"],
  };

  if (!Object.hasOwn(allowedByCmd, command)) {
    return fail("INVALID_INPUT", `unknown branch command: ${command}`);
  }

  const allowed = allowedByCmd[command];
  const unexpected = Object.keys(values).filter((flag) => !allowed.includes(flag));
  if (unexpected.length) {
    return fail("INVALID_INPUT", `branch ${command} does not accept --${unexpected[0]}`);
  }

  if (command === "list" && keyArg) {
    return fail("INVALID_INPUT", "branch list does not accept a key");
  }

  if (command === "set" && typeof values.desc !== "string") {
    return fail("INVALID_INPUT", "branch set requires --desc <summary>");
  }

  if (typeof values.desc === "string") {
    normalizeBranchDesc(values.desc);
  }

  if (values.status !== undefined && !isBranchStatus(values.status)) {
    return fail("INVALID_INPUT", `invalid --status value: ${String(values.status)}; expected active or done`);
  }

  if (values.project !== undefined) {
    if (typeof values.project !== "string" || !values.project.trim()) {
      return fail("INVALID_INPUT", "--project must not be empty");
    }
  }

  if (command === "list" && values.all && values.project !== undefined) {
    return fail("INVALID_INPUT", "--all cannot be combined with --project");
  }

  if (keyArg !== undefined) {
    validateBranchKey(keyArg);
  }

  const warn = (message: string) => {
    process.stderr.write(`CTXBIN_WARN: ${message.replace(/[\r\n]+/g, " ")}\n`);
  };

  const quietGit = Boolean(keyArg || command === "list");
  const gitCtx = await tryGetGitContext(undefined, { quiet: quietGit });

  if (command === "list") {
    const config = await loadConfig();
    const store = createStore(config.url, config.token);
    const explicitProject = typeof values.project === "string" ? values.project.trim() : undefined;
    const all = Boolean(values.all) || (!explicitProject && !gitCtx);
    const project = explicitProject ?? gitCtx?.project;
    const items = await listBranches(store, {
      all,
      project,
      status: values.status as BranchStatus | undefined,
      onWarning: warn,
    });
    if (values.json) {
      process.stdout.write(JSON.stringify(items, null, 2) + "\n");
    } else {
      process.stdout.write(formatBranchList(items, { showProject: true }));
    }
    return;
  }

  let key: string;
  if (keyArg) {
    key = validateBranchKey(keyArg);
  } else {
    if (!gitCtx) {
      return fail("NOT_IN_GIT", "not inside a git repository");
    }
    key = await branchKeyFor(gitCtx);
  }
  const config = await loadConfig();
  const store = createStore(config.url, config.token);

  switch (command) {
    case "set": {
      await setBranch(store, key, {
        desc: values.desc as string,
        status: values.status as BranchStatus | undefined,
        by: values.by as string | undefined,
      });
      emitOk("branch", "saved", key);
      return;
    }
    case "done": {
      await markBranchDone(store, key, {
        desc: values.desc as string | undefined,
        by: values.by as string | undefined,
      });
      emitOk("branch", "saved", key);
      return;
    }
    case "load": {
      const item = await loadBranch(store, key);
      if (values.json) {
        process.stdout.write(JSON.stringify(item, null, 2) + "\n");
      } else {
        process.stdout.write(formatBranchDetail(item));
      }
      return;
    }
    case "delete": {
      await deleteBranch(store, key, {
        withCtx: Boolean(values["with-ctx"]),
      });
      emitOk("branch", "deleted", key);
      return;
    }
  }
}

async function handleAgentsCli(
  command: string | undefined,
  keyArg: string | undefined,
  extra: string[],
  values: Record<string, unknown>
): Promise<void> {
  if (command !== "install") {
    return fail("INVALID_INPUT", command ? `unknown agents command: ${command} (expected install)` : "missing agents command (expected install)");
  }
  if (keyArg || extra.length > 0) {
    return fail("INVALID_INPUT", "agents install does not accept positional arguments");
  }
  const allowed = ["target", "dry-run", "force", "local", "skills-dir", "ext", "no-instructions"];
  const unexpected = Object.keys(values).filter((flag) => !allowed.includes(flag));
  if (unexpected.length) {
    return fail("INVALID_INPUT", `agents install does not accept --${unexpected[0]}`);
  }

  const extKeys = resolveBundledExtensions(values.ext as string[] | undefined);
  if (values["no-instructions"] && extKeys.length === 0) {
    return fail("INVALID_INPUT", "--no-instructions requires --ext");
  }
  const skillContent = await loadBundledSkill();
  if (!skillContent) {
    return fail("IO", "bundled skill not found");
  }

  const extraSkills: Array<{ name: string; content: string }> = [];
  for (const extKey of extKeys) {
    const skillName = BUNDLED_EXTENSIONS[extKey];
    const content = await loadBundledSkillByName(skillName);
    if (!content) {
      return fail("IO", `bundled extension skill not found: ${skillName}`);
    }
    extraSkills.push({ name: skillName, content });
  }

  // Workspace instruction files are usually committed and shared, and a custom skills
  // directory has no known instruction file, so those installs only print the block.
  const wantsInstructions = extKeys.length > 0 && !values["no-instructions"];
  const globalInstall = !values.local && values["skills-dir"] === undefined;

  const actions = await installBundledAgentSkill({
    skillContent,
    extraSkills,
    instructions: wantsInstructions && globalInstall ? extKeys : [],
    target: values.target as AgentsInstallOptions["target"],
    local: Boolean(values.local),
    skillsDir: values["skills-dir"] as string | undefined,
    dryRun: Boolean(values["dry-run"]),
    force: Boolean(values.force),
    onWarning: (message) => process.stderr.write(`CTXBIN_WARN: ${message.replace(/[\r\n]+/g, " ")}\n`),
  });

  for (const action of actions) {
    const prefix = values["dry-run"] ? "dry-run\t" : "";
    process.stdout.write(`${prefix}${action.action}\t${action.target}\t${action.resource}\t${action.name}\t${action.path}\n`);
  }

  if (wantsInstructions && !globalInstall) {
    const blocks = extKeys.map((ext) => extensionInstructions(ext, "<claude|codex|antigravity>"));
    process.stderr.write(
      `CTXBIN_NOTE: instruction files were not changed. Add this to CLAUDE.md (Claude Code) or AGENTS.md (Codex, Antigravity):\n\n${blocks.join("\n\n")}\n`
    );
  }
}

async function handleViewerCli(
  command: string | undefined,
  keyArg: string | undefined,
  extra: string[],
  values: Record<string, unknown>
): Promise<void> {
  if (command || keyArg || extra.length > 0) {
    return fail("INVALID_INPUT", "viewer does not accept positional arguments");
  }
  const allowed = ["port", "no-open", "project", "readonly"];
  const unexpected = Object.keys(values).filter((flag) => !allowed.includes(flag));
  if (unexpected.length) {
    return fail("INVALID_INPUT", `viewer does not accept --${unexpected[0]}`);
  }

  let port: number | undefined;
  if (values.port !== undefined) {
    const rawPort = String(values.port).trim();
    if (!/^\d+$/.test(rawPort)) {
      return fail("INVALID_INPUT", "invalid --port value; expected integer 0..65535");
    }
    const parsedPort = Number(rawPort);
    if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
      return fail("INVALID_INPUT", "invalid --port value; expected integer 0..65535");
    }
    port = parsedPort;
  }

  const gitCtx = await tryGetGitContext(undefined, { quiet: true });
  let defaultProject: string | null = null;
  if (values.project !== undefined) {
    const trimmed = String(values.project).trim();
    if (!trimmed) {
      return fail("INVALID_INPUT", "--project must not be empty");
    }
    defaultProject = trimmed;
  } else {
    defaultProject = gitCtx?.project ?? null;
  }

  const config = await loadConfig();
  const store = createStore(config.url, config.token);
  const readonly = Boolean(values.readonly);

  const [{ startViewerServer }, { openBrowser }] = await Promise.all([
    import("./viewer/server"),
    import("./viewer/open-browser"),
  ]);

  const handle = await startViewerServer({
    store,
    storeUrl: config.url,
    version: getVersion(),
    port,
    defaultProject,
    gitRepoRoot: gitCtx?.root ?? null,
    gitProject: gitCtx?.project ?? null,
    readonly,
  });

  const suffix = readonly ? " (read-only)" : "";
  process.stdout.write(`ctxbin viewer listening on ${handle.url}${suffix}\n`);
  process.stderr.write("Press Ctrl+C to stop.\n");

  if (!values["no-open"]) {
    openBrowser(handle.url);
  }

  await new Promise<void>((resolve) => {
    let closing = false;
    const shutdown = () => {
      if (closing) return;
      closing = true;
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      const closingPromise = handle.close().catch(() => {});
      handle.server.closeAllConnections?.();
      closingPromise.finally(() => resolve());
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });
}

main().catch((err) => {
  process.stderr.write(formatError(err) + "\n");
  process.exit(1);
});

async function loadBundledSkillByName(name: string): Promise<string | null> {
  try {
    const bundled = path.resolve(__dirname, "skills", name, "SKILL.md");
    return await fs.readFile(bundled, "utf8");
  } catch {
    return null;
  }
}

async function loadBundledSkill(): Promise<string | null> {
  return loadBundledSkillByName("ctxbin");
}

function getVersion(): string {
  try {
    const pkgPath = path.resolve(__dirname, "..", "package.json");
    const raw = readFileSync(pkgPath, "utf8");
    const data = JSON.parse(raw);
    if (data && typeof data.version === "string") {
      return data.version;
    }
  } catch {
    // ignore
  }
  return "0.0.0";
}
