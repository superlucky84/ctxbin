const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { backupResources, parseResourceBackup, readResourceBackup, restoreResources,
  syncSourceId, createSkillpackFromDir, createSkillrefValue, CtxbinError } = require("../dist/index.js");

const sourceId = syncSourceId("https://backup-store.invalid");
function memoryStore(skill = [], agent = []) {
  const data = { skill: new Map(skill), agent: new Map(agent) };
  const calls = [];
  const check = (command, resource, field) => {
    assert.ok(resource === "skill" || resource === "agent", "backup/restore must never access ctx");
    calls.push([command, resource, field]);
  };
  return {
    data, calls,
    async list(resource) { check("list", resource); return [...data[resource]].map(([field, value]) => ({ field, value })); },
    async get(resource, field) { check("get", resource, field); return data[resource].get(field) ?? null; },
    async set(resource, field, value) { check("set", resource, field); data[resource].set(field, value); },
    async delete(resource, field) { check("delete", resource, field); data[resource].delete(field); },
  };
}
const state = store => ({ skill: [...store.data.skill], agent: [...store.data.agent] });
const writes = store => store.calls.filter(([command]) => command === "set" || command === "delete");
async function fixture(t, store = memoryStore()) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-backup-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return { dir, store, file: path.join(dir, "backups", "resources.json") };
}
async function capture(t, store) {
  const opts = await fixture(t, store);
  await backupResources(store, { file: opts.file, sourceId });
  return { ...opts, backup: await readResourceBackup(opts.file) };
}

test("backup preserves raw metadata, frontmatter, packs, refs, and arbitrary Redis fields", async t => {
  const opts = await fixture(t);
  const packDir = path.join(opts.dir, "input-pack");
  await fs.mkdir(packDir);
  await fs.writeFile(path.join(packDir, "SKILL.md"), "Pack rules");
  await fs.writeFile(path.join(packDir, "asset.txt"), "Important asset");
  const pack = await createSkillpackFromDir(packDir);
  const ref = createSkillrefValue("https://github.com/example/source", "skills/example");
  const metadata = 'ctxbin-meta@1\n{"savedAt":"original","by":"author"}\n---\n---\nname: reviewer\ndescription: Review after implementation.\n---\nRules\r\n';
  const store = memoryStore([["pack", pack], ["ref", ref], ["__proto__", "---\ninvalid YAML"], ["", ""]],
    [["folder/legacy", metadata], ["constructor", "Original rules"]]);
  const fetch = global.fetch;
  global.fetch = async () => assert.fail("backup must not download skillref content");
  try {
    const result = await backupResources(store, { file: opts.file, sourceId });
    assert.equal(result.skills, 4);
    assert.equal(result.agents, 2);
    const backup = await readResourceBackup(opts.file);
    assert.equal(backup.sourceId, sourceId);
    assert.deepEqual(new Map(backup.resources.skill.map(({ field, value }) => [field, value])), store.data.skill);
    assert.deepEqual(new Map(backup.resources.agent.map(({ field, value }) => [field, value])), store.data.agent);
    assert.deepEqual(store.calls.map(([command, hash]) => [command, hash]), [["list", "skill"], ["list", "agent"]]);
    assert.equal(writes(store).length, 0);
    assert.equal((await fs.readFile(opts.file, "utf8")).includes("https://backup-store.invalid"), false);
    if (process.platform !== "win32") assert.equal((await fs.stat(opts.file)).mode & 0o777, 0o600);
    const recovered = memoryStore();
    await restoreResources(recovered, backup);
    assert.deepEqual(recovered.data, store.data);
  } finally { global.fetch = fetch; }
});

test("empty backups restore without remote reads or writes", async t => {
  const { backup } = await capture(t, memoryStore());
  const target = memoryStore([["keep", "Unrelated"]]);
  assert.deepEqual(await restoreResources(target, backup), []);
  assert.deepEqual(target.calls, []);
  assert.equal(target.data.skill.get("keep"), "Unrelated");
});

test("existing backups require force and failed captures preserve previous bytes", async t => {
  const store = memoryStore([["workflow", "Original"]]);
  const opts = await capture(t, store);
  const original = await fs.readFile(opts.file);
  store.calls.length = 0;
  store.data.skill.set("workflow", "Changed");
  await assert.rejects(backupResources(store, { file: opts.file, sourceId }),
    err => err.code === "INVALID_INPUT" && /already exists/.test(err.message));
  assert.deepEqual(store.calls, []);
  assert.deepEqual(await fs.readFile(opts.file), original);
  const list = store.list;
  store.list = hash => hash === "agent" ? Promise.reject(new Error("capture failed")) : list(hash);
  await assert.rejects(backupResources(store, { file: opts.file, sourceId, force: true }), /capture failed/);
  assert.deepEqual(await fs.readFile(opts.file), original);
  store.list = list;
  await backupResources(store, { file: opts.file, sourceId, force: true });
  assert.equal((await readResourceBackup(opts.file)).resources.skill[0].value, "Changed");
});

