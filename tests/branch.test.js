const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { execFileSync, spawn } = require("node:child_process");

const {
  BRANCH_HASH,
  createStore,
  setBranch,
  markBranchDone,
  loadBranch,
  listBranches,
  deleteBranch,
  formatBranchList,
  splitBranchKey,
  validateBranchKey,
  CtxbinError,
} = require("../dist/index.js");

const CLI_PATH = path.join(__dirname, "..", "dist", "cli.js");

function createMemoryStore(initial = {}) {
  const hashes = new Map();
  for (const [hash, entries] of Object.entries(initial)) {
    hashes.set(hash, new Map(Object.entries(entries)));
  }
  return {
    hashes,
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
    async keys(hash) {
      const map = hashes.get(hash);
      if (!map) return [];
      return [...map.keys()].sort();
    },
    async list(hash) {
      const map = hashes.get(hash);
      if (!map) return [];
      return [...map.entries()]
        .map(([field, value]) => ({ field, value }))
        .sort((a, b) => a.field.localeCompare(b.field));
    },
  };
}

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

async function createMockUpstash() {
  const data = new Map();
  const commands = [];
  const server = http.createServer((req, res) => {
    res.setHeader("Connection", "close");
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const [cmd, ...args] = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      commands.push([cmd, ...args]);
      let result = null;
      if (cmd === "HGET") {
        result = data.get(args[0])?.get(args[1]) ?? null;
      } else if (cmd === "HSET") {
        const map = data.get(args[0]) ?? new Map();
        map.set(args[1], args[2]);
        data.set(args[0], map);
        result = 1;
      } else if (cmd === "HDEL") {
        result = data.get(args[0])?.delete(args[1]) ? 1 : 0;
      } else if (cmd === "HKEYS") {
        const map = data.get(args[0]);
        result = map ? [...map.keys()] : [];
      } else if (cmd === "HGETALL") {
        const map = data.get(args[0]);
        const flat = [];
        if (map) {
          for (const [k, v] of map.entries()) flat.push(k, v);
        }
        result = flat;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ result }));
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return {
    url: `http://127.0.0.1:${addr.port}`,
    data,
    commands,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function initTempGitRepo(dir, branch = "feat/demo") {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "--allow-empty", "-m", "initial"], { cwd: dir, stdio: "ignore" });
  if (branch !== "main") {
    execFileSync("git", ["checkout", "-b", branch], { cwd: dir, stdio: "ignore" });
  }
}

test("branch set/load/done/delete lifecycle keeps branch hash separate from ctx and never auto-deletes", async () => {
  const store = createMemoryStore({
    ctx: { "app/feat/cache": "ctx handoff text" },
  });

  const t1 = new Date("2026-12-22T01:00:00.000Z");
  const saved = await setBranch(store, "app/feat/cache", {
    desc: "Add request cache layer\nwith TTL support",
    by: "claude",
    now: t1,
  });
  assert.equal(saved.status, "active");
  assert.equal(saved.desc, "Add request cache layer with TTL support");
  assert.equal(saved.createdAt, t1.toISOString());
  assert.equal(store.hashes.get("ctx").get("app/feat/cache"), "ctx handoff text");
  assert.ok(store.hashes.get(BRANCH_HASH).has("app/feat/cache"));

  const t2 = new Date("2026-12-22T02:00:00.000Z");
  const doneRec = await markBranchDone(store, "app/feat/cache", {
    by: "claude",
    now: t2,
  });
  assert.equal(doneRec.status, "done");
  assert.equal(doneRec.createdAt, t1.toISOString());
  assert.equal(doneRec.doneAt, t2.toISOString());
  assert.equal(store.hashes.get(BRANCH_HASH).has("app/feat/cache"), true);
  assert.equal(store.hashes.get("ctx").has("app/feat/cache"), true);

  const loaded = await loadBranch(store, "app/feat/cache");
  assert.equal(loaded.record.status, "done");

  await deleteBranch(store, "app/feat/cache", { withCtx: false });
  assert.equal(store.hashes.get(BRANCH_HASH).has("app/feat/cache"), false);
  assert.equal(store.hashes.get("ctx").has("app/feat/cache"), true);

  await setBranch(store, "app/feat/cache", { desc: "Recreated" });
  await deleteBranch(store, "app/feat/cache", { withCtx: true });
  assert.equal(store.hashes.get(BRANCH_HASH).has("app/feat/cache"), false);
  assert.equal(store.hashes.get("ctx").has("app/feat/cache"), false);
});

