const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { execFileSync, spawn } = require("node:child_process");

const {
  HOOK_BLOCK_START,
  HOOK_BLOCK_END,
  buildHookBlock,
  isEphemeralLauncherPath,
  installHooks,
  uninstallHooks,
  runPostCommitHook,
  runPrePushHook,
  readPendingBranches,
  parseBranchRecord,
  BRANCH_HASH,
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

function initRepo(dir) {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "--allow-empty", "-m", "initial commit"], { cwd: dir, stdio: "ignore" });
}

function createMemoryStore() {
  const hashes = new Map();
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
    async list(hash) {
      const map = hashes.get(hash);
      if (!map) return [];
      return [...map.entries()].map(([field, value]) => ({ field, value }));
    },
  };
}

test("hook install/uninstall preserves existing user hook and supports custom core.hooksPath", async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-hook-manage-"));
  try {
    initRepo(repo);
    const customHooks = path.join(repo, ".husky");
    await fs.mkdir(customHooks, { recursive: true });
    execFileSync("git", ["config", "core.hooksPath", ".husky"], { cwd: repo, stdio: "ignore" });

    const existingPostCommit = path.join(customHooks, "post-commit");
    await fs.writeFile(existingPostCommit, "#!/bin/sh\necho user-hook\n", { mode: 0o755 });

    const preview = await installHooks({ cwd: repo, dryRun: true, cliPath: CLI_PATH });
    assert.deepEqual(
      preview.map((a) => `${a.action}:${a.hook}`),
      ["update:post-commit", "create:pre-push"]
    );
    assert.equal((await fs.readFile(existingPostCommit, "utf8")).includes(HOOK_BLOCK_START), false);

    const installed = await installHooks({ cwd: repo, cliPath: CLI_PATH });
    assert.deepEqual(
      installed.map((a) => `${a.action}:${a.hook}`),
      ["update:post-commit", "create:pre-push"]
    );

    const postText = await fs.readFile(existingPostCommit, "utf8");
    assert.ok(postText.includes("echo user-hook"));
    assert.ok(postText.includes(HOOK_BLOCK_START));
    assert.ok(postText.includes(HOOK_BLOCK_END));

    // Idempotent second install
    const repeat = await installHooks({ cwd: repo, cliPath: CLI_PATH });
    assert.deepEqual(
      repeat.map((a) => a.action),
      ["unchanged", "unchanged"]
    );

    // Uninstall preserves user hook in post-commit and deletes empty pre-push
    const uninstalled = await uninstallHooks({ cwd: repo });
    assert.deepEqual(
      uninstalled.map((a) => `${a.action}:${a.hook}`),
      ["update:post-commit", "delete:pre-push"]
    );

    const afterPost = await fs.readFile(existingPostCommit, "utf8");
    assert.ok(afterPost.includes("echo user-hook"));
    assert.equal(afterPost.includes(HOOK_BLOCK_START), false);
    await assert.rejects(() => fs.stat(path.join(customHooks, "pre-push")));
  } finally {
    await fs.rm(repo, { recursive: true, force: true });
  }
});