test("force preserves valid backups when source changes or either resource unexpectedly empties", async t => {
  const store = memoryStore([["workflow", "Original"]], [["reviewer", "Rules"]]);
  const opts = await capture(t, store);
  const original = await fs.readFile(opts.file);
  await assert.rejects(backupResources(store, { file: opts.file,
    sourceId: syncSourceId("https://another-store.invalid"), force: true }),
    err => err.code === "INVALID_INPUT" && /another store/.test(err.message));
  assert.deepEqual(await fs.readFile(opts.file), original);
  for (const resource of ["skill", "agent"]) {
    const saved = store.data[resource];
    store.data[resource] = new Map();
    await assert.rejects(backupResources(store, { file: opts.file, sourceId, force: true }),
      err => err.code === "INVALID_INPUT" && err.message.includes(`nonempty ${resource}`));
    assert.deepEqual(await fs.readFile(opts.file), original);
    store.data[resource] = saved;
  }
  const emptyFile = path.join(opts.dir, "empty.json");
  await backupResources(memoryStore(), { file: emptyFile, sourceId });
  assert.equal((await readResourceBackup(emptyFile)).resources.skill.length, 0);
  const corrupt = path.join(opts.dir, "corrupt.json");
  await fs.writeFile(corrupt, "invalid old file");
  await backupResources(store, { file: corrupt, sourceId, force: true });
  assert.equal((await readResourceBackup(corrupt)).resources.skill[0].value, "Original");
});

test("force replacement rechecks a backup changed while staging", async t => {
  const opts = await capture(t, memoryStore([["workflow", "Original"]]));
  const foreign = { ...opts.backup, sourceId: syncSourceId("https://another-store.invalid") };
  const bytes = JSON.stringify(foreign);
  const open = fs.open;
  fs.open = async (...args) => {
    const handle = await open(...args);
    if (String(args[0]).includes(".ctxbin-backup-")) {
      const writeFile = handle.writeFile.bind(handle);
      handle.writeFile = async (...writeArgs) => {
        await writeFile(...writeArgs);
        await fs.writeFile(opts.file, bytes);
      };
    }
    return handle;
  };
  try { await assert.rejects(backupResources(opts.store, { file: opts.file, sourceId, force: true }), /another store/); }
  finally { fs.open = open; }
  assert.equal(await fs.readFile(opts.file, "utf8"), bytes);
  assert.deepEqual(await fs.readdir(path.dirname(opts.file)), ["resources.json"]);
});

test("unsupported hard links have actionable errors and explicit force uses staged rename", async t => {
  const opts = await fixture(t, memoryStore([["workflow", "Rules"]]));
  const link = fs.link;
  let attempts = 0;
  fs.link = async () => { attempts++; throw Object.assign(new Error("unsupported"), { code: "ENOTSUP" }); };
  try {
    await assert.rejects(backupResources(opts.store, { file: opts.file, sourceId }),
      err => err.code === "IO" && /--force.*rename/.test(err.message));
    await assert.rejects(fs.stat(opts.file), err => err.code === "ENOENT");
    await backupResources(opts.store, { file: opts.file, sourceId, force: true });
    assert.equal((await readResourceBackup(opts.file)).resources.skill[0].value, "Rules");
    assert.equal(attempts, 1);
  } finally { fs.link = link; }
});

test("backup accepts a BOM and capture/restore ordering is independent of locale", async t => {
  const keys = ["z", "ä", "A", "a", "Å", "Z"];
  const opts = await fixture(t, memoryStore(keys.map(key => [key, `Value for ${key}`])));
  const localeCompare = String.prototype.localeCompare;
  String.prototype.localeCompare = () => assert.fail("snapshot order must not depend on locale");
  try {
    await backupResources(opts.store, { file: opts.file, sourceId });
    const raw = await fs.readFile(opts.file, "utf8");
    await fs.writeFile(opts.file, "\uFEFF" + raw);
    const backup = await readResourceBackup(opts.file);
    assert.deepEqual(backup.resources.skill.map(entry => entry.field), [...keys].sort());
    assert.deepEqual(parseResourceBackup(raw), backup);
    const actions = await restoreResources(memoryStore(), backup);
    assert.deepEqual(actions.map(item => item.name), [...keys].sort());
  } finally { String.prototype.localeCompare = localeCompare; }
});

test("backup refuses symlinks and directories and preserves old files on publication failure", async t => {
  const opts = await capture(t, memoryStore([["workflow", "Original"]]));
  const original = await fs.readFile(opts.file);
  const link = path.join(opts.dir, "link.json");
  await fs.symlink(opts.file, link, "file");
  for (const file of [link, opts.dir]) {
    await assert.rejects(backupResources(opts.store, { file, sourceId, force: true }), err => err.code === "INVALID_PATH");
  }
  const rename = fs.rename;
  fs.rename = async () => { throw new Error("publication fault"); };
  try { await assert.rejects(backupResources(opts.store, { file: opts.file, sourceId, force: true }), /publication fault/); }
  finally { fs.rename = rename; }
  assert.deepEqual(await fs.readFile(opts.file), original);
  assert.deepEqual(await fs.readdir(path.dirname(opts.file)), ["resources.json"]);
});

