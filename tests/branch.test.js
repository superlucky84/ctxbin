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
  writePendingBranch,
  flushPendingBranches,
  formatBranchList,
  parseBranchRecord,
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
    async setIfAbsent(hash, field, value) {
      let map = hashes.get(hash);
      if (!map) {
        map = new Map();
        hashes.set(hash, map);
      }
      if (map.has(field)) return false;
      map.set(field, value);
      return true;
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
      } else if (cmd === "HSETNX") {
        const map = data.get(args[0]) ?? new Map();
        if (map.has(args[1])) {
          result = 0;
        } else {
          map.set(args[1], args[2]);
          data.set(args[0], map);
          result = 1;
        }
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

function initTempGitRepo(dir, pkgName, branch = "feat/demo") {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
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
  assert.equal(saved.descSource, "agent");
  assert.equal(saved.createdAt, t1.toISOString());
  assert.equal(store.hashes.get("ctx").get("app/feat/cache"), "ctx handoff text");
  assert.ok(store.hashes.get(BRANCH_HASH).has("app/feat/cache"));

  const t2 = new Date("2026-12-22T02:00:00.000Z");
  const { record: doneRec, warnedAutoDesc } = await markBranchDone(store, "app/feat/cache", {
    by: "claude",
    now: t2,
  });
  assert.equal(warnedAutoDesc, false);
  assert.equal(doneRec.status, "done");
  assert.equal(doneRec.createdAt, t1.toISOString());
  assert.equal(doneRec.doneAt, t2.toISOString());
  assert.equal(store.hashes.get(BRANCH_HASH).has("app/feat/cache"), true);
  assert.equal(store.hashes.get("ctx").has("app/feat/cache"), true);

  const loaded = await loadBranch(store, "app/feat/cache");
  assert.equal(loaded.record.status, "done");
  assert.equal(loaded.pending, false);

  await deleteBranch(store, "app/feat/cache", { withCtx: false });
  assert.equal(store.hashes.get(BRANCH_HASH).has("app/feat/cache"), false);
  assert.equal(store.hashes.get("ctx").has("app/feat/cache"), true);

  await setBranch(store, "app/feat/cache", { desc: "Recreated" });
  await deleteBranch(store, "app/feat/cache", { withCtx: true });
  assert.equal(store.hashes.get(BRANCH_HASH).has("app/feat/cache"), false);
  assert.equal(store.hashes.get("ctx").has("app/feat/cache"), false);
});

test("branch done warns when description is still auto-generated draft and upgrades when --desc supplied", async () => {
  const store = createMemoryStore();
  await setBranch(store, "app/feat/wip", {
    desc: "wip (src/index.ts)",
    by: "git-hook",
    descSource: "auto",
  });

  const warnings = [];
  const res1 = await markBranchDone(store, "app/feat/wip", {
    onWarning: (m) => warnings.push(m),
  });
  assert.equal(res1.warnedAutoDesc, true);
  assert.equal(res1.record.status, "done");
  assert.equal(res1.record.descSource, "auto");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /auto-generated draft description/);

  const res2 = await markBranchDone(store, "app/feat/wip", {
    desc: "Refactor scroll handler cleanup",
    by: "codex",
    onWarning: (m) => warnings.push(m),
  });
  assert.equal(res2.warnedAutoDesc, false);
  assert.equal(res2.record.descSource, "agent");
  assert.equal(res2.record.desc, "Refactor scroll handler cleanup");
  assert.equal(warnings.length, 1);
});

