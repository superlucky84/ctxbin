const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  BRANCH_HASH,
  SKILLPACK_HEADER,
  SKILLREF_HEADER,
  buildResumePrompt,
  detectResumeLang,
  createSkillpackFromDir,
  createSkillrefValue,
  injectMetadata,
  parseLsRemoteHeads,
  sanitizeGitError,
  setBranch,
  startViewerServer,
  CtxbinError,
} = require("../dist/index.js");

function createMemoryStore(initial = {}) {
  const hashes = new Map();
  const calls = [];
  for (const [hash, entries] of Object.entries(initial)) {
    hashes.set(hash, new Map(Object.entries(entries)));
  }
  return {
    hashes,
    calls,
    async get(hash, field) {
      calls.push(["get", hash, field]);
      return hashes.get(hash)?.get(field) ?? null;
    },
    async set(hash, field, value) {
      calls.push(["set", hash, field]);
      let map = hashes.get(hash);
      if (!map) {
        map = new Map();
        hashes.set(hash, map);
      }
      map.set(field, value);
    },
    async delete(hash, field) {
      calls.push(["delete", hash, field]);
      hashes.get(hash)?.delete(field);
    },
    async keys(hash) {
      calls.push(["keys", hash]);
      const map = hashes.get(hash);
      if (!map) return [];
      return [...map.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    },
    async list(hash) {
      calls.push(["list", hash]);
      const map = hashes.get(hash);
      if (!map) return [];
      return [...map.entries()]
        .map(([field, value]) => ({ field, value }))
        .sort((a, b) => a.field.localeCompare(b.field));
    },
  };
}

async function apiJson(handle, method, urlPath, body) {
  const res = await fetch(`${handle.url}${urlPath}`, {
    method,
    headers: {
      "X-Ctxbin-Token": handle.token,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data, headers: res.headers };
}

test("viewer API /api/info exposes sanitized storeHost and never leaks credentials", async () => {
  const store = createMemoryStore();
  const handle = await startViewerServer({
    store,
    storeUrl: "https://user:secret-pass@my-db.upstash.io:443/path?token=leaked",
    version: "1.9.0",
    port: 0,
    defaultProject: "@acme/app",
    readonly: false,
  });

  try {
    const res = await apiJson(handle, "GET", "/api/info");
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, {
      version: "1.9.0",
      storeHost: "my-db.upstash.io",
      defaultProject: "@acme/app",
      gitCheckProject: null,
      readonly: false,
    });
    assert.equal(JSON.stringify(res.data).includes("secret-pass"), false);
    assert.equal(JSON.stringify(res.data).includes("leaked"), false);
  } finally {
    await handle.close();
  }
});

test("viewer API branches CRUD, filtering, [ctx] badge, and optional withCtx delete", async () => {
  const store = createMemoryStore({
    ctx: {
      "proj-a/feat/one": injectMetadata("# Context One", { savedAt: "2026-12-20T00:00:00.000Z", by: "claude" }),
      "@acme/app/feat/two": "# Raw Context Two",
    },
    [BRANCH_HASH]: {
      "broken/entry": "not-json",
    },
  });
  await setBranch(store, "proj-a/feat/one", { desc: "First feature", by: "claude" });
  await setBranch(store, "@acme/app/feat/two", { desc: "Second feature", status: "done", by: "codex" });

  const handle = await startViewerServer({
    store,
    storeUrl: "https://example.upstash.io",
    version: "1.9.0",
    port: 0,
  });

  try {
    // List all branches
    const allRes = await apiJson(handle, "GET", "/api/branches");
    assert.equal(allRes.status, 200);
    assert.deepEqual(allRes.data.projects, ["@acme/app", "proj-a"]);
    assert.equal(allRes.data.items.length, 2);
    assert.equal(allRes.data.items[0].key, "proj-a/feat/one");
    assert.equal(allRes.data.items[0].hasCtx, true);
    assert.equal(allRes.data.warnings.length, 1);

    // Filter by project and status
    const filtered = await apiJson(
      handle,
      "GET",
      `/api/branches?project=${encodeURIComponent("@acme/app")}&status=done`
    );
    assert.equal(filtered.status, 200);
    assert.equal(filtered.data.items.length, 1);
    assert.equal(filtered.data.items[0].key, "@acme/app/feat/two");
    assert.deepEqual(filtered.data.projects, ["@acme/app", "proj-a"]);

    // Create/update branch
    const createRes = await apiJson(handle, "POST", "/api/branches", {
      key: "proj-a/feat/three",
      desc: "Third feature",
      by: "viewer",
    });
    assert.equal(createRes.status, 200);
    assert.equal(createRes.data.record.status, "active");
    assert.equal(createRes.data.record.desc, "Third feature");

    // Mark done (does not delete branch or ctx)
    const doneRes = await apiJson(handle, "POST", "/api/branches/done", {
      key: "proj-a/feat/one",
      desc: "First feature shipped",
    });
    assert.equal(doneRes.status, 200);
    assert.equal(doneRes.data.record.status, "done");
    assert.ok(doneRes.data.record.doneAt);
    assert.ok(await store.get("ctx", "proj-a/feat/one"));

    // Delete without withCtx keeps ctx
    const delKeepCtx = await apiJson(
      handle,
      "DELETE",
      `/api/branches?key=${encodeURIComponent("@acme/app/feat/two")}`
    );
    assert.equal(delKeepCtx.status, 200);
    assert.equal(delKeepCtx.data.withCtx, false);
    assert.equal(await store.get(BRANCH_HASH, "@acme/app/feat/two"), null);
    assert.equal(await store.get("ctx", "@acme/app/feat/two"), "# Raw Context Two");

    // Delete with withCtx=1 removes both
    const delWithCtx = await apiJson(
      handle,
      "DELETE",
      `/api/branches?key=${encodeURIComponent("proj-a/feat/one")}&withCtx=1`
    );
    assert.equal(delWithCtx.status, 200);
    assert.equal(delWithCtx.data.withCtx, true);
    assert.equal(await store.get(BRANCH_HASH, "proj-a/feat/one"), null);
    assert.equal(await store.get("ctx", "proj-a/feat/one"), null);
  } finally {
    await handle.close();
  }
});

test("viewer API ctx uses lazy HKEYS list, handles metadata/raw, edit, and delete", async () => {
  const store = createMemoryStore({
    ctx: {
      "@acme/app/feat/nested/path": injectMetadata("## Hello\nBody text", {
        savedAt: "2026-12-20T01:02:03.000Z",
        by: "antigravity",
      }),
      "plain-key": "No header body",
    },
  });

  const handle = await startViewerServer({
    store,
    storeUrl: "https://example.upstash.io",
    version: "1.9.0",
    port: 0,
  });

  try {
    const listRes = await apiJson(handle, "GET", "/api/ctx");
    assert.equal(listRes.status, 200);
    assert.deepEqual(listRes.data.keys, ["@acme/app/feat/nested/path", "plain-key"]);
    assert.deepEqual(listRes.data.projects, ["@acme/app"]);
    // Verify HKEYS (keys) was used instead of HGETALL (list)
    assert.deepEqual(store.calls, [["keys", "ctx"]]);

    const itemRes = await apiJson(
      handle,
      "GET",
      `/api/ctx/item?key=${encodeURIComponent("@acme/app/feat/nested/path")}`
    );
    assert.equal(itemRes.status, 200);
    assert.equal(itemRes.data.body, "## Hello\nBody text");
    assert.deepEqual(itemRes.data.meta, {
      savedAt: "2026-12-20T01:02:03.000Z",
      by: "antigravity",
    });

    const plainRes = await apiJson(handle, "GET", `/api/ctx/item?key=plain-key`);
    assert.equal(plainRes.status, 200);
    assert.equal(plainRes.data.meta, null);
    assert.equal(plainRes.data.body, "No header body");

    const missingRes = await apiJson(handle, "GET", `/api/ctx/item?key=does-not-exist`);
    assert.equal(missingRes.status, 404);
    assert.equal(missingRes.data.error.code, "NOT_FOUND");

    // Edit with metadata injection
    const putRes = await apiJson(handle, "PUT", "/api/ctx/item", {
      key: "@acme/app/feat/nested/path",
      body: "## Updated\nNew content",
      by: "viewer",
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.data.body, "## Updated\nNew content");
    assert.equal(putRes.data.meta.by, "viewer");
    assert.ok(putRes.data.meta.savedAt);
    assert.ok(putRes.data.raw.startsWith("ctxbin-meta@1\n"));

    // Delete ctx
    const delRes = await apiJson(handle, "DELETE", `/api/ctx/item?key=plain-key`);
    assert.equal(delRes.status, 200);
    assert.equal(await store.get("ctx", "plain-key"), null);
  } finally {
    await handle.close();
  }
});

test("viewer API inspects markdown, skillref, skillpack, corrupt skillpack, and agents", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-viewer-skillpack-test-"));
  await fs.mkdir(path.join(tmpDir, "scripts"), { recursive: true });
  await fs.writeFile(path.join(tmpDir, "SKILL.md"), "# Packed Skill\n", "utf8");
  await fs.writeFile(path.join(tmpDir, "scripts", "run.sh"), "#!/bin/sh\necho hi\n", "utf8");
  const skillpackValue = await createSkillpackFromDir(tmpDir);
  await fs.rm(tmpDir, { recursive: true, force: true });

  const skillrefValue = createSkillrefValue(
    "https://github.com/superlucky84/ctxbin",
    "skills/ctxbin",
    "b648927789bf3cd8a06ff4b72ec32086fc415292"
  );

  const store = createMemoryStore({
    skill: {
      "md-skill": injectMetadata("# Markdown Skill", { savedAt: "2026-12-20T00:00:00.000Z" }),
      "ref-skill": skillrefValue,
      "pack-skill": skillpackValue,
      "corrupt-pack": `${SKILLPACK_HEADER}not-a-valid-gzip`,
    },
    agent: {
      reviewer: injectMetadata("# Reviewer Agent\nBe thorough.", {
        savedAt: "2026-12-21T00:00:00.000Z",
        by: "claude",
      }),
    },
  });

  const handle = await startViewerServer({
    store,
    storeUrl: "https://example.upstash.io",
    version: "1.9.0",
    port: 0,
  });

  try {
    const skillsList = await apiJson(handle, "GET", "/api/skills");
    assert.equal(skillsList.status, 200);
    assert.deepEqual(skillsList.data.keys, ["corrupt-pack", "md-skill", "pack-skill", "ref-skill"]);

    const mdSkill = await apiJson(handle, "GET", "/api/skills/item?key=md-skill");
    assert.equal(mdSkill.status, 200);
    assert.equal(mdSkill.data.type, "string");
    assert.equal(mdSkill.data.body, "# Markdown Skill");
    assert.equal(mdSkill.data.meta.savedAt, "2026-12-20T00:00:00.000Z");

    const refSkill = await apiJson(handle, "GET", "/api/skills/item?key=ref-skill");
    assert.equal(refSkill.status, 200);
    assert.equal(refSkill.data.type, "skillref");
    assert.equal(refSkill.data.skillref.url, "https://github.com/superlucky84/ctxbin");
    assert.equal(refSkill.data.skillref.path, "skills/ctxbin");
    assert.equal(refSkill.data.skillref.ref, "b648927789bf3cd8a06ff4b72ec32086fc415292");

    const packSkill = await apiJson(handle, "GET", "/api/skills/item?key=pack-skill");
    assert.equal(packSkill.status, 200);
    assert.equal(packSkill.data.type, "skillpack");
    assert.ok(packSkill.data.archiveBytes > 0);
    assert.equal(packSkill.data.inspectError, undefined);
    const paths = packSkill.data.entries.map((e) => e.path);
    assert.ok(paths.includes("SKILL.md"));
    assert.ok(paths.includes("scripts/run.sh"));

    const corruptPack = await apiJson(handle, "GET", "/api/skills/item?key=corrupt-pack");
    assert.equal(corruptPack.status, 200);
    assert.equal(corruptPack.data.type, "skillpack");
    assert.deepEqual(corruptPack.data.entries, []);
    assert.ok(typeof corruptPack.data.inspectError === "string" && corruptPack.data.inspectError.length > 0);

    const agentsList = await apiJson(handle, "GET", "/api/agents");
    assert.equal(agentsList.status, 200);
    assert.deepEqual(agentsList.data.keys, ["reviewer"]);

    const agentItem = await apiJson(handle, "GET", "/api/agents/item?key=reviewer");
    assert.equal(agentItem.status, 200);
    assert.equal(agentItem.data.body, "# Reviewer Agent\nBe thorough.");
    assert.equal(agentItem.data.meta.by, "claude");
  } finally {
    await handle.close();
  }
});

test("viewer API --readonly rejects all mutating endpoints with 403 while allowing reads", async () => {
  const store = createMemoryStore({
    ctx: { "proj/main": "hello" },
  });
  await setBranch(store, "proj/feat/ro", { desc: "Read only check" });

  const handle = await startViewerServer({
    store,
    storeUrl: "https://example.upstash.io",
    version: "1.9.0",
    port: 0,
    readonly: true,
  });

  try {
    const info = await apiJson(handle, "GET", "/api/info");
    assert.equal(info.status, 200);
    assert.equal(info.data.readonly, true);

    const mutations = [
      ["POST", "/api/branches", { key: "proj/feat/new", desc: "nope" }],
      ["POST", "/api/branches/done", { key: "proj/feat/ro" }],
      ["DELETE", "/api/branches?key=proj%2Ffeat%2Fro", undefined],
      ["PUT", "/api/ctx/item", { key: "proj/main", body: "nope" }],
      ["DELETE", "/api/ctx/item?key=proj%2Fmain", undefined],
    ];

    for (const [method, urlPath, body] of mutations) {
      const res = await apiJson(handle, method, urlPath, body);
      assert.equal(res.status, 403, `${method} ${urlPath} should return 403`);
      assert.equal(res.data.error.code, "READONLY");
    }

    // Confirm data untouched
    assert.equal(await store.get("ctx", "proj/main"), "hello");
    assert.ok(await store.get(BRANCH_HASH, "proj/feat/ro"));
  } finally {
    await handle.close();
  }
});

test("hardening: special keys, raw ctx save, invalid keys, corrupt gzip skillpack, and method/route errors", async () => {
  const fakeGzip = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff, 0xff, 0xff]).toString("base64");
  const specialKey = "@scope/pkg/feat/sub+branch#1?v=2 한글";
  const store = createMemoryStore({
    ctx: {
      [specialKey]: "plain body without metadata",
    },
    skill: {
      "bad-gzip-pack": `${SKILLPACK_HEADER}${fakeGzip}`,
      "bad-ref": `${SKILLREF_HEADER}{not-valid-json`,
    },
  });

  const handle = await startViewerServer({
    store,
    storeUrl: "https://example.upstash.io",
    version: "1.9.0",
    port: 0,
  });

  try {
    // URL-encoded special characters round-trip cleanly
    const specialRes = await apiJson(
      handle,
      "GET",
      `/api/ctx/item?key=${encodeURIComponent(specialKey)}`
    );
    assert.equal(specialRes.status, 200);
    assert.equal(specialRes.data.key, specialKey);
    assert.equal(specialRes.data.body, "plain body without metadata");
    assert.equal(specialRes.data.meta, null);

    // PUT ctx with raw: true preserves exact payload without injecting metadata
    const rawPut = await apiJson(handle, "PUT", "/api/ctx/item", {
      key: "raw/item",
      body: "exact raw text",
      raw: true,
    });
    assert.equal(rawPut.status, 200);
    assert.equal(rawPut.data.raw, "exact raw text");
    assert.equal(rawPut.data.meta, null);

    // Reject whitespace / control-char keys and bad status filters
    const badKeyPut = await apiJson(handle, "PUT", "/api/ctx/item", {
      key: " leading-space",
      body: "x",
    });
    assert.equal(badKeyPut.status, 400);
    assert.equal(badKeyPut.data.error.code, "INVALID_INPUT");

    const ctrlKeyPut = await apiJson(handle, "PUT", "/api/ctx/item", {
      key: "bad\nkey",
      body: "x",
    });
    assert.equal(ctrlKeyPut.status, 400);

    const badStatus = await apiJson(handle, "GET", "/api/branches?status=archived");
    assert.equal(badStatus.status, 400);

    // Corrupt gzip skillpack with valid 0x1f 0x8b magic returns inspectError without crashing
    const badPack = await apiJson(handle, "GET", "/api/skills/item?key=bad-gzip-pack");
    assert.equal(badPack.status, 200);
    assert.equal(badPack.data.type, "skillpack");
    assert.deepEqual(badPack.data.entries, []);
    assert.ok(badPack.data.inspectError);

    // Corrupt skillref returns structured inspectError without crashing
    const badRef = await apiJson(handle, "GET", "/api/skills/item?key=bad-ref");
    assert.equal(badRef.status, 200);
    assert.equal(badRef.data.type, "skillref");
    assert.equal(badRef.data.skillref, null);
    assert.ok(badRef.data.inspectError);

    // Unsupported methods and unknown API routes
    const badMethod = await apiJson(handle, "POST", "/api/info", {});
    assert.equal(badMethod.status, 405);

    const unknownRoute = await apiJson(handle, "GET", "/api/nonexistent");
    assert.equal(unknownRoute.status, 404);
  } finally {
    await handle.close();
  }
});