test("backup exclusive publication preserves a concurrently created destination", async t => {
  const opts = await fixture(t, memoryStore([["workflow", "Rules"]]));
  const link = fs.link;
  fs.link = async (from, to) => {
    await fs.writeFile(to, "Concurrent backup");
    return link(from, to);
  };
  try { await assert.rejects(backupResources(opts.store, { file: opts.file, sourceId }), err => err.code === "EEXIST"); }
  finally { fs.link = link; }
  assert.equal(await fs.readFile(opts.file, "utf8"), "Concurrent backup");
  assert.deepEqual(await fs.readdir(path.dirname(opts.file)), ["resources.json"]);
});

test("backup cleanup failure reports a warning without changing successful publication", async t => {
  const opts = await fixture(t, memoryStore([["workflow", "Rules"]]));
  const rm = fs.rm;
  const write = process.stderr.write;
  const warnings = [];
  fs.rm = async (file, ...args) => String(file).includes(".ctxbin-backup-") ? Promise.reject(new Error("cleanup fault")) : rm(file, ...args);
  process.stderr.write = message => { warnings.push(String(message)); return true; };
  try {
    await backupResources(opts.store, { file: opts.file, sourceId });
    assert.equal((await readResourceBackup(opts.file)).resources.skill[0].value, "Rules");
  } finally { fs.rm = rm; process.stderr.write = write; }
  assert.ok(warnings.some(message => message.startsWith("CTXBIN_WARN:")));
});

test("backup schema, duplicate fields, and checksum are validated before store reads", async t => {
  const { backup } = await capture(t, memoryStore([["workflow", "Original"]]));
  const target = memoryStore();
  const variants = [null, {}, { ...backup, version: 3 }, { ...backup, createdAt: "invalid" },
    { ...backup, sourceId: "invalid" }, { ...backup, resources: { skill: [] } },
    { ...backup, resources: { ...backup.resources, ctx: [] } },
    { ...backup, resources: { ...backup.resources, skill: [{ field: "workflow", value: 1 }] } },
    { ...backup, resources: { ...backup.resources, skill: [backup.resources.skill[0], backup.resources.skill[0]] } },
    { ...backup, resources: { ...backup.resources, skill: [{ field: "workflow", value: "Tampered" }] } }];
  assert.throws(() => parseResourceBackup("{"), /valid JSON/);
  for (const variant of variants) {
    await assert.rejects(restoreResources(target, variant), err => err.code === "INVALID_INPUT");
  }
  assert.deepEqual(target.calls, []);
});

test("restore preview, conflicts, force, exact values, unrelated names, and repeat no-ops", async t => {
  const { backup } = await capture(t, memoryStore([["alpha", ""], ["beta", "Backup"]], [["reviewer", "Raw rules"]]));
  const target = memoryStore([["beta", "Conflict"], ["unrelated", "Keep"]], [["reviewer", "Raw rules"]]);
  const before = state(target);
  const preview = await restoreResources(target, backup, { dryRun: true });
  assert.deepEqual(preview.map(({ action }) => action), ["create", "replace", "unchanged"]);
  assert.deepEqual(state(target), before);
  await assert.rejects(restoreResources(target, backup), /use --force/);
  assert.equal(writes(target).length, 0, "reject all conflicts before creating a missing entry");
  await restoreResources(target, backup, { force: true });
  assert.equal(target.data.skill.get("alpha"), "");
  assert.equal(target.data.skill.get("beta"), "Backup");
  assert.equal(target.data.skill.get("unrelated"), "Keep");
  target.calls.length = 0;
  assert.ok((await restoreResources(target, backup)).every(item => item.action === "unchanged"));
  assert.equal(writes(target).length, 0);
});

test("restore rolls back prior and ambiguous failed writes while retaining the backup", async t => {
  const opts = await capture(t, memoryStore([["alpha", "Created"], ["beta", "Restored"]]));
  const target = memoryStore([["beta", "Original"], ["unrelated", "Keep"]]);
  const before = state(target);
  const set = target.set;
  target.set = async (hash, field, value) => {
    await set(hash, field, value);
    if (field === "beta" && value === "Restored") throw new Error("response lost after write");
  };
  await assert.rejects(restoreResources(target, opts.backup, { force: true }), /response lost after write/);
  assert.deepEqual(state(target), before);
  assert.deepEqual(await readResourceBackup(opts.file), opts.backup);
});