test("branch list scopes by project, marks [auto] and [ctx], and creates tip nudge", async () => {
  const store = createMemoryStore({
    ctx: { "proj-a/feat/one": "handoff" },
  });
  await setBranch(store, "proj-a/feat/one", {
    desc: "Feature one",
    by: "claude",
    now: new Date("2026-12-22T01:00:00.000Z"),
  });
  await setBranch(store, "proj-a/feat/two", {
    desc: "wip (src/a.ts)",
    by: "git-hook",
    descSource: "auto",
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
  assert.match(rendered, /\[auto\]/);
  assert.match(rendered, /\[ctx\]/);
  assert.match(rendered, /Tip: \[auto\] entries/);

  const doneOnly = await listBranches(store, { project: "proj-a", status: "done" });
  assert.equal(doneOnly.length, 1);
  assert.equal(doneOnly[0].key, "proj-a/feat/one");

  const allItems = await listBranches(store, { all: true });
  assert.equal(allItems.length, 3);
});

test("pending outbox flushes with create-if-absent and never overwrites richer remote entries", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-pending-"));
  try {
    const store = createMemoryStore();
    await setBranch(store, "proj/feat/existing", {
      desc: "Detailed agent summary",
      by: "claude",
    });

    await writePendingBranch(tmp, "proj/feat/existing", {
      version: 1,
      status: "active",
      desc: "wip (src/x.ts)",
      descSource: "auto",
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
      by: "git-hook",
    });
    await writePendingBranch(tmp, "proj/feat/new", {
      version: 1,
      status: "active",
      desc: "feat: add new feature",
      descSource: "auto",
      createdAt: "2026-12-22T00:05:00.000Z",
      updatedAt: "2026-12-22T00:05:00.000Z",
      by: "git-hook",
    });

    const results = await flushPendingBranches(store, tmp);
    assert.equal(results.length, 2);
    const byKey = Object.fromEntries(results.map((r) => [r.key, r.action]));
    assert.equal(byKey["proj/feat/existing"], "skipped-existing");
    assert.equal(byKey["proj/feat/new"], "created");

    const kept = parseBranchRecord(store.hashes.get(BRANCH_HASH).get("proj/feat/existing"));
    assert.equal(kept.desc, "Detailed agent summary");
    assert.equal(kept.descSource, "agent");

    const created = parseBranchRecord(store.hashes.get(BRANCH_HASH).get("proj/feat/new"));
    assert.equal(created.desc, "feat: add new feature");
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("CLI branch commands work end-to-end against mock Upstash and reject foreign flags before config", async () => {
  const badFlag = await runCli(["ctx", "list", "--status", "done"], {
    env: { ...process.env, CTXBIN_STORE_URL: "", CTXBIN_STORE_TOKEN: "" },
  });
  assert.equal(badFlag.status, 1);
  assert.match(badFlag.stderr, /CTXBIN_ERR INVALID_INPUT/);

  const badBranchFlag = await runCli(["branch", "list", "--all", "--project", "foo"], {
    env: { ...process.env, CTXBIN_STORE_URL: "", CTXBIN_STORE_TOKEN: "" },
  });
  assert.equal(badBranchFlag.status, 1);
  assert.match(badBranchFlag.stderr, /--all cannot be combined with --project/);

  const mock = await createMockUpstash();
  const tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-branch-cli-"));
  try {
    await fs.writeFile(path.join(tmpRepo, "package.json"), JSON.stringify({ name: "my-repo" }));
    initTempGitRepo(tmpRepo, "my-repo", "feat/branch-cli");

    const env = {
      ...process.env,
      CTXBIN_STORE_URL: mock.url,
      CTXBIN_STORE_TOKEN: "test-token",
    };

    const setRes = await runCli(["branch", "set", "--desc", "Implement branch CLI", "--by", "antigravity"], {
      cwd: tmpRepo,
      env,
    });
    assert.equal(setRes.status, 0, setRes.stderr);
    assert.match(setRes.stderr, /CTXBIN_OK: branch saved \(my-repo\/feat\/branch-cli\)/);

    const listJsonRes = await runCli(["branch", "list", "--json"], { cwd: tmpRepo, env });
    assert.equal(listJsonRes.status, 0, listJsonRes.stderr);
    const items = JSON.parse(listJsonRes.stdout);
    assert.equal(items.length, 1);
    assert.equal(items[0].key, "my-repo/feat/branch-cli");
    assert.equal(items[0].record.status, "active");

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

    const delRes = await runCli(["branch", "delete"], { cwd: tmpRepo, env });
    assert.equal(delRes.status, 0, delRes.stderr);

    const afterDel = await runCli(["branch", "list", "--json"], { cwd: tmpRepo, env });
    assert.equal(afterDel.status, 0);
    assert.deepEqual(JSON.parse(afterDel.stdout), []);
  } finally {
    await mock.close();
    await fs.rm(tmpRepo, { recursive: true, force: true });
  }
});

test("hardening: corrupt remote/pending JSON, detached HEAD, --no-flush pending badge, and description bounds", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-branch-harden-"));
  try {
    const store = createMemoryStore({
      branch: {
        "app/corrupt": "{not-json",
      },
    });
    await setBranch(store, "app/feat/ok", { desc: "한글 브랜치 설명 테스트" });

    // Corrupt record fails loadBranch deterministically
    await assert.rejects(
      () => loadBranch(store, "app/corrupt"),
      (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT"
    );

    // Corrupt pending file + corrupt remote entry are warned and skipped during listBranches
    const pendingDir = path.join(tmp, "ctxbin-pending");
    await fs.mkdir(pendingDir, { recursive: true });
    await fs.writeFile(path.join(pendingDir, "bad.json"), "{broken", "utf8");
    await writePendingBranch(tmp, "app/feat/local-only", {
      version: 1,
      status: "active",
      desc: "wip (src/a.ts)",
      descSource: "auto",
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
      by: "git-hook",
    });

    const warnings = [];
    const listed = await listBranches(store, {
      project: "app",
      gitCommonDir: tmp,
      noFlush: true,
      onWarning: (m) => warnings.push(m),
    });
    assert.equal(listed.length, 2);
    assert.ok(warnings.some((w) => w.includes("app/corrupt")));
    assert.ok(warnings.some((w) => w.includes("bad.json")));
    const localItem = listed.find((i) => i.key === "app/feat/local-only");
    assert.equal(localItem.pending, true);
    assert.match(formatBranchList(listed), /\[pending\]/);

    // Untracked branch done without --desc fails NOT_FOUND; with --desc succeeds
    await assert.rejects(
      () => markBranchDone(store, "app/feat/never-seen"),
      (err) => err instanceof CtxbinError && err.code === "NOT_FOUND"
    );
    const createdDone = await markBranchDone(store, "app/feat/never-seen", { desc: "Finished directly" });
    assert.equal(createdDone.record.status, "done");

    // Overlong description rejected
    await assert.rejects(
      () => setBranch(store, "app/feat/long", { desc: "a".repeat(501) }),
      (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT"
    );

    // Detached HEAD rejects auto-inferred branch key via CLI
    const repo = path.join(tmp, "repo");
    await fs.mkdir(repo);
    initTempGitRepo(repo, "repo", "main");
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    execFileSync("git", ["checkout", "--detach", sha], { cwd: repo, stdio: "ignore" });
    const detachedRes = await runCli(["branch", "set", "--desc", "Detached test"], {
      cwd: repo,
      env: { ...process.env, CTXBIN_STORE_URL: "http://127.0.0.1:1", CTXBIN_STORE_TOKEN: "t" },
    });
    assert.equal(detachedRes.status, 1);
    assert.match(detachedRes.stderr, /detached HEAD/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("review follow-up: scoped npm packages (@scope/pkg), HKEYS/HSETNX commands, best-effort ctx failure, doneAt preservation, and --project '' rejection", async () => {
  // H-1: scoped npm package parsing and filtering
  assert.deepEqual(splitBranchKey("@acme/web-app/feat/login"), {
    project: "@acme/web-app",
    branch: "feat/login",
  });
  assert.throws(() => validateBranchKey("@acme/web-app"), (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT");

  const mock = await createMockUpstash();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-scoped-"));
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

    // H-2: listBranches uses HKEYS ctx (never HGETALL ctx) and filters scoped project accurately
    mock.commands.length = 0;
    const scopedList = await listBranches(store, { project: "@acme/web-app" });
    assert.equal(scopedList.length, 1);
    assert.equal(scopedList[0].key, "@acme/web-app/feat/login");
    assert.equal(scopedList[0].project, "@acme/web-app");
    assert.equal(scopedList[0].branch, "feat/login");
    assert.equal(scopedList[0].record.by, "claude");
    assert.ok(mock.commands.some(([cmd, hash]) => cmd === "HKEYS" && hash === "ctx"));
    assert.ok(!mock.commands.some(([cmd, hash]) => cmd === "HGETALL" && hash === "ctx"));

    // M-1: flushPendingBranches uses atomic HSETNX
    await writePendingBranch(tmp, "@acme/web-app/feat/login", {
      version: 1,
      status: "active",
      desc: "stale hook draft",
      descSource: "auto",
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
      by: "git-hook",
    });
    mock.commands.length = 0;
    const flushed = await flushPendingBranches(store, tmp);
    assert.equal(flushed[0].action, "skipped-existing");
    assert.ok(mock.commands.some(([cmd, hash]) => cmd === "HSETNX" && hash === "branch"));

    // L-2: markBranchDone preserves existing doneAt on refinement and handles whitespace --by
    const d1 = new Date("2026-12-22T02:00:00.000Z");
    const d2 = new Date("2026-12-22T03:00:00.000Z");
    const firstDone = await markBranchDone(store, "@acme/web-app/feat/login", { now: d1 });
    assert.equal(firstDone.record.doneAt, d1.toISOString());
    const refinedDone = await markBranchDone(store, "@acme/web-app/feat/login", {
      desc: "OAuth login finalized",
      by: "   ",
      now: d2,
    });
    assert.equal(refinedDone.record.doneAt, d1.toISOString());
    assert.equal(refinedDone.record.descSource, "manual");

    // H-2: best-effort ctx check warns without failing branch list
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

    // M-5: empty --project "" rejected before config
    const emptyProj = await runCli(["branch", "list", "--project", ""], {
      env: { ...process.env, HOME: tmp, USERPROFILE: tmp, CTXBIN_STORE_URL: "", CTXBIN_STORE_TOKEN: "" },
    });
    assert.equal(emptyProj.status, 1);
    assert.match(emptyProj.stderr, /--project must not be empty/);
  } finally {
    await mock.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("review follow-up (M-6): createStore honors custom timeoutMs against stalled server", async () => {
  const sockets = new Set();
  const stalled = http.createServer((req) => {
    sockets.add(req.socket);
    // Intentionally never respond
  });
  await new Promise((resolve) => stalled.listen(0, "127.0.0.1", resolve));
  try {
    const store = createStore(`http://127.0.0.1:${stalled.address().port}`, "tok", { timeoutMs: 60 });
    await assert.rejects(
      () => store.get("branch", "proj/feat"),
      (err) => err instanceof CtxbinError && err.code === "NETWORK" && /timed out after 60ms/.test(err.message)
    );
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => stalled.close(resolve));
  }
});

test("PR #9 review (#5, #6, #7): done warning includes key, listBranches tolerates read-only flush error, and setBranch preserves pending createdAt", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-pr9-branch-"));
  try {
    const store = createMemoryStore();
    const t0 = "2026-12-20T09:00:00.000Z";
    const t1 = new Date("2026-12-22T12:00:00.000Z");

    // #7: setBranch preserves pending draft's createdAt
    await writePendingBranch(tmp, "proj/feat/from-pending", {
      version: 1,
      status: "active",
      desc: "wip (src/a.ts)",
      descSource: "auto",
      createdAt: t0,
      updatedAt: t0,
      by: "git-hook",
    });
    const updated = await setBranch(store, "proj/feat/from-pending", {
      desc: "Proper summary after offline commit",
      by: "claude",
      gitCommonDir: tmp,
      now: t1,
    });
    assert.equal(updated.createdAt, t0);
    assert.equal(updated.updatedAt, t1.toISOString());

    // #5: branch done warning includes the exact branch key
    await setBranch(store, "proj/feat/auto-key", {
      desc: "wip (src/b.ts)",
      by: "git-hook",
      descSource: "auto",
    });
    const doneWarnings = [];
    await markBranchDone(store, "proj/feat/auto-key", {
      onWarning: (m) => doneWarnings.push(m),
    });
    assert.equal(doneWarnings.length, 1);
    assert.match(doneWarnings[0], /ctxbin branch done proj\/feat\/auto-key --desc/);

    // #6: branch list succeeds even when store rejects writes (read-only token) during best-effort flush
    await writePendingBranch(tmp, "proj/feat/ro-pending", {
      version: 1,
      status: "active",
      desc: "wip (src/ro.ts)",
      descSource: "auto",
      createdAt: t0,
      updatedAt: t0,
      by: "git-hook",
    });
    const readOnlyStore = {
      ...store,
      async set() {
        throw new Error("NOPERM read-only token");
      },
      async setIfAbsent() {
        throw new Error("NOPERM read-only token");
      },
    };
    const listWarnings = [];
    const listed = await listBranches(readOnlyStore, {
      project: "proj",
      gitCommonDir: tmp,
      onWarning: (m) => listWarnings.push(m),
    });
    assert.ok(listWarnings.some((w) => w.includes("unable to flush pending branches")));
    const roItem = listed.find((i) => i.key === "proj/feat/ro-pending");
    assert.ok(roItem);
    assert.equal(roItem.pending, true);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