test("post-commit hook skips protected branches, enriches generic wip commits offline, and skips second commits", async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-hook-offline-"));
  try {
    await fs.writeFile(path.join(repo, "package.json"), JSON.stringify({ name: "hook-app" }));
    initRepo(repo);

    // Protected branch main -> skipped
    const mainRes = await runPostCommitHook({ cwd: repo });
    assert.equal(mainRes.action, "skipped");
    assert.equal(mainRes.reason, "protected");

    // Feature branch first commit with generic "wip" while offline (no store)
    execFileSync("git", ["checkout", "-b", "feat/scroll-opt"], { cwd: repo, stdio: "ignore" });
    await fs.mkdir(path.join(repo, "src"), { recursive: true });
    await fs.writeFile(path.join(repo, "src", "handler.ts"), "export const x = 1;\n");
    await fs.writeFile(path.join(repo, "src", "utils.ts"), "export const y = 2;\n");
    execFileSync("git", ["add", "."], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "wip"], { cwd: repo, stdio: "ignore" });

    // Force offline/missing config by passing a failing store
    const offlineStore = {
      async get() { throw new Error("network blocked"); },
      async set() { throw new Error("network blocked"); },
      async delete() { throw new Error("network blocked"); },
      async list() { throw new Error("network blocked"); },
    };

    const firstRes = await runPostCommitHook({ cwd: repo, store: offlineStore });
    assert.equal(firstRes.action, "pending");
    assert.equal(firstRes.key, "hook-app/feat/scroll-opt");
    assert.equal(firstRes.record.descSource, "auto");
    assert.match(firstRes.record.desc, /^wip \(src\/handler\.ts \+1 file\)$/);

    const gitCommonDir = path.join(repo, ".git");
    const pending = await readPendingBranches(gitCommonDir);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].entry.key, "hook-app/feat/scroll-opt");

    // Second commit on same branch is skipped immediately (does not overwrite pending entry)
    await fs.writeFile(path.join(repo, "src", "handler.ts"), "export const x = 2;\n");
    execFileSync("git", ["add", "."], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "second commit message"], { cwd: repo, stdio: "ignore" });
    const secondRes = await runPostCommitHook({ cwd: repo, store: offlineStore });
    assert.equal(secondRes.action, "skipped");
    assert.equal(secondRes.reason, "already-initialized");

    // Later pre-push flushes pending entry cleanly to online store
    const onlineStore = createMemoryStore();
    const flushed = await runPrePushHook({ cwd: repo, store: onlineStore });
    assert.equal(flushed.length, 1);
    assert.equal(flushed[0].action, "created");
    assert.equal(flushed[0].key, "hook-app/feat/scroll-opt");

    const remaining = await readPendingBranches(gitCommonDir);
    assert.equal(remaining.length, 0);
    const stored = parseBranchRecord(onlineStore.hashes.get(BRANCH_HASH).get("hook-app/feat/scroll-opt"));
    assert.equal(stored.status, "active");
    assert.equal(stored.descSource, "auto");
  } finally {
    await fs.rm(repo, { recursive: true, force: true });
  }
});

test("post-commit hook skips rebase/merge in progress and respects branch.<name>.description", async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-hook-desc-"));
  try {
    await fs.writeFile(path.join(repo, "package.json"), JSON.stringify({ name: "desc-app" }));
    initRepo(repo);
    execFileSync("git", ["checkout", "-b", "feat/custom-desc"], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["config", "branch.feat/custom-desc.description", "Custom manual branch description"], {
      cwd: repo,
      stdio: "ignore",
    });
    await fs.writeFile(path.join(repo, "a.txt"), "hello\n");
    execFileSync("git", ["add", "."], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "wip"], { cwd: repo, stdio: "ignore" });

    // Simulate rebase in progress
    const rebaseDir = path.join(repo, ".git", "rebase-merge");
    await fs.mkdir(rebaseDir);
    const skippedRebase = await runPostCommitHook({ cwd: repo, store: createMemoryStore() });
    assert.equal(skippedRebase.action, "skipped");
    assert.equal(skippedRebase.reason, "git-operation");
    await fs.rm(rebaseDir, { recursive: true, force: true });

    const store = createMemoryStore();
    const synced = await runPostCommitHook({ cwd: repo, store });
    assert.equal(synced.action, "synced");
    assert.equal(synced.record.desc, "Custom manual branch description");
    assert.equal(synced.record.descSource, "manual");
  } finally {
    await fs.rm(repo, { recursive: true, force: true });
  }
});