test("restore guards concurrent changes and reports incomplete rollback without overwriting third parties", async t => {
  const { backup } = await capture(t, memoryStore([["alpha", "Created"], ["beta", "Restored"]]));
  const target = memoryStore([["beta", "Original"]]);
  const get = target.get;
  target.get = async (hash, field) => {
    if (field === "beta") target.data.skill.set("beta", "Concurrent writer");
    return get(hash, field);
  };
  await assert.rejects(restoreResources(target, backup, { force: true }), /changed during restore/);
  assert.equal(target.data.skill.has("alpha"), false);
  assert.equal(target.data.skill.get("beta"), "Concurrent writer");
  const target2 = memoryStore();
  const set2 = target2.set;
  target2.set = async (hash, field, value) => {
    if (field === "beta") {
      target2.data.skill.set("alpha", "Concurrent writer");
      throw new Error("apply fault");
    }
    return set2(hash, field, value);
  };
  await assert.rejects(restoreResources(target2, backup), err => err.code === "IO" && /rollback incomplete/.test(err.message));
  assert.equal(target2.data.skill.get("alpha"), "Concurrent writer");
});

test("restore preserves NETWORK errors and stops rollback at the first network failure", async t => {
  const keys = Array.from({ length: 50 }, (_, index) => `key-${String(index).padStart(2, "0")}`);
  const { backup } = await capture(t, memoryStore(keys.map(key => [key, key])));
  const target = memoryStore();
  const set = target.set, get = target.get;
  let outage = false, rollbackRequests = 0;
  target.set = async (...args) => {
    await set(...args);
    if (args[1] === keys.at(-1)) {
      outage = true;
      throw new CtxbinError("NETWORK", "apply response lost");
    }
  };
  target.get = async (...args) => {
    if (outage) { rollbackRequests++; throw new CtxbinError("NETWORK", "rollback timed out"); }
    return get(...args);
  };
  await assert.rejects(restoreResources(target, backup), err => {
    assert.equal(err.code, "NETWORK");
    assert.match(err.message, /^apply response lost; restore rollback incomplete/);
    assert.match(err.message, /rollback stopped after NETWORK/);
    assert.doesNotMatch(err.message, /CTXBIN_ERR/);
    for (const key of keys) assert.ok(err.message.includes(JSON.stringify(key)), key);
    return true;
  });
  assert.equal(rollbackRequests, 1, "an outage must not incur one timeout per attempted key");
  assert.equal(target.data.skill.size, 50);
});

function runCli(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, "..", "dist", "cli.js"), ...args], { env });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => stdout += chunk);
    child.stderr.on("data", chunk => stderr += chunk);
    child.on("error", reject);
    child.on("close", status => resolve({ status, stdout, stderr }));
  });
}

test("backup/restore CLI validates flags and corrupt input before configuration access", async t => {
  const opts = await fixture(t);
  const env = { ...process.env, CTXBIN_STORE_URL: "invalid", CTXBIN_STORE_TOKEN: "test" };
  for (const args of [["backup"], ["restore"], ["backup", "extra", "--file", opts.file],
    ["backup", "--file", opts.file, "--dry-run"], ["backup", "--file", opts.file, "--target", "all"],
    ["restore", "--file", opts.file, "--prune"], ["restore", "--file", opts.file, "--skill", "workflow"]]) {
    const result = await runCli(args, env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /CTXBIN_ERR INVALID_INPUT/);
    assert.doesNotMatch(result.stderr, /CTXBIN_ERR NETWORK/);
  }
  const bad = path.join(opts.dir, "bad.json");
  await fs.writeFile(bad, "{}");
  const result = await runCli(["restore", "--file", bad], env);
  assert.match(result.stderr, /invalid ctxbin backup schema/);
  assert.doesNotMatch(result.stderr, /CTXBIN_ERR NETWORK/);
});

test("CLI backup rejects malformed store snapshots instead of replacing an existing backup with empty data", async t => {
  const opts = await capture(t, memoryStore([["workflow", "Original"]]));
  const original = await fs.readFile(opts.file);
  let reply = {};
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(reply)); });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = { ...process.env, CTXBIN_STORE_URL: `http://127.0.0.1:${server.address().port}`, CTXBIN_STORE_TOKEN: "test-token" };
  for (reply of [{}, { result: null }, { result: false }, { result: 0 }]) {
    const result = await runCli(["backup", "--file", opts.file, "--force"], env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /CTXBIN_ERR NETWORK/);
    assert.deepEqual(await fs.readFile(opts.file), original);
  }
});

