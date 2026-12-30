const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const { startViewerServer, DEFAULT_VIEWER_PORT, CtxbinError } = require("../dist/index.js");

const CLI_PATH = path.join(__dirname, "..", "dist", "cli.js");

function createEmptyStore() {
  return {
    async get() { return null; },
    async set() {},
    async delete() {},
    async keys() { return []; },
    async list() { return []; },
  };
}

function rawHttpRequest({ port, method = "GET", path: reqPath = "/", headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      }
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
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

test("viewer server serves HTML shell with token + CSP, static assets, and enforces security guards", async () => {
  const assetsDir = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-viewer-assets-"));
  await fs.writeFile(path.join(assetsDir, "app.js"), "console.log('ok');", "utf8");
  await fs.writeFile(path.join(assetsDir, "app.css"), "body{margin:0}", "utf8");

  const handle = await startViewerServer({
    store: createEmptyStore(),
    storeUrl: "https://example.upstash.io",
    version: "1.9.0",
    port: 0,
    assetsDir,
  });

  try {
    // HTML shell + CSP + token meta tag
    const htmlRes = await rawHttpRequest({
      port: handle.port,
      path: "/",
      headers: { Host: `127.0.0.1:${handle.port}` },
    });
    assert.equal(htmlRes.status, 200);
    assert.match(htmlRes.headers["content-type"], /text\/html/);
    assert.match(htmlRes.headers["content-security-policy"], /script-src 'self'/);
    assert.equal(htmlRes.headers["x-content-type-options"], "nosniff");
    assert.equal(htmlRes.headers["cache-control"], "no-store");
    assert.ok(htmlRes.body.includes(`<meta name="ctxbin-token" content="${handle.token}">`));

    // Static assets allowlist
    const jsRes = await rawHttpRequest({
      port: handle.port,
      path: "/assets/app.js",
      headers: { Host: `127.0.0.1:${handle.port}` },
    });
    assert.equal(jsRes.status, 200);
    assert.equal(jsRes.body, "console.log('ok');");

    const traversalRes = await rawHttpRequest({
      port: handle.port,
      path: "/assets/../package.json",
      headers: { Host: `127.0.0.1:${handle.port}` },
    });
    assert.equal(traversalRes.status, 404);

    // DNS rebinding Host guard
    const badHost = await rawHttpRequest({
      port: handle.port,
      path: "/api/info",
      headers: {
        Host: "evil.example:4317",
        "X-Ctxbin-Token": handle.token,
      },
    });
    assert.equal(badHost.status, 403);

    // Foreign Origin and empty Origin guards
    const badOrigin = await rawHttpRequest({
      port: handle.port,
      path: "/api/info",
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Origin: "https://evil.example",
        "X-Ctxbin-Token": handle.token,
      },
    });
    assert.equal(badOrigin.status, 403);

    const emptyOrigin = await rawHttpRequest({
      port: handle.port,
      path: "/api/info",
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        Origin: "",
        "X-Ctxbin-Token": handle.token,
      },
    });
    assert.equal(emptyOrigin.status, 403);

    // Missing or invalid token guard
    const noToken = await rawHttpRequest({
      port: handle.port,
      path: "/api/info",
      headers: { Host: `127.0.0.1:${handle.port}` },
    });
    assert.equal(noToken.status, 403);

    const wrongToken = await rawHttpRequest({
      port: handle.port,
      path: "/api/info",
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        "X-Ctxbin-Token": "0".repeat(handle.token.length),
      },
    });
    assert.equal(wrongToken.status, 403);

    // Valid token + localhost Host/Origin succeeds
    const okRes = await rawHttpRequest({
      port: handle.port,
      path: "/api/info",
      headers: {
        Host: `localhost:${handle.port}`,
        Origin: `http://localhost:${handle.port}`,
        "X-Ctxbin-Token": handle.token,
      },
    });
    assert.equal(okRes.status, 200);

    // Malformed JSON -> 400
    const badJson = await rawHttpRequest({
      port: handle.port,
      method: "POST",
      path: "/api/branches",
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        "X-Ctxbin-Token": handle.token,
        "Content-Type": "application/json",
      },
      body: "{bad-json",
    });
    assert.equal(badJson.status, 400);

    // Oversized body (> 2MB) -> 413
    const hugeBody = JSON.stringify({ key: "proj/big", body: "a".repeat(2 * 1024 * 1024 + 100) });
    const tooBig = await rawHttpRequest({
      port: handle.port,
      method: "PUT",
      path: "/api/ctx/item",
      headers: {
        Host: `127.0.0.1:${handle.port}`,
        "X-Ctxbin-Token": handle.token,
        "Content-Type": "application/json",
      },
      body: hugeBody,
    });
    assert.equal(tooBig.status, 413);
    assert.equal(JSON.parse(tooBig.body).error.code, "PAYLOAD_TOO_LARGE");
  } finally {
    await handle.close();
    await fs.rm(assetsDir, { recursive: true, force: true });
  }
});