test("viewer API /api/branches/git-status handles non-git, readonly git check, and failure cleanly", async () => {
  const store = createMemoryStore();

  // Outside git -> 400 NOT_IN_GIT
  const noGitHandle = await startViewerServer({
    store,
    storeUrl: "https://example.upstash.io",
    version: "1.10.1",
    port: 0,
  });
  try {
    const info = await apiJson(noGitHandle, "GET", "/api/info");
    assert.equal(info.data.gitCheckProject, null);
    const gitRes = await apiJson(noGitHandle, "GET", "/api/branches/git-status");
    assert.equal(gitRes.status, 400);
    assert.equal(gitRes.data.error.code, "NOT_IN_GIT");
  } finally {
    await noGitHandle.close();
  }

  // Inside git + --readonly -> 200 allowed
  const gitHandle = await startViewerServer({
    store,
    storeUrl: "https://example.upstash.io",
    version: "1.10.1",
    port: 0,
    gitProject: "ctxbin",
    readonly: true,
    checkGitRemoteBranches: async () => ["feat/live", "main"],
  });
  try {
    const info = await apiJson(gitHandle, "GET", "/api/info");
    assert.equal(info.data.gitCheckProject, "ctxbin");
    const gitRes = await apiJson(gitHandle, "GET", "/api/branches/git-status");
    assert.equal(gitRes.status, 200);
    assert.equal(gitRes.data.project, "ctxbin");
    assert.equal(gitRes.data.remote, "origin");
    assert.deepEqual(gitRes.data.remoteBranches, ["feat/live", "main"]);
    assert.ok(gitRes.data.checkedAt);
  } finally {
    await gitHandle.close();
  }

  // Failure -> 502 NETWORK
  const failHandle = await startViewerServer({
    store,
    storeUrl: "https://example.upstash.io",
    version: "1.10.1",
    port: 0,
    gitProject: "ctxbin",
    checkGitRemoteBranches: async () => {
      throw new CtxbinError("NETWORK", "git ls-remote origin failed: offline");
    },
  });
  try {
    const gitRes = await apiJson(failHandle, "GET", "/api/branches/git-status");
    assert.equal(gitRes.status, 502);
    assert.equal(gitRes.data.error.code, "NETWORK");
  } finally {
    await failHandle.close();
  }
});