test("CLI restore reports one NETWORK prefix and stops requests when rollback cannot reach the store", async t => {
  const opts = await capture(t, memoryStore([["alpha", "One"], ["beta", "Two"]]));
  let outage = false, rollbackRequests = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", () => {
      const [command, , field] = JSON.parse(Buffer.concat(chunks));
      if (outage || (command === "HSET" && field === "beta")) {
        if (outage) rollbackRequests++;
        outage = true;
        res.statusCode = 503;
        res.end("store unavailable");
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ result: command === "HGETALL" ? [] : command === "HGET" ? null : 1 }));
    });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = { ...process.env, CTXBIN_STORE_URL: `http://127.0.0.1:${server.address().port}`, CTXBIN_STORE_TOKEN: "test-token" };
  const result = await runCli(["restore", "--file", opts.file], env);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^CTXBIN_ERR NETWORK:/);
  assert.equal((result.stderr.match(/CTXBIN_ERR/g) || []).length, 1);
  assert.match(result.stderr, /rollback incomplete.*skill:"beta".*skill:"alpha"/);
  assert.equal(rollbackRequests, 1);
});

test("CLI backup and restore recover original remote data after loss without native installation", async t => {
  const originalAgent = 'ctxbin-meta@1\n{"savedAt":"original","by":"author"}\n---\n---\nname: reviewer\ndescription: Review after implementation.\n---\nRules\n';
  const store = memoryStore([["workflow", "Original skill"], ["empty", ""]], [["reviewer", originalAgent]]);
  const opts = await fixture(t, store);
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", chunk => chunks.push(chunk));
    req.on("end", async () => {
      const [command, hash, field, value] = JSON.parse(Buffer.concat(chunks));
      let result;
      if (command === "HGETALL") result = (await store.list(hash)).flatMap(entry => [entry.field, entry.value]);
      else if (command === "HGET") result = await store.get(hash, field);
      else if (command === "HSET") { await store.set(hash, field, value); result = 1; }
      else if (command === "HDEL") { await store.delete(hash, field); result = 1; }
      else assert.fail(`unexpected command ${command}`);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ result }));
    });
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, CTXBIN_STORE_URL: url, CTXBIN_STORE_TOKEN: "backup-test-token", CTXBIN_QUIET: "0" };
  const saved = await runCli(["backup", "--file", opts.file], env);
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stdout, /^backup\t/);
  assert.match(saved.stderr, /CTXBIN_OK: backup saved/);
  const raw = await fs.readFile(opts.file, "utf8");
  assert.equal(raw.includes(url), false);
  assert.equal(raw.includes("backup-test-token"), false);
  store.data.skill.clear(); store.data.agent.clear();
  store.data.skill.set("unrelated", "Keep");
  const before = state(store);
  const preview = await runCli(["restore", "--file", opts.file, "--dry-run"], env);
  assert.equal(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /^dry-run\tcreate\tskill\t/);
  assert.deepEqual(state(store), before);
  const restored = await runCli(["restore", "--file", opts.file], env);
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(store.data.skill.get("workflow"), "Original skill");
  assert.equal(store.data.skill.get("empty"), "");
  assert.equal(store.data.agent.get("reviewer"), originalAgent);
  assert.equal(store.data.skill.get("unrelated"), "Keep");
  const loaded = await runCli(["agent", "load", "reviewer"], env);
  assert.match(loaded.stdout, /^---\nname: reviewer\ndescription:/);
  assert.equal(loaded.stdout.includes("ctxbin-meta@1"), false);
  assert.deepEqual(await fs.readdir(opts.dir), ["backups"]);
});

function fullMemoryStore({ skill = [], agent = [], branch = [], ctx = [] } = {}) {
  const data = {
    skill: new Map(skill),
    agent: new Map(agent),
    branch: new Map(branch),
    ctx: new Map(ctx),
  };
  const calls = [];
  return {
    data,
    calls,
    async list(resource) {
      calls.push(["list", resource]);
      return [...data[resource]].map(([field, value]) => ({ field, value }));
    },
    async get(resource, field) {
      calls.push(["get", resource, field]);
      return data[resource].get(field) ?? null;
    },
    async set(resource, field, value) {
      calls.push(["set", resource, field]);
      data[resource].set(field, value);
    },
    async delete(resource, field) {
      calls.push(["delete", resource, field]);
      data[resource].delete(field);
    },
  };
}

