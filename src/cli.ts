#!/usr/bin/env node
import { parseArgs } from "node:util";
import process from "node:process";
import path from "node:path";
import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import { formatError, fail } from "./errors";
import { loadConfig, writeConfig } from "./config";
import { createStore } from "./store";
import { inferCtxKey, tryGetGitContext } from "./git";
import { extractSkillpackToDir } from "./skillpack";
import { loadSkillrefToDir } from "./skillref";
import { detectSkillValueType } from "./value";
import { resolveSaveInput } from "./input";
import { injectMetadata, stripMetadata, extractMetadata, formatMetadataBlock } from "./metadata";
import { resolveSyncSelection, syncResources, syncSourceId, SyncOptions, SYNC_TARGET_ERROR } from "./sync";
import { isSyncTarget } from "./install-format";
import { backupResources, readResourceBackup, resolveBackupFile, restoreResources } from "./backup";
import {
  setBranch,
  markBranchDone,
  loadBranch,
  listBranches,
  deleteBranch,
  flushPendingBranches,
  formatBranchList,
  formatBranchDetail,
  isBranchStatus,
  normalizeBranchDesc,
  validateBranchKey,
  type BranchStatus,
} from "./branch";
import {
  BUNDLED_EXTENSIONS,
  installBundledAgentSkill,
  resolveBundledExtensions,
  type AgentsInstallOptions,
} from "./agents-install";
import { installHooks, uninstallHooks, runPostCommitHook, runPrePushHook } from "./hook";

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
        "no-flush": { type: "boolean" },
        "with-ctx": { type: "boolean" },
        local: { type: "boolean" },
        ext: { type: "string", multiple: true },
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
  const branchOnlyFlags = ["desc", "status", "all", "project", "json", "no-flush", "with-ctx"];
  const agentsOnlyFlags = ["local", "ext"];

  if (resource === "agents") {
    await handleAgentsCli(command, keyArg, extra, values);
    return;
  }

  if (resource === "hook") {
    await handleHookCli(command, keyArg, extra, values);
    return;
  }

  if (resource === "branch") {
    await handleBranchCli(command, keyArg, extra, values);
    return;
  }

  if (resource === "backup" || resource === "restore") {
    if (command || keyArg || extra.length) return fail("INVALID_INPUT", `${resource} does not accept positional arguments`);
    const allowed = resource === "backup" ? ["file", "force"] : ["file", "force", "dry-run"];
    const unexpected = Object.keys(values).filter(flag => !allowed.includes(flag));
    if (unexpected.length) return fail("INVALID_INPUT", `${resource} does not accept --${unexpected[0]}`);
    const file = resolveBackupFile(values.file as string);
    const backup = resource === "restore" ? await readResourceBackup(file) : undefined;
    const config = await loadConfig();
    const store = createStore(config.url, config.token);
    if (resource === "backup") {
      const result = await backupResources(store, { file, sourceId: syncSourceId(config.url), force: Boolean(values.force) });
      process.stdout.write(`backup\t${JSON.stringify(result.path)}\t${result.skills}\t${result.agents}\n`);
      emitOk("backup", "saved", result.path);
    } else {
      const actions = await restoreResources(store, backup!, { dryRun: Boolean(values["dry-run"]), force: Boolean(values.force) });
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
    return fail("INVALID_INPUT", `--${bad} is only valid for branch commands`);
  }
  if (agentsOnlyFlags.some(flag => values[flag] !== undefined)) {
    const bad = agentsOnlyFlags.find(flag => values[flag] !== undefined)!;
    return fail("INVALID_INPUT", `--${bad} is only valid for agents install`);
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
    return fail("INVALID_INPUT", "missing branch command (expected set, done, load, list, delete, or flush)");
  }
  if (extra.length > 0) {
    return fail("INVALID_INPUT", "too many positional arguments");
  }

  const allowedByCmd: Record<string, string[]> = {
    set: ["desc", "status", "by"],
    done: ["desc", "by"],
    load: ["json"],
    list: ["all", "project", "status", "json", "no-flush"],
    delete: ["with-ctx"],
    flush: [],
  };

  if (!Object.hasOwn(allowedByCmd, command)) {
    return fail("INVALID_INPUT", `unknown branch command: ${command}`);
  }

  const allowed = allowedByCmd[command];
  const unexpected = Object.keys(values).filter((flag) => !allowed.includes(flag));
  if (unexpected.length) {
    return fail("INVALID_INPUT", `branch ${command} does not accept --${unexpected[0]}`);
  }

  if ((command === "list" || command === "flush") && keyArg) {
    return fail("INVALID_INPUT", `branch ${command} does not accept a key`);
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

  const quietGit = Boolean(keyArg || command === "list" || command === "flush");
  const gitCtx = await tryGetGitContext(undefined, { quiet: quietGit });

  if (command === "flush") {
    if (!gitCtx) {
      return fail("NOT_IN_GIT", "not inside a git repository");
    }
    const config = await loadConfig();
    const store = createStore(config.url, config.token);
    const results = await flushPendingBranches(store, gitCtx.gitCommonDir, {
      cwd: gitCtx.root,
      onWarning: warn,
    });
    for (const item of results) {
      process.stdout.write(`${item.action}\t${item.key}\n`);
    }
    return;
  }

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
      gitCommonDir: gitCtx?.gitCommonDir,
      noFlush: Boolean(values["no-flush"]),
      cwd: gitCtx?.root,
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
    if (gitCtx.detached) {
      return fail("INVALID_INPUT", "cannot infer branch key on detached HEAD; pass an explicit <project>/<branch> key");
    }
    key = `${gitCtx.project}/${gitCtx.branch}`;
  }
  const config = await loadConfig();
  const store = createStore(config.url, config.token);

  switch (command) {
    case "set": {
      await setBranch(store, key, {
        desc: values.desc as string,
        status: values.status as BranchStatus | undefined,
        by: values.by as string | undefined,
        gitCommonDir: gitCtx?.gitCommonDir,
      });
      emitOk("branch", "saved", key);
      return;
    }
    case "done": {
      await markBranchDone(store, key, {
        desc: values.desc as string | undefined,
        by: values.by as string | undefined,
        gitCommonDir: gitCtx?.gitCommonDir,
        onWarning: warn,
      });
      emitOk("branch", "saved", key);
      return;
    }
    case "load": {
      const item = await loadBranch(store, key, { gitCommonDir: gitCtx?.gitCommonDir });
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
        gitCommonDir: gitCtx?.gitCommonDir,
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
  const allowed = ["target", "dry-run", "force", "local", "skills-dir", "ext"];
  const unexpected = Object.keys(values).filter((flag) => !allowed.includes(flag));
  if (unexpected.length) {
    return fail("INVALID_INPUT", `agents install does not accept --${unexpected[0]}`);
  }

  const extKeys = resolveBundledExtensions(values.ext as string[] | undefined);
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

  const actions = await installBundledAgentSkill({
    skillContent,
    extraSkills,
    target: values.target as AgentsInstallOptions["target"],
    local: Boolean(values.local),
    skillsDir: values["skills-dir"] as string | undefined,
    dryRun: Boolean(values["dry-run"]),
    force: Boolean(values.force),
  });

  for (const action of actions) {
    const prefix = values["dry-run"] ? "dry-run\t" : "";
    process.stdout.write(`${prefix}${action.action}\t${action.target}\t${action.resource}\t${action.name}\t${action.path}\n`);
  }
}

async function handleHookCli(
  command: string | undefined,
  hookArg: string | undefined,
  extra: string[],
  values: Record<string, unknown>
): Promise<void> {
  if (!command) {
    return fail("INVALID_INPUT", "missing hook command (expected install, uninstall, or run)");
  }
  if (extra.length > 0) {
    return fail("INVALID_INPUT", "too many positional arguments");
  }

  if (command === "install" || command === "uninstall") {
    if (hookArg) {
      return fail("INVALID_INPUT", `hook ${command} does not accept extra positional arguments`);
    }
    const allowed = ["dry-run"];
    const unexpected = Object.keys(values).filter((flag) => !allowed.includes(flag));
    if (unexpected.length) {
      return fail("INVALID_INPUT", `hook ${command} does not accept --${unexpected[0]}`);
    }
    const dryRun = Boolean(values["dry-run"]);
    const actions =
      command === "install"
        ? await installHooks({ dryRun, cliPath: path.resolve(__dirname, "cli.js") })
        : await uninstallHooks({ dryRun });
    for (const action of actions) {
      const prefix = dryRun ? "dry-run\t" : "";
      process.stdout.write(`${prefix}${action.action}\t${action.hook}\t${action.path}\n`);
    }
    return;
  }

  if (command === "run") {
    const unexpected = Object.keys(values);
    if (unexpected.length) {
      return fail("INVALID_INPUT", `hook run does not accept --${unexpected[0]}`);
    }
    if (hookArg === "post-commit") {
      try {
        await runPostCommitHook();
      } catch {
        // Never block git commit.
      }
      return;
    }
    if (hookArg === "pre-push") {
      try {
        await runPrePushHook();
      } catch {
        // Never block git push.
      }
      return;
    }
    return fail("INVALID_INPUT", `unknown hook name: ${hookArg ?? "(missing)"} (expected post-commit or pre-push)`);
  }

  return fail("INVALID_INPUT", `unknown hook command: ${command} (expected install, uninstall, or run)`);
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