test("branch list scopes by project, groups active/done, and attaches [ctx] badge", async () => {
  const store = createMemoryStore({
    ctx: { "proj-a/feat/one": "handoff" },
  });
  await setBranch(store, "proj-a/feat/one", {
    desc: "Feature one",
    by: "claude",
    now: new Date("2026-12-22T01:00:00.000Z"),
  });
  await setBranch(store, "proj-a/feat/two", {
    desc: "Feature two in progress",
    by: "codex",
    now: new Date("2026-12-22T02:00:00.000Z"),
  });
  await markBranchDone(store, "proj-a/feat/one", {
    now: new Date("2026-12-22T03:00:00.000Z"),
  });
  await setBranch(store, "proj-b/fix/other", {
    desc: "Other project fix",
    now: new Date("2026-12-22T04:00:00.000Z"),
  });

  const scoped = await listBranches(store, { project: "proj-a" });
  assert.equal(scoped.length, 2);
  assert.equal(scoped[0].key, "proj-a/feat/two");
  assert.equal(scoped[0].record.status, "active");
  assert.equal(scoped[1].key, "proj-a/feat/one");
  assert.equal(scoped[1].record.status, "done");
  assert.equal(scoped[1].hasCtx, true);

  const rendered = formatBranchList(scoped);
  assert.match(rendered, /\[active\]/);
  assert.match(rendered, /\[done\]/);
  assert.match(rendered, /\[ctx\]/);

  const doneOnly = await listBranches(store, { project: "proj-a", status: "done" });
  assert.equal(doneOnly.length, 1);
  assert.equal(doneOnly[0].key, "proj-a/feat/one");

  const allItems = await listBranches(store, { all: true });
  assert.equal(allItems.length, 3);
});