test("v2 backup (--all and --include) captures branch/ctx and restore --only touches selected hashes only", async t => {
  const branchJson = JSON.stringify({
    version: 1,
    status: "active",
    desc: "Viewer backup support",
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T01:00:00.000Z",
    by: "antigravity",
  });
  const ctxRaw = 'ctxbin-meta@1\n{"savedAt":"2026-12-30T01:00:00.000Z","by":"claude"}\n---\n# summary\nKeep exact body\n';
  const store = fullMemoryStore({
    skill: [["s1", "# Skill 1"]],
    agent: [["a1", "# Agent 1"]],
    branch: [["ctxbin/feat/backup", branchJson]],
    ctx: [["ctxbin/feat/backup", ctxRaw]],
  });

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-backup-v2-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  // --all writes v2 with all 4 resources
  const fullFile = path.join(dir, "full.json");
  const fullRes = await backupResources(store, { file: fullFile, sourceId, all: true });
  assert.equal(fullRes.version, 2);
  assert.deepEqual(fullRes.counts, { skill: 1, agent: 1, branch: 1, ctx: 1 });
  const parsedFull = await readResourceBackup(fullFile);
  assert.equal(parsedFull.version, 2);
  assert.deepEqual(Object.keys(parsedFull.resources), ["skill", "agent", "branch", "ctx"]);

  // --include branch --include ctx writes v2 with ONLY branch & ctx and never reads skill/agent
  store.calls.length = 0;
  const workFile = path.join(dir, "work.json");
  const workRes = await backupResources(store, {
    file: workFile,
    sourceId,
    include: ["ctx", "branch", "ctx"], // duplicates deduplicated and canonically ordered
  });
  assert.equal(workRes.version, 2);
  assert.deepEqual(workRes.counts, { branch: 1, ctx: 1 });
  assert.deepEqual(
    store.calls.map(([cmd, hash]) => [cmd, hash]),
    [["list", "branch"], ["list", "ctx"]]
  );
  const parsedWork = await readResourceBackup(workFile);
  assert.deepEqual(Object.keys(parsedWork.resources), ["branch", "ctx"]);

  // Restore --only branch from full.json touches ONLY branch hash
  const target = fullMemoryStore({
    skill: [["keep-skill", "Untouched"]],
    ctx: [["ctxbin/feat/backup", "Newer local ctx"]],
  });
  const actions = await restoreResources(target, parsedFull, { only: ["branch"] });
  assert.deepEqual(actions, [{ action: "create", resource: "branch", name: "ctxbin/feat/backup" }]);
  assert.equal(target.data.branch.get("ctxbin/feat/backup"), branchJson);
  assert.equal(target.data.ctx.get("ctxbin/feat/backup"), "Newer local ctx");
  assert.equal(target.data.skill.has("s1"), false);
  assert.ok(target.calls.every(([, hash]) => hash === "branch"));

  // Requesting a resource absent from partial v2 fails before remote access
  target.calls.length = 0;
  await assert.rejects(
    () => restoreResources(target, parsedWork, { only: ["skill"] }),
    err => err instanceof CtxbinError && err.code === "INVALID_INPUT" && err.message.includes("does not contain resource: skill")
  );
  assert.deepEqual(target.calls, []);
});

