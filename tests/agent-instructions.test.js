const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { parse } = require("yaml");

const { installBundledAgentSkill, extensionInstructions, CtxbinError } = require("../dist/index.js");

const CLI_PATH = path.join(__dirname, "..", "dist", "cli.js");
const FILES = {
  claude: [".claude", "CLAUDE.md"],
  codex: [".codex", "AGENTS.md"],
  antigravity: [".gemini", "config", "AGENTS.md"],
};

async function withHome(run) {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-instructions-")));
  try {
    for (const dir of [[".claude"], [".codex"], [".gemini", "config"]]) {
      await fs.mkdir(path.join(home, ...dir), { recursive: true });
    }
    await run(home, (target) => path.join(home, ...FILES[target]));
  } finally {
    await fs.rm(home, { recursive: true, force: true });
  }
}

function runCli(args, home, cwd = home) {
  return spawnSync("node", [CLI_PATH, "agents", "install", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, HOME: home, USERPROFILE: home, CTXBIN_STORE_URL: "", CTXBIN_STORE_TOKEN: "" },
  });
}

const install = (home, options = {}) =>
  installBundledAgentSkill({ skillContent: "# core\n", instructions: ["branch"], home, ...options });
const missing = (file) => assert.rejects(() => fs.lstat(file), { code: "ENOENT" });
const instructionActions = (actions) =>
  actions.filter((a) => a.resource === "instructions").map((a) => `${a.action}:${a.target}`);

test("--ext branch adds a managed block to every detected client and is idempotent", async () => {
  await withHome(async (home, file) => {
    const before = "# Global guidance\n\n- Keep me.";
    await fs.writeFile(file("codex"), before, { mode: 0o600 });

    const preview = runCli(["--ext", "branch", "--dry-run"], home);
    assert.equal(preview.status, 0, preview.stderr);
    assert.match(preview.stdout, /^dry-run\tcreate\tclaude\tinstructions\tctxbin-branch\t.*CLAUDE\.md$/m);
    assert.match(preview.stdout, /^dry-run\tupdate\tcodex\tinstructions\tctxbin-branch\t/m);
    await missing(file("claude"));
    assert.equal(await fs.readFile(file("codex"), "utf8"), before);

    const applied = runCli(["--ext", "branch"], home);
    assert.equal(applied.status, 0, applied.stderr);
    assert.equal(applied.stderr, "");
    for (const target of Object.keys(FILES)) {
      const content = await fs.readFile(file(target), "utf8");
      assert.ok(content.endsWith(extensionInstructions("branch", target) + "\n"));
      assert.match(content, new RegExp(`--by ${target}\``));
    }
    assert.ok((await fs.readFile(file("codex"), "utf8")).startsWith(`${before}\n\n<!-- ctxbin-branch:start -->\n`));
    if (process.platform !== "win32") {
      assert.equal((await fs.stat(file("codex"))).mode & 0o777, 0o600);
    }

    const snapshot = await fs.readFile(file("codex"), "utf8");
    const repeat = runCli(["--ext", "branch"], home);
    assert.equal(repeat.stdout.match(/^unchanged\t\w+\tinstructions\t/gm).length, 3);
    assert.equal(await fs.readFile(file("codex"), "utf8"), snapshot);
  });
});

test("reinstall refreshes only the managed block and preserves surrounding bytes", async () => {
  await withHome(async (home, file) => {
    const head = "\uFEFF# Mine\r\n\r\n";
    const tail = "\r\n\r\nAfter $& $1 stays\r\n";
    const old = "<!-- ctxbin-branch:start -->\r\nold wording\r\n<!-- ctxbin-branch:end -->";
    await fs.writeFile(file("claude"), head + old + tail);

    assert.deepEqual(instructionActions(await install(home, { target: "claude" })), ["update:claude"]);
    const block = extensionInstructions("branch", "claude").replace(/\n/g, "\r\n");
    assert.equal(await fs.readFile(file("claude"), "utf8"), head + block + tail);
  });
});