test("installed git post-commit hook runs automatically on real git commit without blocking offline commits", async () => {
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-hook-real-"));
  try {
    await fs.writeFile(path.join(repo, "package.json"), JSON.stringify({ name: "real-hook-app" }));
    initRepo(repo);

    const envOffline = {
      ...process.env,
      HOME: repo,
      USERPROFILE: repo,
      CTXBIN_STORE_URL: "",
      CTXBIN_STORE_TOKEN: "",
    };

    const installRes = await runCli(["hook", "install"], { cwd: repo, env: envOffline });
    assert.equal(installRes.status, 0, installRes.stderr);
    assert.match(installRes.stdout, /create\tpost-commit\t/);
    assert.match(installRes.stdout, /create\tpre-push\t/);

    execFileSync("git", ["checkout", "-b", "feat/real-commit"], { cwd: repo, env: envOffline, stdio: "ignore" });
    await fs.writeFile(path.join(repo, "feature.js"), "console.log('hi');\n");
    execFileSync("git", ["add", "."], { cwd: repo, env: envOffline, stdio: "ignore" });
    // Real git commit triggers installed post-commit hook while offline -> MUST succeed!
    execFileSync("git", ["commit", "-m", "feat: add real hook trigger test"], {
      cwd: repo,
      env: envOffline,
      stdio: "ignore",
    });

    const pending = await readPendingBranches(path.join(repo, ".git"));
    assert.equal(pending.length, 1);
    assert.equal(pending[0].entry.key, "real-hook-app/feat/real-commit");
    assert.equal(pending[0].entry.record.desc, "feat: add real hook trigger test");
    assert.equal(pending[0].entry.record.descSource, "auto");
  } finally {
    await fs.rm(repo, { recursive: true, force: true });
  }
});

