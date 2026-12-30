const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");

const {
  createSkillpackFromDir,
  createSkillrefValue,
  injectMetadata,
} = require("../dist/index.js");

const CLI_PATH = path.join(__dirname, "..", "dist", "cli.js");

async function createMockUpstash(initial = {}) {
  const data = new Map();
  for (const [hash, entries] of Object.entries(initial)) {
    data.set(hash, new Map(Object.entries(entries)));
  }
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
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      }),
  };
}

function spawnViewer(args, env, cwd) {
  const proc = spawn("node", [CLI_PATH, "viewer", ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  const exitPromise = new Promise((resolve) => {
    proc.on("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });

  const readyPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`viewer startup timed out. stdout=${stdout} stderr=${stderr}`));
    }, 5000);

    const onData = (chunk) => {
      stdout += chunk.toString();
      const match = stdout.match(/ctxbin viewer listening on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve({ url: match[1], stdout });
      }
    };

    proc.stdout.on("data", onData);
    proc.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    proc.once("close", (code) => {
      clearTimeout(timer);
      reject(new Error(`viewer exited early (${code}). stdout=${stdout} stderr=${stderr}`));
    });
  });

  return { proc, readyPromise, exitPromise };
}

test("viewer CLI end-to-end against mock Upstash: assets, full lifecycle, lazy HKEYS, and clean SIGINT exit", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-viewer-e2e-pack-"));
  await fs.writeFile(path.join(tmpDir, "SKILL.md"), "# E2E Pack\n", "utf8");
  const packValue = await createSkillpackFromDir(tmpDir);
  await fs.rm(tmpDir, { recursive: true, force: true });

  const secretToken = "super-secret-upstash-token-xyz";
  const mock = await createMockUpstash({
    skill: {
      "md-skill": injectMetadata("# Hello Skill", { savedAt: "2026-12-20T00:00:00.000Z" }),
      "ref-skill": createSkillrefValue("https://github.com/superlucky84/ctxbin", "skills/ctxbin"),
      "pack-skill": packValue,
    },
    agent: {
      planner: injectMetadata("# Planner\nPlan carefully.", {
        savedAt: "2026-12-21T00:00:00.000Z",
        by: "claude",
      }),
    },
  });

  const viewer = spawnViewer(["--port", "0", "--no-open", "--project", "my-app"], {
    CTXBIN_STORE_URL: mock.url,
    CTXBIN_STORE_TOKEN: secretToken,
  });

  try {
    const { url } = await viewer.readyPromise;

    // Fetch HTML shell and extract session token
    const htmlRes = await fetch(`${url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.equal(html.includes(secretToken), false);
    const tokenMatch = html.match(/<meta name="ctxbin-token" content="([a-f0-9]+)">/);
    assert.ok(tokenMatch, "expected ctxbin-token meta tag");
    const token = tokenMatch[1];

    // Fetch compiled Lithent JS & CSS assets
    const jsRes = await fetch(`${url}/assets/app.js`);
    assert.equal(jsRes.status, 200);
    const jsText = await jsRes.text();
    assert.ok(jsText.length > 5000);
    assert.equal(jsText.includes(secretToken), false);

    const cssRes = await fetch(`${url}/assets/app.css`);
    assert.equal(cssRes.status, 200);
    assert.ok((await cssRes.text()).length > 1000);

    const api = async (method, apiPath, body) => {
      const res = await fetch(`${url}${apiPath}`, {
        method,
        headers: {
          "X-Ctxbin-Token": token,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, data: await res.json() };
    };

    // Verify /api/info
    const info = await api("GET", "/api/info");
    assert.equal(info.status, 200);
    assert.equal(info.data.defaultProject, "my-app");
    assert.equal(info.data.readonly, false);
    assert.equal(JSON.stringify(info.data).includes(secretToken), false);

    // Branch + Ctx lifecycle
    const createBranch = await api("POST", "/api/branches", {
      key: "my-app/feat/viewer",
      desc: "Build web viewer",
      by: "viewer",
    });
    assert.equal(createBranch.status, 200);

    const saveCtx = await api("PUT", "/api/ctx/item", {
      key: "my-app/feat/viewer",
      body: "# Summary\nInitial notes",
      by: "viewer",
    });
    assert.equal(saveCtx.status, 200);

    mock.commands.length = 0;
    const ctxList = await api("GET", "/api/ctx");
    assert.equal(ctxList.status, 200);
    assert.deepEqual(ctxList.data.keys, ["my-app/feat/viewer"]);
    assert.deepEqual(mock.commands, [["HKEYS", "ctx"]]);

    const ctxItem = await api(
      "GET",
      `/api/ctx/item?key=${encodeURIComponent("my-app/feat/viewer")}`
    );
    assert.equal(ctxItem.status, 200);
    assert.equal(ctxItem.data.body, "# Summary\nInitial notes");

    const doneBranch = await api("POST", "/api/branches/done", {
      key: "my-app/feat/viewer",
      desc: "Web viewer ready",
    });
    assert.equal(doneBranch.status, 200);
    assert.equal(doneBranch.data.record.status, "done");

    const branches = await api("GET", "/api/branches");
    assert.equal(branches.status, 200);
    assert.equal(branches.data.items.length, 1);
    assert.equal(branches.data.items[0].hasCtx, true);

    // Delete branch with matching ctx
    const del = await api(
      "DELETE",
      `/api/branches?key=${encodeURIComponent("my-app/feat/viewer")}&withCtx=1`
    );
    assert.equal(del.status, 200);
    assert.equal(mock.data.get("branch")?.has("my-app/feat/viewer"), false);
    assert.equal(mock.data.get("ctx")?.has("my-app/feat/viewer"), false);

    // Skills & Agents inspection
    const packItem = await api("GET", "/api/skills/item?key=pack-skill");
    assert.equal(packItem.status, 200);
    assert.equal(packItem.data.type, "skillpack");
    assert.ok(packItem.data.entries.some((e) => e.path === "SKILL.md"));

    const refItem = await api("GET", "/api/skills/item?key=ref-skill");
    assert.equal(refItem.status, 200);
    assert.equal(refItem.data.type, "skillref");

    const agentItem = await api("GET", "/api/agents/item?key=planner");
    assert.equal(agentItem.status, 200);
    assert.equal(agentItem.data.body, "# Planner\nPlan carefully.");

    // Clean shutdown via SIGINT
    viewer.proc.kill("SIGINT");
    const exit = await viewer.exitPromise;
    assert.equal(exit.code, 0);
  } finally {
    viewer.proc.kill("SIGKILL");
    await mock.close();
  }
});

test("viewer CLI --readonly prints read-only indicator, blocks writes, and exits cleanly on SIGTERM", async () => {
  const mock = await createMockUpstash();
  const viewer = spawnViewer(["--port", "0", "--no-open", "--readonly"], {
    CTXBIN_STORE_URL: mock.url,
    CTXBIN_STORE_TOKEN: "tok",
  });

  try {
    const { url, stdout } = await viewer.readyPromise;
    assert.match(stdout, /\(read-only\)/);

    const html = await (await fetch(`${url}/`)).text();
    const token = html.match(/<meta name="ctxbin-token" content="([a-f0-9]+)">/)[1];

    const writeRes = await fetch(`${url}/api/branches`, {
      method: "POST",
      headers: {
        "X-Ctxbin-Token": token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ key: "a/b", desc: "blocked" }),
    });
    assert.equal(writeRes.status, 403);

    viewer.proc.kill("SIGTERM");
    const exit = await viewer.exitPromise;
    assert.equal(exit.code, 0);
  } finally {
    viewer.proc.kill("SIGKILL");
    await mock.close();
  }
});

test("viewer CLI git-status checks real bare origin inside git repo and disables cleanly outside git", async () => {
  const mock = await createMockUpstash();
  const rootTmp = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-viewer-git-e2e-"));
  const bareOrigin = path.join(rootTmp, "origin.git");
  const workRepo = path.join(rootTmp, "demo-repo");
  const nonGitDir = path.join(rootTmp, "plain-folder");
  await fs.mkdir(workRepo, { recursive: true });
  await fs.mkdir(nonGitDir, { recursive: true });

  const gitExec = (cwd, ...gitArgs) =>
    execFileSync("git", gitArgs, {
      cwd,
      stdio: "ignore",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    });

  gitExec(rootTmp, "init", "--bare", bareOrigin);
  gitExec(workRepo, "init", "-b", "main");
  gitExec(workRepo, "remote", "add", "origin", bareOrigin);
  await fs.writeFile(path.join(workRepo, "README.md"), "hi\n", "utf8");
  gitExec(workRepo, "add", "README.md");
  gitExec(workRepo, "commit", "-m", "init");
  gitExec(workRepo, "push", "-u", "origin", "main");
  gitExec(workRepo, "checkout", "-b", "feat/live");
  gitExec(workRepo, "push", "-u", "origin", "feat/live");

  const inGitViewer = spawnViewer(
    ["--port", "0", "--no-open"],
    { CTXBIN_STORE_URL: mock.url, CTXBIN_STORE_TOKEN: "tok" },
    workRepo
  );
  const outGitViewer = spawnViewer(
    ["--port", "0", "--no-open"],
    { CTXBIN_STORE_URL: mock.url, CTXBIN_STORE_TOKEN: "tok" },
    nonGitDir
  );

  try {
    const inReady = await inGitViewer.readyPromise;
    const inHtml = await (await fetch(`${inReady.url}/`)).text();
    const inToken = inHtml.match(/<meta name="ctxbin-token" content="([a-f0-9]+)">/)[1];

    const inInfo = await (
      await fetch(`${inReady.url}/api/info`, { headers: { "X-Ctxbin-Token": inToken } })
    ).json();
    assert.equal(inInfo.gitCheckProject, "demo-repo");

    const gitStatusRes = await fetch(`${inReady.url}/api/branches/git-status`, {
      headers: { "X-Ctxbin-Token": inToken },
    });
    assert.equal(gitStatusRes.status, 200);
    const gitStatus = await gitStatusRes.json();
    assert.equal(gitStatus.project, "demo-repo");
    assert.deepEqual(gitStatus.remoteBranches, ["feat/live", "main"]);

    // Delete feat/live on bare origin and verify git-status reflects deletion
    gitExec(workRepo, "checkout", "main");
    gitExec(workRepo, "push", "origin", "--delete", "feat/live");
    const afterDeleteRes = await fetch(`${inReady.url}/api/branches/git-status`, {
      headers: { "X-Ctxbin-Token": inToken },
    });
    assert.equal(afterDeleteRes.status, 200);
    assert.deepEqual((await afterDeleteRes.json()).remoteBranches, ["main"]);

    const outReady = await outGitViewer.readyPromise;
    const outHtml = await (await fetch(`${outReady.url}/`)).text();
    const outToken = outHtml.match(/<meta name="ctxbin-token" content="([a-f0-9]+)">/)[1];
    const outInfo = await (
      await fetch(`${outReady.url}/api/info`, { headers: { "X-Ctxbin-Token": outToken } })
    ).json();
    assert.equal(outInfo.gitCheckProject, null);

    const outGitStatus = await fetch(`${outReady.url}/api/branches/git-status`, {
      headers: { "X-Ctxbin-Token": outToken },
    });
    assert.equal(outGitStatus.status, 400);

    inGitViewer.proc.kill("SIGINT");
    outGitViewer.proc.kill("SIGINT");
    assert.equal((await inGitViewer.exitPromise).code, 0);
    assert.equal((await outGitViewer.exitPromise).code, 0);
  } finally {
    inGitViewer.proc.kill("SIGKILL");
    outGitViewer.proc.kill("SIGKILL");
    await mock.close();
    await fs.rm(rootTmp, { recursive: true, force: true });
  }
});