test("default install, --no-instructions, --local, and --skills-dir leave instruction files alone", async () => {
  await withHome(async (home, file) => {
    // An unreadable instruction file must not affect installs that never touch it.
    await fs.symlink(path.join(home, "gone.md"), file("claude"));
    const workspace = path.join(home, "workspace");
    await fs.mkdir(workspace);

    for (const args of [[], ["--ext", "branch", "--no-instructions"]]) {
      const result = runCli(args, home);
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout, /\tinstructions\t/);
      assert.equal(result.stderr, "");
    }
    for (const args of [
      ["--ext", "branch", "--local"],
      ["--ext", "branch", "--target", "codex", "--skills-dir", path.join(home, "custom", "skills")],
    ]) {
      const result = runCli(args, home, workspace);
      assert.equal(result.status, 0, result.stderr);
      assert.doesNotMatch(result.stdout, /\tinstructions\t/);
      assert.match(result.stderr, /^CTXBIN_NOTE: instruction files were not changed/);
      assert.match(result.stderr, /<!-- ctxbin-branch:start -->/);
    }
    await missing(file("codex"));
    await missing(file("antigravity"));
    await missing(path.join(workspace, "CLAUDE.md"));
    await missing(path.join(workspace, "AGENTS.md"));

    const alone = runCli(["--no-instructions"], home);
    assert.equal(alone.status, 1);
    assert.match(alone.stderr, /--no-instructions requires --ext/);
  });
});

test("symlinked instruction files are edited in place, and shared files get one block", async () => {
  await withHome(async (home, file) => {
    const shared = path.join(home, "dotfiles", "AGENTS.md");
    await fs.mkdir(path.dirname(shared));
    await fs.writeFile(shared, "# Shared\n");
    await fs.symlink(shared, file("claude"));
    await fs.symlink(shared, file("codex"));

    await install(home);
    assert.ok((await fs.lstat(file("claude"))).isSymbolicLink());
    assert.ok((await fs.lstat(file("codex"))).isSymbolicLink());
    const content = await fs.readFile(shared, "utf8");
    assert.equal(content, `# Shared\n\n${extensionInstructions("branch", "<claude|codex>")}\n`);

    // Installing a single client later must not rewrite the shared block.
    assert.deepEqual(instructionActions(await install(home, { target: "codex" })), ["unchanged:codex"]);
    assert.equal(await fs.readFile(shared, "utf8"), content);
  });
});

test("unsafe instruction files fail before anything is written", async () => {
  const cases = [
    ["# x\n<!-- ctxbin-branch:start -->\nno end\n", "INVALID_INPUT"],
    ["<!-- ctxbin-branch:end -->\n<!-- ctxbin-branch:start -->\n", "INVALID_INPUT"],
    [Buffer.from([0x23, 0xff, 0xfe, 0x0a]), "INVALID_INPUT"],
  ];
  for (const [content, code] of cases) {
    await withHome(async (home, file) => {
      await fs.writeFile(file("antigravity"), content);
      await assert.rejects(() => install(home), (err) => err instanceof CtxbinError && err.code === code);
      assert.deepEqual(await fs.readFile(file("antigravity")), Buffer.from(content));
      await missing(file("claude"));
      await missing(path.join(home, ".claude", "skills"));
    });
  }
  await withHome(async (home, file) => {
    await fs.symlink(path.join(home, "gone.md"), file("codex"));
    await assert.rejects(() => install(home), (err) => err instanceof CtxbinError && err.code === "INVALID_PATH");
    await missing(path.join(home, ".claude", "skills"));
  });
});

test("warns when a Codex override hides the edited instruction file", async () => {
  await withHome(async (home) => {
    await fs.writeFile(path.join(home, ".codex", "AGENTS.override.md"), "# Override\n");
    const result = runCli(["--ext", "branch"], home);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /^CTXBIN_WARN: Codex ignores .*AGENTS\.md while .*AGENTS\.override\.md exists$/m);
  });
});

test("ctxbin-branch description states when to use the skill", async () => {
  const skill = await fs.readFile(path.join(__dirname, "..", "dist", "skills", "ctxbin-branch", "SKILL.md"), "utf8");
  const { description } = parse(skill.split("---\n")[1]);
  assert.match(description, /^Use right after the first successful git push/);
  assert.match(description, /ctxbin branch set/);
});