test("end-to-end integration: agents install -> hook install -> offline commit -> branch list flush -> done warn/refine -> manual delete --with-ctx", async () => {
  const data = new Map();
  const server = http.createServer((req, res) => {
    res.setHeader("Connection", "close");
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const [cmd, ...args] = JSON.parse(Buffer.concat(chunks).toString("utf8"));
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
        if (map) for (const [k, v] of map.entries()) flat.push(k, v);
        result = flat;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ result }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const storeUrl = `http://127.0.0.1:${server.address().port}`;

  const home = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-e2e-home-"));
  const repo = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-e2e-repo-"));
  try {
    await fs.mkdir(path.join(home, ".claude"), { recursive: true });
    await fs.mkdir(path.join(home, ".gemini", "config"), { recursive: true });
    await fs.writeFile(path.join(repo, "package.json"), JSON.stringify({ name: "e2e-proj" }));
    initRepo(repo);

    const envOffline = { ...process.env, HOME: home, USERPROFILE: home, CTXBIN_STORE_URL: "", CTXBIN_STORE_TOKEN: "" };
    const envOnline = { ...process.env, HOME: home, USERPROFILE: home, CTXBIN_STORE_URL: storeUrl, CTXBIN_STORE_TOKEN: "tok" };

    // 1. Offline global skill install (auto-detects claude + antigravity)
    const agentsRes = await runCli(["agents", "install"], { cwd: repo, env: envOffline });
    assert.equal(agentsRes.status, 0, agentsRes.stderr);
    assert.match(agentsRes.stdout, /create\tclaude\tskill\tctxbin\t/);
    assert.match(agentsRes.stdout, /create\tantigravity\tskill\tctxbin\t/);

    // 2. Install repo hooks
    const hookRes = await runCli(["hook", "install"], { cwd: repo, env: envOffline });
    assert.equal(hookRes.status, 0, hookRes.stderr);

    // 3. Offline first commit ("wip") -> writes local pending draft with changed-file hint
    execFileSync("git", ["checkout", "-b", "feat/e2e-flow"], { cwd: repo, env: envOffline, stdio: "ignore" });
    await fs.writeFile(path.join(repo, "index.ts"), "export const ok = true;\n");
    execFileSync("git", ["add", "."], { cwd: repo, env: envOffline, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "wip"], { cwd: repo, env: envOffline, stdio: "ignore" });

    // 4. Online branch list auto-flushes pending draft and shows [auto] + Tip
    const list1 = await runCli(["branch", "list"], { cwd: repo, env: envOnline });
    assert.equal(list1.status, 0, list1.stderr);
    assert.match(list1.stdout, /\[active\]/);
    assert.match(list1.stdout, /e2e-proj\/feat\/e2e-flow/);
    assert.match(list1.stdout, /\[auto\] wip \(index\.ts\)/);
    assert.match(list1.stdout, /Tip: \[auto\] entries/);

    // 5. Save handoff ctx separately -> ctx remains clean and branch list shows [ctx]
    const ctxSave = await runCli(["ctx", "save", "--value", "# summary\nImplemented E2E flow"], {
      cwd: repo,
      env: envOnline,
    });
    assert.equal(ctxSave.status, 0, ctxSave.stderr);

    // 6. Mark done without --desc -> succeeds AND warns about [auto] draft
    const doneWarn = await runCli(["branch", "done"], { cwd: repo, env: envOnline });
    assert.equal(doneWarn.status, 0, doneWarn.stderr);
    assert.match(doneWarn.stderr, /CTXBIN_WARN:.*auto-generated draft description/);

    // 7. Refine description on done -> warning disappears, git branch still exists
    const doneFinal = await runCli(
      ["branch", "done", "--desc", "Completed E2E branch tracking workflow", "--by", "antigravity"],
      { cwd: repo, env: envOnline }
    );
    assert.equal(doneFinal.status, 0, doneFinal.stderr);
    assert.doesNotMatch(doneFinal.stderr, /auto-generated draft description/);

    const listDone = await runCli(["branch", "list", "--status", "done"], { cwd: repo, env: envOnline });
    assert.equal(listDone.status, 0, listDone.stderr);
    assert.match(listDone.stdout, /\[done\]/);
    assert.match(listDone.stdout, /\[ctx\] Completed E2E branch tracking workflow/);
    assert.doesNotMatch(listDone.stdout, /\[auto\]/);

    // Local git branch must still exist (no auto-delete)
    const activeBranch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    assert.equal(activeBranch, "feat/e2e-flow");

    // 8. User explicitly deletes tracked branch entry + ctx after review
    const delRes = await runCli(["branch", "delete", "--with-ctx"], { cwd: repo, env: envOnline });
    assert.equal(delRes.status, 0, delRes.stderr);

    const ctxAfter = await runCli(["ctx", "load"], { cwd: repo, env: envOnline });
    assert.equal(ctxAfter.status, 1);
    assert.match(ctxAfter.stderr, /CTXBIN_ERR NOT_FOUND/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(home, { recursive: true, force: true });
    await fs.rm(repo, { recursive: true, force: true });
  }
});

test("review follow-up (H-3, H-4, M-4, L-3): node -x check, dlx detection, $-path update, preflight atomicity, CRLF/0-byte hooks, and non-ASCII filenames", async () => {
  // H-3: node -x check and ephemeral dlx detection
  assert.equal(isEphemeralLauncherPath("/tmp/pnpm/dlx/abc/cli.js"), true);
  assert.equal(isEphemeralLauncherPath("/home/user/.npm/_npx/123/cli.js"), true);
  assert.equal(isEphemeralLauncherPath("/usr/local/lib/ctxbin/dist/cli.js"), false);
  const block = buildHookBlock("post-commit", "/opt/ctxbin/dist/cli.js", "/opt/node/bin/node");
  assert.match(block, /\[ -x '\/opt\/node\/bin\/node' \] && \[ -f '\/opt\/ctxbin\/dist\/cli\.js' \]/);
  assert.match(block, /elif \[ -f '\/opt\/ctxbin\/dist\/cli\.js' \] && command -v node/);

  const repo = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-hook-review-"));
  try {
    await fs.writeFile(path.join(repo, "package.json"), JSON.stringify({ name: "review-hook-app" }));
    initRepo(repo);
    const hooksDir = path.join(repo, ".git", "hooks");

    // M-4: if pre-push is a symlink, installHooks fails preflight without creating post-commit
    await fs.symlink("/tmp/does-not-matter", path.join(hooksDir, "pre-push"));
    await assert.rejects(
      () => installHooks({ cwd: repo, cliPath: CLI_PATH }),
      (err) => err instanceof CtxbinError && err.code === "INVALID_PATH"
    );
    await assert.rejects(() => fs.stat(path.join(hooksDir, "post-commit")));
    await fs.unlink(path.join(hooksDir, "pre-push"));

    // H-4: updating managed block with `$` in path preserves literal `$&` / `$$`
    await installHooks({ cwd: repo, cliPath: "/tmp/first/cli.js" });
    const dollarPath = "/tmp/dir$$&$1/cli.js";
    await installHooks({ cwd: repo, cliPath: dollarPath });
    const updatedHook = await fs.readFile(path.join(hooksDir, "post-commit"), "utf8");
    assert.ok(updatedHook.includes(dollarPath), `expected literal ${dollarPath} in:\n${updatedHook}`);

    // L-3: 0-byte hook file gets #!/bin/sh shebang, and CRLF hook uninstall leaves no stray \r
    await uninstallHooks({ cwd: repo });
    await fs.writeFile(path.join(hooksDir, "post-commit"), "", { mode: 0o644 });
    await fs.writeFile(path.join(hooksDir, "pre-push"), "#!/bin/sh\r\necho keep-me\r\n", { mode: 0o755 });
    await installHooks({ cwd: repo, cliPath: CLI_PATH });
    const zeroHook = await fs.readFile(path.join(hooksDir, "post-commit"), "utf8");
    assert.ok(zeroHook.startsWith("#!/bin/sh\n"));
    await uninstallHooks({ cwd: repo });
    const crlfAfter = await fs.readFile(path.join(hooksDir, "pre-push"), "utf8");
    assert.equal(crlfAfter, "#!/bin/sh\r\necho keep-me\r\n");

    // L-3: non-ASCII filename is not octal-escaped in wip file hint
    execFileSync("git", ["checkout", "-b", "feat/korean-file"], { cwd: repo, stdio: "ignore" });
    await fs.writeFile(path.join(repo, "한글파일.txt"), "hello\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "wip"], { cwd: repo, stdio: "ignore" });
    const koreanRes = await runPostCommitHook({ cwd: repo, store: createMemoryStore() });
    assert.equal(koreanRes.action, "synced");
    assert.equal(koreanRes.record.desc, "wip (한글파일.txt)");
  } finally {
    await fs.rm(repo, { recursive: true, force: true });
  }
});

test("PR #9 review (#1, #2, #9): failing pre-push still blocks push and keeps stdin, exit-0 hook still tracks, non-shell hooks and external hooksPath are refused", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-pr9-hooks-"));
  try {
    const bareRemote = path.join(tmp, "remote.git");
    const repo = path.join(tmp, "repo");
    const externalHooks = path.join(tmp, "global-hooks");
    await fs.mkdir(bareRemote);
    await fs.mkdir(repo);
    await fs.mkdir(externalHooks);

    execFileSync("git", ["init", "--bare"], { cwd: bareRemote, stdio: "ignore" });
    await fs.writeFile(path.join(repo, "package.json"), JSON.stringify({ name: "push-guard-app" }));
    initRepo(repo);
    execFileSync("git", ["remote", "add", "origin", bareRemote], { cwd: repo, stdio: "ignore" });

    const envOffline = { ...process.env, HOME: tmp, USERPROFILE: tmp, CTXBIN_STORE_URL: "", CTXBIN_STORE_TOKEN: "" };
    const hooksDir = path.join(repo, ".git", "hooks");

    // #2: Refuse non-shell Python hook without mutating either hook file
    const pythonHook = "#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n";
    await fs.writeFile(path.join(hooksDir, "pre-push"), pythonHook, { mode: 0o755 });
    await assert.rejects(
      () => installHooks({ cwd: repo, cliPath: CLI_PATH }),
      (err) => err instanceof CtxbinError && err.code === "INVALID_INPUT" && /non-shell hook/.test(err.message)
    );
    assert.equal(await fs.readFile(path.join(hooksDir, "pre-push"), "utf8"), pythonHook);
    await assert.rejects(() => fs.stat(path.join(hooksDir, "post-commit")));
    await fs.unlink(path.join(hooksDir, "pre-push"));

    // #1: Failing pre-push check MUST still reject real `git push`, AND receive stdin refs intact
    const stdinCapture = path.join(tmp, "stdin.txt");
    await fs.writeFile(
      path.join(hooksDir, "pre-push"),
      `#!/bin/sh\ncat > '${stdinCapture}'\nfalse\n`,
      { mode: 0o755 }
    );
    // Also a post-commit hook ending with explicit `exit 0` MUST still run ctxbin block
    await fs.writeFile(path.join(hooksDir, "post-commit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

    await installHooks({ cwd: repo, cliPath: CLI_PATH });

    execFileSync("git", ["checkout", "-b", "feat/pre-push-guard"], { cwd: repo, env: envOffline, stdio: "ignore" });
    await fs.writeFile(path.join(repo, "file.ts"), "export const v = 1;\n");
    execFileSync("git", ["add", "."], { cwd: repo, env: envOffline, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "feat: verify exit-0 post-commit still records"], {
      cwd: repo,
      env: envOffline,
      stdio: "ignore",
    });

    // post-commit block ran BEFORE `exit 0` and recorded pending entry
    const pending = await readPendingBranches(path.join(repo, ".git"));
    assert.equal(pending.length, 1);
    assert.equal(pending[0].entry.key, "push-guard-app/feat/pre-push-guard");

    // Real `git push` MUST FAIL because user's `false` runs last
    let pushFailed = false;
    try {
      execFileSync("git", ["push", "-u", "origin", "feat/pre-push-guard"], {
        cwd: repo,
        env: envOffline,
        stdio: "ignore",
      });
    } catch {
      pushFailed = true;
    }
    assert.equal(pushFailed, true, "expected failing pre-push check to block git push");
    // User's pre-push hook still received ref info on stdin (not consumed by ctxbin thanks to </dev/null)
    const capturedStdin = await fs.readFile(stdinCapture, "utf8");
    assert.match(capturedStdin, /refs\/heads\/feat\/pre-push-guard/);

    // #9: External/global core.hooksPath outside the repository is refused
    execFileSync("git", ["config", "core.hooksPath", externalHooks], { cwd: repo, stdio: "ignore" });
    await assert.rejects(
      () => installHooks({ cwd: repo, cliPath: CLI_PATH }),
      (err) => err instanceof CtxbinError && err.code === "INVALID_PATH" && /outside this repository/.test(err.message)
    );
    assert.deepEqual(await fs.readdir(externalHooks), []);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test("PR #9 review (#3, #4, #8): Husky v9 .husky/_ layout, conflict-resolved merge commits, and renamed branches (git branch -m)", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-pr9-husky-"));
  try {
    const repo = path.join(tmp, "repo");
    await fs.mkdir(repo);
    await fs.writeFile(path.join(repo, "package.json"), JSON.stringify({ name: "husky-app" }));
    await fs.writeFile(path.join(repo, "shared.txt"), "base\n");
    initRepo(repo);

    // #3: Simulate Husky v9 (.husky/_/h shim sources parent .husky/<hook> and exits)
    const huskyDir = path.join(repo, ".husky");
    const huskyInternal = path.join(huskyDir, "_");
    await fs.mkdir(huskyInternal, { recursive: true });
    await fs.writeFile(
      path.join(huskyInternal, "h"),
      '#!/usr/bin/env sh\nhook_name="$(basename "$0")"\nif [ -f "$(dirname "$0")/../$hook_name" ]; then\n  sh "$(dirname "$0")/../$hook_name"\n  exit $?\nfi\nexit 0\n',
      { mode: 0o755 }
    );
    for (const hookName of ["post-commit", "pre-push"]) {
      await fs.writeFile(
        path.join(huskyInternal, hookName),
        '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n',
        { mode: 0o755 }
      );
    }
    // User already has a shebang-less Husky v9 post-commit hook
    await fs.writeFile(path.join(huskyDir, "post-commit"), "echo user-husky-ran\n", { mode: 0o755 });
    execFileSync("git", ["config", "core.hooksPath", ".husky/_"], { cwd: repo, stdio: "ignore" });

    const envOffline = { ...process.env, HOME: tmp, USERPROFILE: tmp, CTXBIN_STORE_URL: "", CTXBIN_STORE_TOKEN: "" };

    // #4: Create a branch with a pre-existing commit before hook install, then do a conflict-resolved merge
    execFileSync("git", ["checkout", "-b", "feat/merge-case"], { cwd: repo, env: envOffline, stdio: "ignore" });
    execFileSync("git", ["checkout", "main"], { cwd: repo, env: envOffline, stdio: "ignore" });
    await fs.writeFile(path.join(repo, "shared.txt"), "main-change\n");
    execFileSync("git", ["add", "shared.txt"], { cwd: repo, env: envOffline, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "main change"], { cwd: repo, env: envOffline, stdio: "ignore" });

    execFileSync("git", ["checkout", "feat/merge-case"], { cwd: repo, env: envOffline, stdio: "ignore" });
    await fs.writeFile(path.join(repo, "shared.txt"), "feature-change\n");
    execFileSync("git", ["add", "shared.txt"], { cwd: repo, env: envOffline, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "pre-existing commit"], {
      cwd: repo,
      env: envOffline,
      stdio: "ignore",
    });

    const installed = await installHooks({ cwd: repo, cliPath: CLI_PATH });
    // Installs into .husky/<hook>, NOT .husky/_/<hook>
    assert.equal(installed[0].path, path.join(huskyDir, "post-commit"));
    assert.equal(installed[1].path, path.join(huskyDir, "pre-push"));
    assert.equal((await fs.readFile(path.join(huskyInternal, "post-commit"), "utf8")).includes(HOOK_BLOCK_START), false);

    let mergeConflicted = false;
    try {
      execFileSync("git", ["merge", "main"], { cwd: repo, env: envOffline, stdio: "ignore" });
    } catch {
      mergeConflicted = true;
    }
    assert.equal(mergeConflicted, true);
    await fs.writeFile(path.join(repo, "shared.txt"), "resolved\n");
    execFileSync("git", ["add", "shared.txt"], { cwd: repo, env: envOffline, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "Merge branch 'main' into feat/merge-case"], {
      cwd: repo,
      env: envOffline,
      stdio: "ignore",
    });
    assert.equal((await readPendingBranches(path.join(repo, ".git"))).length, 0);

    // Next real commit through Husky v9 shim IS recorded
    await fs.writeFile(path.join(repo, "real-work.ts"), "export const ok = 1;\n");
    execFileSync("git", ["add", "real-work.ts"], { cwd: repo, env: envOffline, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "feat: implement real feature after merge"], {
      cwd: repo,
      env: envOffline,
      stdio: "ignore",
    });
    let pending = await readPendingBranches(path.join(repo, ".git"));
    assert.equal(pending.length, 1);
    assert.equal(pending[0].entry.key, "husky-app/feat/merge-case");
    assert.equal(pending[0].entry.record.desc, "feat: implement real feature after merge");

    // #8: Rename branch (`git branch -m`) -> next commit tracks under the new branch key!
    execFileSync("git", ["branch", "-m", "feat/renamed-case"], { cwd: repo, env: envOffline, stdio: "ignore" });
    await fs.writeFile(path.join(repo, "renamed.ts"), "export const r = 2;\n");
    execFileSync("git", ["add", "renamed.ts"], { cwd: repo, env: envOffline, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "feat: continue work on renamed branch"], {
      cwd: repo,
      env: envOffline,
      stdio: "ignore",
    });
    pending = await readPendingBranches(path.join(repo, ".git"));
    assert.ok(pending.some((p) => p.entry.key === "husky-app/feat/renamed-case"));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
