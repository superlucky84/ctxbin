const test = require("node:test");
const assert = require("node:assert/strict");

const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

const {
  normalizeGithubUrl,
  validateCommitSha,
  normalizeSkillPath,
  detectSkillValueType,
  SKILLPACK_HEADER,
  SKILLREF_HEADER,
  createSkillpackFromDir,
  createSkillrefValue,
  parseSkillrefValue,
  resolveSaveInput,
  CtxbinError,
} = require("../dist/index.js");

test("normalizeGithubUrl strips .git and normalizes", () => {
  assert.equal(normalizeGithubUrl("https://github.com/acme/repo"), "https://github.com/acme/repo");
  assert.equal(normalizeGithubUrl("https://github.com/acme/repo.git"), "https://github.com/acme/repo");
  assert.throws(() => normalizeGithubUrl("http://github.com/acme/repo"));
});

test("validateCommitSha enforces 40-hex", () => {
  const ref = "a".repeat(40);
  assert.equal(validateCommitSha(ref), ref);
  assert.throws(() => validateCommitSha("deadbeef"));
});

test("normalizeSkillPath rejects absolute and traversal", () => {
  assert.equal(normalizeSkillPath("skills/react-native/"), "skills/react-native");
  assert.throws(() => normalizeSkillPath("/abs/path"));
  assert.throws(() => normalizeSkillPath("../bad"));
});

test("detectSkillValueType detects headers", () => {
  assert.equal(detectSkillValueType(`${SKILLPACK_HEADER}abc`), "skillpack");
  assert.equal(detectSkillValueType(`${SKILLREF_HEADER}xyz`), "skillref");
  assert.equal(detectSkillValueType("plain"), "string");
});

test("resolveSaveInput enforces single input method", async () => {
  await assert.rejects(
    () =>
      resolveSaveInput("skill", {
        append: false,
        file: "/tmp/file.md",
        value: "hello",
      }, true),
    (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT"
  );
});

test("resolveSaveInput accepts url+path without ref", async () => {
  const result = await resolveSaveInput(
    "skill",
    {
      append: false,
      url: "https://github.com/acme/repo",
      path: "skills/example",
    },
    true
  );
  assert.equal(result.kind, "skillref");
  const parsed = parseSkillrefValue(result.value);
  assert.equal(parsed.track, "default");
});

test("createSkillpackFromDir returns header and enforces size limit", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-test-"));
  try {
    const smallDir = path.join(tmp, "small");
    await fs.mkdir(smallDir);
    await fs.writeFile(path.join(smallDir, "a.txt"), "hello");
    const packed = await createSkillpackFromDir(smallDir);
    assert.ok(packed.startsWith(SKILLPACK_HEADER));

    const largeDir = path.join(tmp, "large");
    await fs.mkdir(largeDir);
    const bigPath = path.join(largeDir, "big.bin");
    const big = crypto.randomBytes(8 * 1024 * 1024);
    await fs.writeFile(bigPath, big);
    await assert.rejects(
      () => createSkillpackFromDir(largeDir),
      (err) => err instanceof CtxbinError && err.code === "SIZE_LIMIT"
    );
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("skillref value round-trip and type mismatch", () => {
  const value = createSkillrefValue(
    "https://github.com/acme/repo",
    "skills/example",
    "a".repeat(40)
  );
  const parsed = parseSkillrefValue(value);
  assert.equal(parsed.url, "https://github.com/acme/repo");
  assert.equal(parsed.ref, "a".repeat(40));
  assert.equal(parsed.path, "skills/example");

  assert.throws(() => parseSkillrefValue("plain"), (err) => {
    return err instanceof CtxbinError && err.code === "TYPE_MISMATCH";
  });
});

test("skillref default branch tracking payload", () => {
  const value = createSkillrefValue("https://github.com/acme/repo", "skills/example");
  const parsed = parseSkillrefValue(value);
  assert.equal(parsed.url, "https://github.com/acme/repo");
  assert.equal(parsed.path, "skills/example");
  assert.equal(parsed.track, "default");
});

test("--version prints package version", async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(__dirname, "..", "package.json"), "utf8"));
  const { execFileSync } = require("node:child_process");
  const stdout = execFileSync(
    "node",
    [path.join(__dirname, "..", "dist", "cli.js"), "--version"],
    { encoding: "utf8" }
  );
  assert.equal(stdout.trim(), pkg.version);
});