test("parseLsRemoteHeads, sanitizeGitError, and buildResumePrompt handle edge cases safely", () => {
  const sample = [
    "aaaa1111\trefs/heads/main",
    "bbbb2222\trefs/heads/feat/viewer-ui",
    "cccc3333\trefs/tags/ctxbin@1.10.0",
    "dddd4444\trefs/heads/feat/viewer-ui",
    "invalid-line-without-tab",
    "",
  ].join("\r\n");
  assert.deepEqual(parseLsRemoteHeads(sample), ["feat/viewer-ui", "main"]);

  // Redact embedded remote credentials and bound stderr length
  const leakedErr =
    "fatal: unable to access 'https://alice:ghp_TOPSECRET123@github.com/org/repo.git/': Failed to connect";
  const safeErr = sanitizeGitError(leakedErr);
  assert.equal(safeErr.includes("ghp_TOPSECRET123"), false);
  assert.equal(safeErr.includes("alice"), false);
  assert.ok(safeErr.includes("https://***@github.com/org/repo.git/"));
  assert.ok(sanitizeGitError("x".repeat(500)).length <= 300);

  assert.equal(
    buildResumePrompt({ key: "ctxbin/feat/viewer", hasCtx: true }),
    "Run `npx ctxbin ctx load ctxbin/feat/viewer` and continue from # next."
  );
  assert.equal(
    buildResumePrompt({ key: "plain-memo", hasCtx: true }),
    "Run `npx ctxbin ctx load plain-memo` and continue from # next."
  );
  assert.equal(
    buildResumePrompt({ key: "@acme/app/feat/a b", hasCtx: true }),
    "Run `npx ctxbin ctx load '@acme/app/feat/a b'` and continue from # next."
  );
  assert.equal(
    buildResumePrompt({ key: "proj/feat/`id`;$(x)'q", hasCtx: true }),
    "Run ``npx ctxbin ctx load 'proj/feat/`id`;$(x)'\\''q'`` and continue from # next."
  );
  assert.equal(
    buildResumePrompt({
      key: "ctxbin/feat/no-ctx",
      hasCtx: false,
      branch: "feat/no-ctx",
      desc: "Add resume\nbutton",
    }),
    "Continue work on branch feat/no-ctx (Add resume button). Run `npx ctxbin branch load ctxbin/feat/no-ctx` for branch details."
  );
  assert.equal(
    buildResumePrompt({
      key: "ctxbin/feat/no-desc",
      hasCtx: false,
      branch: "feat/no-desc",
    }),
    "Continue work on branch feat/no-desc. Run `npx ctxbin branch load ctxbin/feat/no-desc` for branch details."
  );

  // Browser locale auto-detection for resume prompt (ko* -> ko, others -> en)
  assert.equal(detectResumeLang("ko"), "ko");
  assert.equal(detectResumeLang("ko-KR"), "ko");
  assert.equal(detectResumeLang("KO_KR"), "ko");
  assert.equal(detectResumeLang(["ko-KR", "en-US"]), "ko");
  assert.equal(detectResumeLang(["en-US", "ko-KR"]), "en");
  assert.equal(detectResumeLang("en-US"), "en");
  assert.equal(detectResumeLang("ja-JP"), "en");
  assert.equal(detectResumeLang(""), "en");
  assert.equal(detectResumeLang(null), "en");

  assert.equal(
    buildResumePrompt({ key: "ctxbin/feat/viewer", hasCtx: true, lang: "ko" }),
    "`npx ctxbin ctx load ctxbin/feat/viewer` 실행해서 컨텍스트 불러오고 # next부터 이어서 작업해줘."
  );
  assert.equal(
    buildResumePrompt({
      key: "ctxbin/feat/no-ctx",
      hasCtx: false,
      branch: "feat/no-ctx",
      desc: "한국어 요약",
      lang: "ko",
    }),
    "feat/no-ctx (한국어 요약) 브랜치 작업 이어서 진행해줘. (`npx ctxbin branch load ctxbin/feat/no-ctx`로 브랜치 상세 확인)"
  );
});