test("hardening: v2 schema validation, v1/v2 force guards, BOM, and branch/ctx rollback", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-backup-v2-hardening-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const store = fullMemoryStore({
    skill: [["s1", "Skill"]],
    agent: [["a1", "Agent"]],
    branch: [["proj/b1", '{"version":1,"status":"active","desc":"d","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}']],
    ctx: [["proj/b1", "ctx body"]],
  });

  // Invalid v2 schemas, checksum mismatch, duplicate branch/ctx fields, and prototype resource keys rejected
  const validWorkFile = path.join(dir, "valid-work.json");
  await backupResources(store, { file: validWorkFile, sourceId, include: ["branch", "ctx"] });
  const validWork = await readResourceBackup(validWorkFile);

  for (const bad of [
    JSON.stringify({ format: "ctxbin-backup", version: 2, createdAt: "2026-12-30T00:00:00Z", sourceId, resources: {}, checksum: "0".repeat(64) }),
    JSON.stringify({ format: "ctxbin-backup", version: 2, createdAt: "2026-12-30T00:00:00Z", sourceId, resources: { unknown: [] }, checksum: "0".repeat(64) }),
    JSON.stringify({ format: "ctxbin-backup", version: 2, createdAt: "2026-12-30T00:00:00Z", sourceId, resources: { constructor: [] }, checksum: "0".repeat(64) }),
    `{"format":"ctxbin-backup","version":2,"createdAt":"2026-12-30T00:00:00Z","sourceId":${JSON.stringify(sourceId)},"resources":{"__proto__":[],"skill":[]},"checksum":"${"0".repeat(64)}"}`,
    JSON.stringify({ format: "ctxbin-backup", version: 1, createdAt: "2026-12-30T00:00:00Z", sourceId, resources: { skill: [], agent: [], branch: [] }, checksum: "0".repeat(64) }),
    JSON.stringify({ ...validWork, resources: { ...validWork.resources, branch: [{ field: "proj/b1", value: "tampered" }] } }),
    JSON.stringify({ ...validWork, resources: { ...validWork.resources, branch: [validWork.resources.branch[0], validWork.resources.branch[0]] } }),
    JSON.stringify({ ...validWork, resources: { ...validWork.resources, ctx: [validWork.resources.ctx[0], validWork.resources.ctx[0]] } }),
  ]) {
    assert.throws(() => parseResourceBackup(bad), err => err.code === "INVALID_INPUT");
  }

  // Reversed JSON key order ({ ctx, branch }) still validates canonically against v2 checksum
  const reversedJson = JSON.stringify({
    format: validWork.format,
    version: validWork.version,
    createdAt: validWork.createdAt,
    sourceId: validWork.sourceId,
    resources: { ctx: validWork.resources.ctx, branch: validWork.resources.branch },
    checksum: validWork.checksum,
  });
  assert.deepEqual(Object.keys(parseResourceBackup(reversedJson).resources), ["branch", "ctx"]);

  // v1 -> v2 upgrade with --force --all allowed when skill/agent remain non-empty
  const file = path.join(dir, "upgrade.json");
  await backupResources(store, { file, sourceId });
  assert.equal((await readResourceBackup(file)).version, 1);
  await backupResources(store, { file, sourceId, force: true, all: true });
  assert.equal((await readResourceBackup(file)).version, 2);

  // UTF-8 BOM accepted on v2
  const rawV2 = await fs.readFile(file, "utf8");
  assert.equal(parseResourceBackup("\uFEFF" + rawV2).version, 2);

  // Dropping/omitting or emptying a populated resource (branch/ctx) on --force is refused
  await assert.rejects(
    () => backupResources(store, { file, sourceId, force: true }), // default v1 omits branch & ctx
    err => err.code === "INVALID_INPUT" && err.message.includes("nonempty branch")
  );
  const emptyBranchStore = fullMemoryStore({
    skill: [["s1", "Skill"]],
    agent: [["a1", "Agent"]],
    ctx: [["proj/b1", "ctx body"]],
  });
  await assert.rejects(
    () => backupResources(emptyBranchStore, { file, sourceId, force: true, all: true }),
    err => err.code === "INVALID_INPUT" && err.message.includes("nonempty branch")
  );

  // restore --only conflict requires --force and replaces only selected resource while keeping unselected conflict intact
  const parsed = await readResourceBackup(file);
  const conflictTarget = fullMemoryStore({
    branch: [["proj/b1", "conflicting-branch"]],
    ctx: [["proj/b1", "conflicting-ctx"]],
  });
  await assert.rejects(
    () => restoreResources(conflictTarget, parsed, { only: ["branch"] }),
    err => err instanceof CtxbinError && err.code === "INVALID_INPUT" && err.message.includes("use --force")
  );
  assert.equal(conflictTarget.data.branch.get("proj/b1"), "conflicting-branch");
  await restoreResources(conflictTarget, parsed, { only: ["branch"], force: true });
  assert.equal(conflictTarget.data.branch.get("proj/b1"), store.data.branch.get("proj/b1"));
  assert.equal(conflictTarget.data.ctx.get("proj/b1"), "conflicting-ctx");

  // Rollback works across branch and ctx when second write fails
  const flakyTarget = fullMemoryStore();
  const origSet = flakyTarget.set.bind(flakyTarget);
  flakyTarget.set = async (resource, field, value) => {
    if (resource === "ctx") throw new CtxbinError("NETWORK", "simulated ctx write failure");
    return origSet(resource, field, value);
  };
  await assert.rejects(
    () => restoreResources(flakyTarget, parsed, { only: ["branch", "ctx"] }),
    err => err instanceof CtxbinError && err.code === "NETWORK"
  );
  // Branch write must have been rolled back
  assert.equal(flakyTarget.data.branch.size, 0);
});

