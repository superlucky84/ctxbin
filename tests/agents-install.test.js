const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");

const {
  installBundledAgentSkill,
  detectInstalledClients,
  syncResources,
  syncSourceId,
  BUNDLED_MANIFEST,
  CtxbinError,
} = require("../dist/index.js");

const CLI_PATH = path.join(__dirname, "..", "dist", "cli.js");

function runCli(args, options = {}) {
  return new Promise((resolve) => {
    const proc = spawn("node", [CLI_PATH, ...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString()));
    proc.stderr.on("data", (d) => (stderr += d.toString()));
    proc.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function createMemoryStore(initial = {}) {
  const hashes = new Map();
  for (const [hash, entries] of Object.entries(initial)) {
    hashes.set(hash, new Map(Object.entries(entries)));
  }
  return {
    async get(hash, field) {
      return hashes.get(hash)?.get(field) ?? null;
    },
    async set(hash, field, value) {
      let map = hashes.get(hash);
      if (!map) {
        map = new Map();
        hashes.set(hash, map);
      }
      map.set(field, value);
    },
    async delete(hash, field) {
      hashes.get(hash)?.delete(field);
    },
    async list(hash) {
      const map = hashes.get(hash);
      if (!map) return [];
      return [...map.entries()].map(([field, value]) => ({ field, value }));
    },
  };
}

test("agents install auto-detects installed clients, supports dry-run, upgrade, and force guard", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-agents-home-"));
  try {
    await assert.rejects(
      () => installBundledAgentSkill({ skillContent: "# v1\n", home }),
      (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT"
    );

    await fs.mkdir(path.join(home, ".claude"), { recursive: true });
    await fs.mkdir(path.join(home, ".gemini", "config"), { recursive: true });
    const detected = await detectInstalledClients(home);
    assert.deepEqual(detected, ["claude", "antigravity"]);

    const preview = await installBundledAgentSkill({
      skillContent: "# v1\n",
      home,
      dryRun: true,
    });
    assert.deepEqual(
      preview.map((a) => `${a.action}:${a.target}:${a.name}`),
      ["create:claude:ctxbin", "create:antigravity:ctxbin"]
    );
    await assert.rejects(() => fs.stat(path.join(home, ".claude", "skills", "ctxbin", "SKILL.md")));

    const applied = await installBundledAgentSkill({
      skillContent: "# v1\n",
      home,
    });
    assert.deepEqual(applied.map((a) => a.action), ["create", "create"]);
    const claudeSkill = path.join(home, ".claude", "skills", "ctxbin", "SKILL.md");
    assert.equal(await fs.readFile(claudeSkill, "utf8"), "# v1\n");
    const manifestRaw = await fs.readFile(path.join(home, ".claude", "skills", BUNDLED_MANIFEST), "utf8");
    assert.equal(JSON.parse(manifestRaw).version, 1);

    // Repeat with identical content is unchanged
    const repeat = await installBundledAgentSkill({ skillContent: "# v1\n", home });
    assert.deepEqual(repeat.map((a) => a.action), ["unchanged", "unchanged"]);

    // Newer bundled version upgrades cleanly because hash matches manifest
    const upgraded = await installBundledAgentSkill({ skillContent: "# v2\n", home });
    assert.deepEqual(upgraded.map((a) => a.action), ["replace", "replace"]);
    assert.equal(await fs.readFile(claudeSkill, "utf8"), "# v2\n");

    // User edits the installed skill -> refused without --force, preview reports replace-unmanaged
    await fs.writeFile(claudeSkill, "# custom user edits\n", "utf8");
    const collisionPreview = await installBundledAgentSkill({
      skillContent: "# v3\n",
      home,
      dryRun: true,
    });
    assert.equal(collisionPreview[0].action, "replace-unmanaged");
    assert.equal(collisionPreview[1].action, "replace");

    await assert.rejects(
      () => installBundledAgentSkill({ skillContent: "# v3\n", home }),
      (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT"
    );
    // Atomic preflight: antigravity must still be v2 because claude failed preflight
    const agySkill = path.join(home, ".gemini", "config", "skills", "ctxbin", "SKILL.md");
    assert.equal(await fs.readFile(agySkill, "utf8"), "# v2\n");

    const forced = await installBundledAgentSkill({
      skillContent: "# v3\n",
      home,
      force: true,
    });
    assert.equal(forced[0].action, "replace-unmanaged");
    assert.equal(await fs.readFile(claudeSkill, "utf8"), "# v3\n");
    assert.equal(await fs.readFile(agySkill, "utf8"), "# v3\n");
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("agents install --local deduplicates shared .agents/skills and coexists with ctxbin sync --prune", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-agents-sync-home-"));
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-agents-local-"));
  try {
    const localActions = await installBundledAgentSkill({
      skillContent: "# local bundled\n",
      home,
      cwd: projectDir,
      local: true,
    });
    // claude -> .claude/skills, codex+antigravity -> deduplicated .agents/skills
    assert.equal(localActions.length, 2);
    assert.equal(localActions[0].target, "claude");
    assert.equal(localActions[1].target, "codex");

    // Global install into claude, then run sync --prune on an empty remote store
    await installBundledAgentSkill({
      skillContent: "# bundled ctxbin\n",
      home,
      target: "claude",
    });

    const store = createMemoryStore({
      skill: {
        other: "---\nname: other\ndescription: Other skill\n---\n# Other\n",
      },
    });
    const sourceId = syncSourceId("https://example.upstash.io");
    await syncResources(store, { target: "claude", home, sourceId });

    // Remove remote "other" and prune -> "other" is deleted, bundled "ctxbin" MUST survive!
    await store.delete("skill", "other");
    await syncResources(store, { target: "claude", home, sourceId, prune: true });

    const ctxbinSkill = path.join(home, ".claude", "skills", "ctxbin", "SKILL.md");
    assert.equal(await fs.readFile(ctxbinSkill, "utf8"), "# bundled ctxbin\n");
    await assert.rejects(() => fs.stat(path.join(home, ".claude", "skills", "other")));
  } finally {
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(projectDir, { recursive: true, force: true });
  }
});

test("CLI agents install runs offline without Upstash credentials", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-agents-cli-home-"));
  try {
    await fs.mkdir(path.join(home, ".codex"), { recursive: true });
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      CTXBIN_STORE_URL: "",
      CTXBIN_STORE_TOKEN: "",
    };

    const preview = await runCli(["agents", "install", "--dry-run"], { env });
    assert.equal(preview.status, 0, preview.stderr);
    assert.match(preview.stdout, /^dry-run\tcreate\tcodex\tskill\tctxbin\t/);

    const install = await runCli(["agents", "install"], { env });
    assert.equal(install.status, 0, install.stderr);
    assert.match(install.stdout, /^create\tcodex\tskill\tctxbin\t/);

    const installedSkill = await fs.readFile(path.join(home, ".agents", "skills", "ctxbin", "SKILL.md"), "utf8");
    assert.match(installedSkill, /name: ctxbin/);

    const badFlag = await runCli(["agents", "install", "--prune"], { env });
    assert.equal(badFlag.status, 1);
    assert.match(badFlag.stderr, /CTXBIN_ERR INVALID_INPUT/);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("hardening: agents install rejects symlinks, transfers remote-synced ownership on --force, and validates --skills-dir", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-agents-harden-"));
  try {
    // --skills-dir requires single target and cannot combine with --local or --target all
    await assert.rejects(
      () => installBundledAgentSkill({ skillContent: "# x\n", home, skillsDir: path.join(home, "custom") }),
      (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT"
    );
    await assert.rejects(
      () => installBundledAgentSkill({ skillContent: "# x\n", home, target: "all", skillsDir: path.join(home, "custom") }),
      (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT"
    );
    await assert.rejects(
      () => installBundledAgentSkill({ skillContent: "# x\n", home, target: "claude", local: true, skillsDir: path.join(home, "custom") }),
      (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT"
    );

    // Symlink skill directory is refused with INVALID_PATH
    const skillsRoot = path.join(home, ".claude", "skills");
    const externalDir = path.join(home, "external");
    await fs.mkdir(skillsRoot, { recursive: true });
    await fs.mkdir(externalDir, { recursive: true });
    await fs.symlink(externalDir, path.join(skillsRoot, "ctxbin"));
    await assert.rejects(
      () => installBundledAgentSkill({ skillContent: "# x\n", home, target: "claude" }),
      (err) => err instanceof CtxbinError && err.code === "INVALID_PATH"
    );
    await fs.unlink(path.join(skillsRoot, "ctxbin"));

    // Remote-synced ctxbin skill tracked in .ctxbin-sync.json requires --force to replace
    const sourceId = syncSourceId("https://example.upstash.io");
    const store = createMemoryStore({
      skill: {
        ctxbin: "---\nname: ctxbin\ndescription: Remote custom ctxbin\n---\n# Remote custom\n",
      },
    });
    await syncResources(store, {
      target: "claude",
      home,
      sourceId,
    });
    await fs.writeFile(path.join(skillsRoot, "ctxbin", "extra-stale.txt"), "stale\n", "utf8");

    await assert.rejects(
      () => installBundledAgentSkill({ skillContent: "# Local bundled v1\n", home, target: "claude" }),
      (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT"
    );
    const forced = await installBundledAgentSkill({
      skillContent: "# Local bundled v1\n",
      home,
      target: "claude",
      force: true,
    });
    assert.equal(forced[0].action, "replace-unmanaged");
    // Stale file from remote skillpack was cleaned and .ctxbin-sync.json no longer claims ctxbin
    await assert.rejects(() => fs.stat(path.join(skillsRoot, "ctxbin", "extra-stale.txt")));
    const syncManifest = JSON.parse(await fs.readFile(path.join(skillsRoot, ".ctxbin-sync.json"), "utf8"));
    assert.equal(Object.hasOwn(syncManifest.items, "ctxbin"), false);

    // Removing remote ctxbin + sync --prune MUST NOT delete the locally bundled ctxbin skill
    await store.delete("skill", "ctxbin");
    await syncResources(store, { target: "claude", home, sourceId, prune: true });
    assert.equal(await fs.readFile(path.join(skillsRoot, "ctxbin", "SKILL.md"), "utf8"), "# Local bundled v1\n");

    // Subsequent bundled upgrade succeeds cleanly without --force
    const upgraded = await installBundledAgentSkill({
      skillContent: "# Local bundled v2\n",
      home,
      target: "claude",
    });
    assert.equal(upgraded[0].action, "replace");
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});

test("agents install separates core ctxbin skill from optional --ext branch extension", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-agents-ext-home-"));
  try {
    await fs.mkdir(path.join(home, ".claude"), { recursive: true });
    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      CTXBIN_STORE_URL: "",
      CTXBIN_STORE_TOKEN: "",
    };

    // 1. Default install writes ONLY core ctxbin skill (no ctxbin-branch, no branch-tracking agent rules)
    const coreRes = await runCli(["agents", "install"], { env });
    assert.equal(coreRes.status, 0, coreRes.stderr);
    assert.match(coreRes.stdout, /^create\tclaude\tskill\tctxbin\t/m);
    assert.doesNotMatch(coreRes.stdout, /ctxbin-branch/);

    const coreSkillPath = path.join(home, ".claude", "skills", "ctxbin", "SKILL.md");
    const branchSkillPath = path.join(home, ".claude", "skills", "ctxbin-branch", "SKILL.md");
    const coreContent = await fs.readFile(coreSkillPath, "utf8");
    assert.match(coreContent, /name: ctxbin/);
    assert.doesNotMatch(coreContent, /### Agent rules for branch tracking/);
    await assert.rejects(() => fs.stat(branchSkillPath));

    // 2. Preview with --ext branch shows ctxbin unchanged + ctxbin-branch create
    const extPreview = await runCli(["agents", "install", "--ext", "branch", "--dry-run"], { env });
    assert.equal(extPreview.status, 0, extPreview.stderr);
    assert.match(extPreview.stdout, /^dry-run\tunchanged\tclaude\tskill\tctxbin\t/m);
    assert.match(extPreview.stdout, /^dry-run\tcreate\tclaude\tskill\tctxbin-branch\t/m);
    await assert.rejects(() => fs.stat(branchSkillPath));

    // 3. Apply --ext branch installs ctxbin-branch alongside core ctxbin and tracks both in .ctxbin-bundled.json
    const extApply = await runCli(["agents", "install", "--ext", "branch"], { env });
    assert.equal(extApply.status, 0, extApply.stderr);
    assert.match(extApply.stdout, /^unchanged\tclaude\tskill\tctxbin\t/m);
    assert.match(extApply.stdout, /^create\tclaude\tskill\tctxbin-branch\t/m);

    const branchContent = await fs.readFile(branchSkillPath, "utf8");
    assert.match(branchContent, /name: ctxbin-branch/);
    assert.match(branchContent, /ctxbin branch set/);
    assert.match(branchContent, /ctxbin branch done/);

    const manifest = JSON.parse(
      await fs.readFile(path.join(home, ".claude", "skills", BUNDLED_MANIFEST), "utf8")
    );
    assert.ok(manifest.items.ctxbin);
    assert.ok(manifest.items["ctxbin-branch"]);

    // 4. --ext all is idempotent once branch is already installed
    const extAll = await runCli(["agents", "install", "--ext", "all"], { env });
    assert.equal(extAll.status, 0, extAll.stderr);
    assert.match(extAll.stdout, /^unchanged\tclaude\tskill\tctxbin\t/m);
    assert.match(extAll.stdout, /^unchanged\tclaude\tskill\tctxbin-branch\t/m);

    // 5. sync --prune preserves both bundled ctxbin and ctxbin-branch
    const store = createMemoryStore();
    await syncResources(store, {
      target: "claude",
      home,
      sourceId: syncSourceId("https://example.upstash.io"),
      prune: true,
    });
    assert.ok(await fs.readFile(coreSkillPath, "utf8"));
    assert.ok(await fs.readFile(branchSkillPath, "utf8"));

    // 6. Unknown --ext and foreign --ext fail cleanly before config
    const badExt = await runCli(["agents", "install", "--ext", "unknown"], { env });
    assert.equal(badExt.status, 1);
    assert.match(badExt.stderr, /unknown --ext extension/);

    const foreignExt = await runCli(["ctx", "list", "--ext", "branch"], { env });
    assert.equal(foreignExt.status, 1);
    assert.match(foreignExt.stderr, /--ext is only valid for agents install/);
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
});