test("viewer server fails fast on busy explicit port and falls back when port is omitted", async () => {
  const first = await startViewerServer({
    store: createEmptyStore(),
    storeUrl: "https://example.upstash.io",
    version: "1.9.0",
    port: 0,
  });

  try {
    await assert.rejects(
      () =>
        startViewerServer({
          store: createEmptyStore(),
          storeUrl: "https://example.upstash.io",
          version: "1.9.0",
          port: first.port,
        }),
      (err) => err instanceof CtxbinError && err.code === "IO" && /already in use/i.test(err.message)
    );
  } finally {
    await first.close();
  }
});

test("CLI viewer validates flags and isolates viewer-only flags from other commands", async () => {
  const env = { ...process.env };
  delete env.CTXBIN_STORE_URL;
  delete env.CTXBIN_STORE_TOKEN;

  const badCases = [
    [["viewer", "extra"], /positional/i],
    [["viewer", "--port", "abc"], /invalid --port/i],
    [["viewer", "--port", "70000"], /invalid --port/i],
    [["viewer", "--project", "   "], /--project must not be empty/i],
    [["viewer", "--force"], /viewer does not accept --force/i],
    [["ctx", "list", "--port", "4317"], /--port is only valid for viewer/i],
    [["help", "--readonly"], /--readonly is only valid for viewer/i],
    [["branch", "list", "--no-open"], /branch list does not accept --no-open/i],
  ];

  for (const [args, pattern] of badCases) {
    const res = await runCli(args, { env });
    assert.equal(res.status, 1, `expected failure for: ${args.join(" ")}`);
    assert.match(res.stderr, /CTXBIN_ERR INVALID_INPUT:/);
    assert.match(res.stderr, pattern);
  }
});

test("hardening: default port falls back when 4317 is busy, runtime deps stay minimal, and bundle stays under 60KB", async () => {
  // Occupy DEFAULT_VIEWER_PORT if currently free and verify automatic fallback
  const blocker = http.createServer((_req, res) => res.end());
  let blockingDefault = false;
  try {
    await new Promise((resolve, reject) => {
      blocker.once("error", reject);
      blocker.once("listening", resolve);
      blocker.listen(DEFAULT_VIEWER_PORT, "127.0.0.1");
    });
    blockingDefault = true;
  } catch {
    // Port 4317 is already occupied externally, which also tests fallback!
  }

  let handle;
  try {
    handle = await startViewerServer({
      store: createEmptyStore(),
      storeUrl: "https://example.upstash.io",
      version: "1.9.0",
    });
    assert.notEqual(handle.port, DEFAULT_VIEWER_PORT);
    assert.ok(handle.port > 0);
  } finally {
    if (handle) await handle.close();
    if (blockingDefault) {
      await new Promise((resolve) => blocker.close(resolve));
    }
  }

  // Verify zero new runtime npm dependencies
  const pkg = JSON.parse(await fs.readFile(path.join(__dirname, "..", "package.json"), "utf8"));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["smol-toml", "tar", "yaml"]);
  assert.ok(pkg.devDependencies.lithent, "lithent must live in devDependencies only");

  // Verify built viewer assets stay lightweight (<= 60 KB uncompressed)
  const viewerDir = path.join(__dirname, "..", "dist", "viewer");
  const jsStat = await fs.stat(path.join(viewerDir, "app.js"));
  const cssStat = await fs.stat(path.join(viewerDir, "app.css"));
  const totalBytes = jsStat.size + cssStat.size;
  assert.ok(jsStat.size > 0 && cssStat.size > 0);
  assert.ok(
    totalBytes <= 60 * 1024,
    `viewer assets (${totalBytes} bytes) exceeded 60 KB budget`
  );

  // Verify non-viewer CLI startup works without dist/viewer/ assets present
  const isolatedDir = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-cli-isolated-"));
  try {
    const isolatedDist = path.join(isolatedDir, "dist");
    await fs.mkdir(isolatedDist, { recursive: true });
    const isolatedCli = path.join(isolatedDist, "cli.js");
    await fs.copyFile(CLI_PATH, isolatedCli);
    await fs.copyFile(
      path.join(__dirname, "..", "package.json"),
      path.join(isolatedDir, "package.json")
    );
    const res = await new Promise((resolve) => {
      const proc = spawn("node", [isolatedCli, "--version"], {
        env: { ...process.env, NODE_PATH: path.join(__dirname, "..", "node_modules") },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      proc.stdout.on("data", (d) => (stdout += d.toString()));
      proc.stderr.on("data", (d) => (stderr += d.toString()));
      proc.on("close", (status) => resolve({ status, stdout, stderr }));
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout.trim(), /^\d+\.\d+\.\d+/);
  } finally {
    await fs.rm(isolatedDir, { recursive: true, force: true });
  }
});