test("CLI v2 backup/restore end-to-end, flag isolation, and bundled help/skill discovery", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-backup-v2-cli-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const badEnv = { ...process.env, CTXBIN_STORE_URL: "invalid", CTXBIN_STORE_TOKEN: "test" };

  // Flag validation & isolation before file/config access
  for (const args of [
    ["backup", "--file", path.join(dir, "x.json"), "--all", "--include", "branch"],
    ["backup", "--file", path.join(dir, "x.json"), "--include", "invalid"],
    ["backup", "--file", path.join(dir, "x.json"), "--only", "branch"],
    ["restore", "--file", path.join(dir, "nonexistent.json"), "--only", "bogus"],
    ["restore", "--file", path.join(dir, "x.json"), "--include", "branch"],
    ["restore", "--file", path.join(dir, "x.json"), "--all"],
    ["ctx", "list", "--include", "branch"],
    ["ctx", "list", "--only", "ctx"],
    ["ctx", "list", "--all"],
    ["agent", "list", "--include", "agent"],
    ["skill", "list", "--only", "skill"],
    ["sync", "--target", "claude", "--include", "skill"],
    ["agents", "install", "--only", "skill"],
    ["viewer", "--include", "branch"],
    ["branch", "list", "--only", "branch"],
    ["help", "--include", "branch"],
    ["init", "--only", "ctx"],
  ]) {
    const res = await runCli(args, badEnv);
    assert.equal(res.status, 1, `expected failure for ${args.join(" ")}`);
    assert.match(res.stderr, /CTXBIN_ERR INVALID_INPUT/);
    assert.doesNotMatch(res.stderr, /CTXBIN_ERR NETWORK/);
    assert.doesNotMatch(res.stderr, /ENOENT/);
  }

  // Full end-to-end CLI backup --all + --include + restore --only against mock Upstash (including skillpack & skillref)
  const packDir = path.join(dir, "pack-src");
  await fs.mkdir(packDir);
  await fs.writeFile(path.join(packDir, "SKILL.md"), "# Packed Skill\n");
  const packVal = await createSkillpackFromDir(packDir);
  const refVal = createSkillrefValue("https://github.com/superlucky84/ctxbin", "skills/ctxbin");
  const branchJson = JSON.stringify({
    version: 1,
    status: "done",
    desc: "Shipped backup v2",
    createdAt: "2026-12-30T00:00:00.000Z",
    updatedAt: "2026-12-30T02:00:00.000Z",
    doneAt: "2026-12-30T02:00:00.000Z",
    by: "antigravity",
  });
  const ctxRaw = 'ctxbin-meta@1\n{"savedAt":"2026-12-30T02:00:00.000Z","by":"antigravity"}\n---\n# summary\nAll backed up\n';
  const store = fullMemoryStore({
    skill: [["s-pack", packVal], ["s-ref", refVal]],
    agent: [["a1", "# A1"]],
    branch: [["ctxbin/feat/backup", branchJson]],
    ctx: [["ctxbin/feat/backup", ctxRaw]],
  });

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const [command, hash, field, value] = JSON.parse(Buffer.concat(chunks));
      let result;
      if (command === "HGETALL") result = (await store.list(hash)).flatMap((e) => [e.field, e.value]);
      else if (command === "HGET") result = await store.get(hash, field);
      else if (command === "HSET") { await store.set(hash, field, value); result = 1; }
      else if (command === "HDEL") { await store.delete(hash, field); result = 1; }
      else assert.fail(`unexpected command ${command}`);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ result }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); }));

  const env = {
    ...process.env,
    CTXBIN_STORE_URL: `http://127.0.0.1:${server.address().port}`,
    CTXBIN_STORE_TOKEN: "tok",
    CTXBIN_QUIET: "0",
  };

  const fullFile = path.join(dir, "full.json");
  const saveAll = await runCli(["backup", "--all", "--file", fullFile], env);
  assert.equal(saveAll.status, 0, saveAll.stderr);
  assert.match(saveAll.stdout, /^backup\t.*\tskill=2\tagent=1\tbranch=1\tctx=1\n$/);

  const workFile = path.join(dir, "work.json");
  const saveWork = await runCli(["backup", "--include", "branch", "--include", "ctx", "--file", workFile], env);
  assert.equal(saveWork.status, 0, saveWork.stderr);
  assert.match(saveWork.stdout, /^backup\t.*\tbranch=1\tctx=1\n$/);

  // CLI restore --only <missing resource> fails BEFORE config/network access
  const missingOnly = await runCli(["restore", "--file", workFile, "--only", "skill"], badEnv);
  assert.equal(missingOnly.status, 1);
  assert.match(missingOnly.stderr, /CTXBIN_ERR INVALID_INPUT: backup file does not contain resource: skill/);
  assert.doesNotMatch(missingOnly.stderr, /CTXBIN_ERR NETWORK/);

  // Wipe remote store and selectively restore only branch
  for (const h of ["skill", "agent", "branch", "ctx"]) store.data[h].clear();

  const dry = await runCli(["restore", "--file", fullFile, "--only", "branch", "--dry-run"], env);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(dry.stdout, 'dry-run\tcreate\tbranch\t"ctxbin/feat/backup"\n');
  assert.equal(store.data.branch.size, 0);

  const restoreBranch = await runCli(["restore", "--file", fullFile, "--only", "branch"], env);
  assert.equal(restoreBranch.status, 0, restoreBranch.stderr);
  assert.equal(store.data.branch.get("ctxbin/feat/backup"), branchJson);
  assert.equal(store.data.ctx.size, 0);
  assert.equal(store.data.skill.size, 0);

  // Restore remaining resources from fullFile (including exact skillpack & skillref)
  const restoreRest = await runCli(["restore", "--file", fullFile], env);
  assert.equal(restoreRest.status, 0, restoreRest.stderr);
  assert.equal(store.data.ctx.get("ctxbin/feat/backup"), ctxRaw);
  assert.equal(store.data.skill.get("s-pack"), packVal);
  assert.equal(store.data.skill.get("s-ref"), refVal);
  assert.equal(store.data.agent.get("a1"), "# A1");

  // Bundled help and ctxbin-branch skill document --all / --include / --only
  const helpRes = await runCli(["help"], badEnv);
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /backup --all/);
  assert.match(helpRes.stdout, /--include branch --include ctx/);
  assert.match(helpRes.stdout, /restore .*--only/);
  const branchSkill = await fs.readFile(path.join(__dirname, "..", "dist", "skills", "ctxbin-branch", "SKILL.md"), "utf8");
  assert.match(branchSkill, /backup --include branch --include ctx/);
});