test("CLI launcher runs version and help through a bin link", {
  skip: process.platform === "win32" && "Windows uses npm-generated command shims",
}, async () => {
  const { execFileSync } = require("node:child_process");
  const root = path.join(__dirname, "..");
  const pkg = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-launcher-"));
  try {
    const bin = path.join(tmp, "ctxbin");
    await fs.symlink(path.resolve(root, pkg.bin.ctxbin), bin);
    const version = execFileSync(bin, ["--version"], { encoding: "utf8" });
    assert.equal(version.trim(), pkg.version);
    const help = execFileSync(bin, ["help"], { encoding: "utf8" });
    const expected = await fs.readFile(path.join(root, "dist/skills/ctxbin/SKILL.md"), "utf8");
    assert.equal(help, expected);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("skill load ctxbin falls back to bundled skill text", async () => {
  const skillPath = path.join(__dirname, "..", "dist", "skills", "ctxbin", "SKILL.md");
  const expected = await fs.readFile(skillPath, "utf8");
  const { execFileSync } = require("node:child_process");
  const stdout = execFileSync(
    "node",
    [path.join(__dirname, "..", "dist", "cli.js"), "skill", "load", "ctxbin"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        CTXBIN_STORE_URL: "invalid",
        CTXBIN_STORE_TOKEN: "",
      },
    }
  );
  assert.equal(stdout.trim(), expected.trim());
});

test("help command outputs bundled skill text", async () => {
  const skillPath = path.join(__dirname, "..", "dist", "skills", "ctxbin", "SKILL.md");
  const expected = await fs.readFile(skillPath, "utf8");
  const { execFileSync } = require("node:child_process");
  const stdout = execFileSync(
    "node",
    [path.join(__dirname, "..", "dist", "cli.js"), "help"],
    { encoding: "utf8" }
  );
  assert.equal(stdout.trim(), expected.trim());
});

test("help command prioritizes network-enabled execution guidance", async () => {
  const { execFileSync } = require("node:child_process");
  const stdout = execFileSync(
    "node",
    [path.join(__dirname, "..", "dist", "cli.js"), "help"],
    { encoding: "utf8" }
  );

  assert.match(stdout, /## Sandbox\/Network Policy \(Important\)/);
  assert.match(
    stdout,
    /All `ctx`, `agent`, and `skill` `save`, `load`, `list`, and `delete` commands require outbound HTTPS/
  );
  assert.match(stdout, /> Quick decision:/);
  assert.match(stdout, /Remote command\? Run it first in an `unrestricted` or `network-enabled` environment\./);
  assert.match(stdout, /do not retry there\./i);
  assert.match(stdout, /### `npx` package installation failure/);
  assert.match(stdout, /### `CTXBIN_ERR NETWORK`/);
  assert.match(stdout, /If `ctxbin` is already installed locally, prefer `pnpm exec ctxbin \.\.\.`\./);
  assert.match(stdout, /If it is not installed locally, use `npx ctxbin \.\.\.`\./);
  assert.match(stdout, /npx ctxbin ctx save --value/);
  assert.match(stdout, /pnpm exec ctxbin ctx save --file ctx-pending\.md/);
  assert.match(stdout, /npx ctxbin ctx save --file ctx-pending\.md/);
  assert.doesNotMatch(stdout, /## Installed-Package Shortcut/);
  assert.doesNotMatch(stdout, /### If any command returns NETWORK/);
});

test("help command documents branch CLI usage without auto-tracking rules", async () => {
  const { execFileSync } = require("node:child_process");
  const stdout = execFileSync(
    "node",
    [path.join(__dirname, "..", "dist", "cli.js"), "help"],
    { encoding: "utf8" }
  );

  assert.match(stdout, /branch set\/done\/load\/list\/delete/);
  assert.match(stdout, /npx ctxbin branch set --desc/);
  assert.match(stdout, /npx ctxbin branch done --desc/);
  assert.match(stdout, /npx ctxbin branch list/);
  assert.doesNotMatch(stdout, /### Agent rules for branch tracking/);
});