test("scoped npm packages (@scope/pkg), HKEYS ctx best-effort check, doneAt preservation, and --by sanitization", async () => {
  assert.deepEqual(splitBranchKey("@acme/web-app/feat/login"), {
    project: "@acme/web-app",
    branch: "feat/login",
  });
  assert.throws(
    () => validateBranchKey("@acme/web-app"),
    (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT"
  );

  const mock = await createMockUpstash();
  try {
    const store = createStore(mock.url, "tok");
    await setBranch(store, "@acme/web-app/feat/login", {
      desc: "Add OAuth login",
      by: "  claude \n ",
      now: new Date("2026-12-22T01:00:00.000Z"),
    });
    await setBranch(store, "@acme/other/fix/nav", {
      desc: "Nav fix",
      now: new Date("2026-12-22T01:05:00.000Z"),
    });

    mock.commands.length = 0;
    const scopedList = await listBranches(store, { project: "@acme/web-app" });
    assert.equal(scopedList.length, 1);
    assert.equal(scopedList[0].key, "@acme/web-app/feat/login");
    assert.equal(scopedList[0].project, "@acme/web-app");
    assert.equal(scopedList[0].branch, "feat/login");
    assert.equal(scopedList[0].record.by, "claude");
    assert.ok(mock.commands.some(([cmd, hash]) => cmd === "HKEYS" && hash === "ctx"));
    assert.ok(!mock.commands.some(([cmd, hash]) => cmd === "HGETALL" && hash === "ctx"));

    const d1 = new Date("2026-12-22T02:00:00.000Z");
    const d2 = new Date("2026-12-22T03:00:00.000Z");
    const firstDone = await markBranchDone(store, "@acme/web-app/feat/login", { now: d1 });
    assert.equal(firstDone.doneAt, d1.toISOString());
    const refinedDone = await markBranchDone(store, "@acme/web-app/feat/login", {
      desc: "OAuth login finalized",
      by: "   ",
      now: d2,
    });
    assert.equal(refinedDone.doneAt, d1.toISOString());
    assert.equal(refinedDone.by, "claude");

    const warnings = [];
    const flakyStore = {
      ...store,
      async keys() {
        throw new Error("ctx HKEYS failed");
      },
    };
    const degraded = await listBranches(flakyStore, {
      project: "@acme/web-app",
      onWarning: (m) => warnings.push(m),
    });
    assert.equal(degraded.length, 1);
    assert.equal(degraded[0].hasCtx, false);
    assert.ok(warnings.some((w) => w.includes("unable to check ctx presence")));
  } finally {
    await mock.close();
  }
});

test("hardening: corrupt JSON skipping, untracked done guard, desc length limit, and detached HEAD refusal", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-branch-harden-"));
  try {
    const store = createMemoryStore({
      branch: {
        "app/corrupt": "{not-json",
      },
    });
    await setBranch(store, "app/feat/ok", { desc: "한글 브랜치 설명 테스트" });

    await assert.rejects(
      () => loadBranch(store, "app/corrupt"),
      (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT"
    );

    const warnings = [];
    const listed = await listBranches(store, {
      project: "app",
      onWarning: (m) => warnings.push(m),
    });
    assert.equal(listed.length, 1);
    assert.ok(warnings.some((w) => w.includes("app/corrupt")));

    await assert.rejects(
      () => markBranchDone(store, "app/feat/never-seen"),
      (err) => err instanceof CtxbinError && err.code === "NOT_FOUND"
    );
    const createdDone = await markBranchDone(store, "app/feat/never-seen", { desc: "Finished directly" });
    assert.equal(createdDone.status, "done");

    await assert.rejects(
      () => setBranch(store, "app/feat/long", { desc: "a".repeat(501) }),
      (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT"
    );

    const repo = path.join(tmp, "repo");
    await fs.mkdir(repo);
    initTempGitRepo(repo, "main");
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    execFileSync("git", ["checkout", "--detach", sha], { cwd: repo, stdio: "ignore" });
    const detachedRes = await runCli(["branch", "set", "--desc", "Detached test"], {
      cwd: repo,
      env: { ...process.env, HOME: tmp, USERPROFILE: tmp, CTXBIN_STORE_URL: "http://127.0.0.1:1", CTXBIN_STORE_TOKEN: "t" },
    });
    assert.equal(detachedRes.status, 1);
    assert.match(detachedRes.stderr, /detached HEAD/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("CLI branch commands work end-to-end against mock Upstash, reject foreign/empty flags, and help shows agents install", async () => {
  const emptyEnv = { ...process.env, CTXBIN_STORE_URL: "", CTXBIN_STORE_TOKEN: "" };

  const helpRes = await runCli(["help"], { env: emptyEnv });
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /agents install/);
  assert.match(helpRes.stdout, /--ext branch/);

  const badFlag = await runCli(["ctx", "list", "--status", "done"], { env: emptyEnv });
  assert.equal(badFlag.status, 1);
  assert.match(badFlag.stderr, /CTXBIN_ERR INVALID_INPUT/);

  const badBranchFlag = await runCli(["branch", "list", "--all", "--project", "foo"], { env: emptyEnv });
  assert.equal(badBranchFlag.status, 1);
  assert.match(badBranchFlag.stderr, /--all cannot be combined with --project/);

  const emptyProj = await runCli(["branch", "list", "--project", ""], { env: emptyEnv });
  assert.equal(emptyProj.status, 1);
  assert.match(emptyProj.stderr, /--project must not be empty/);

  const mock = await createMockUpstash();
  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-branch-cli-"));
  try {
    await fs.writeFile(path.join(tmpRepo, "package.json"), JSON.stringify({ name: "my-repo" }));
    initTempGitRepo(tmpRepo, "feat/branch-cli");

    const env = {
      ...process.env,
      HOME: tmpRepo,
      USERPROFILE: tmpRepo,
      CTXBIN_STORE_URL: mock.url,
      CTXBIN_STORE_TOKEN: "test-token",
    };

    const setRes = await runCli(["branch", "set", "--desc", "Implement branch CLI", "--by", "antigravity"], {
      cwd: tmpRepo,
      env,
    });
    assert.equal(setRes.status, 0, setRes.stderr);
    assert.match(setRes.stderr, /CTXBIN_OK: branch saved \(my-repo\/feat\/branch-cli\)/);

    const ctxSaveRes = await runCli(["ctx", "save", "--value", "# summary\nContext text"], {
      cwd: tmpRepo,
      env,
    });
    assert.equal(ctxSaveRes.status, 0, ctxSaveRes.stderr);

    const listJsonRes = await runCli(["branch", "list", "--json"], { cwd: tmpRepo, env });
    assert.equal(listJsonRes.status, 0, listJsonRes.stderr);
    const items = JSON.parse(listJsonRes.stdout);
    assert.equal(items.length, 1);
    assert.equal(items[0].key, "my-repo/feat/branch-cli");
    assert.equal(items[0].record.status, "active");
    assert.equal(items[0].hasCtx, true);

    const doneRes = await runCli(["branch", "done", "--desc", "Branch CLI ready"], { cwd: tmpRepo, env });
    assert.equal(doneRes.status, 0, doneRes.stderr);

    const loadRes = await runCli(["branch", "load"], { cwd: tmpRepo, env });
    assert.equal(loadRes.status, 0, loadRes.stderr);
    assert.match(loadRes.stdout, /status: done/);
    assert.match(loadRes.stdout, /desc: Branch CLI ready/);

    // Verify local git branch was NOT deleted
    const currentBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: tmpRepo,
      encoding: "utf8",
    }).trim();
    assert.equal(currentBranch, "feat/branch-cli");

    const delRes = await runCli(["branch", "delete", "--with-ctx"], { cwd: tmpRepo, env });
    assert.equal(delRes.status, 0, delRes.stderr);

    const afterDel = await runCli(["branch", "list", "--json"], { cwd: tmpRepo, env });
    assert.equal(afterDel.status, 0);
    assert.deepEqual(JSON.parse(afterDel.stdout), []);

    const ctxAfter = await runCli(["ctx", "load"], { cwd: tmpRepo, env });
    assert.equal(ctxAfter.status, 1);
    assert.match(ctxAfter.stderr, /CTXBIN_ERR NOT_FOUND/);
  } finally {
    await mock.close();
    await fs.rm(tmpRepo, { recursive: true, force: true });
  }
});
