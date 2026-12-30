import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Store } from "../store";
import { CtxbinError } from "../errors";
import {
  deleteBranch,
  isBranchStatus,
  listBranches,
  markBranchDone,
  normalizeActor,
  setBranch,
  splitBranchKey,
} from "../branch";
import { extractMetadata, injectMetadata, stripMetadata } from "../metadata";
import { detectSkillValueType } from "../value";
import { parseSkillrefValue } from "../skillref";
import { listTarEntries } from "../tar-utils";
import { MAX_SKILLPACK_BYTES, SKILLPACK_HEADER } from "../constants";
import { listOriginBranches } from "./git-check";
import type {
  ViewerBranchDeleteResponse,
  ViewerBranchMutationResponse,
  ViewerBranchesResponse,
  ViewerCtxListResponse,
  ViewerDeleteResponse,
  ViewerErrorBody,
  ViewerGitStatusResponse,
  ViewerInfo,
  ViewerKeysResponse,
  ViewerSkillItemResponse,
  ViewerSkillpackEntry,
  ViewerTextItemResponse,
} from "./shared";

export const MAX_VIEWER_BODY_BYTES = 2 * 1024 * 1024;

export interface ViewerApiContext {
  store: Store;
  version: string;
  storeHost: string;
  defaultProject: string | null;
  gitRepoRoot?: string | null;
  gitProject?: string | null;
  checkGitRemoteBranches?: () => Promise<string[]>;
  readonly: boolean;
}

class ViewerApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function extractStoreHost(storeUrl: string): string {
  try {
    return new URL(storeUrl).host || "unknown";
  } catch {
    return "unknown";
  }
}

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  const payload: ViewerErrorBody = { error: { code, message } };
  sendJson(res, status, payload);
}

function statusForCtxbinError(err: CtxbinError): number {
  switch (err.code) {
    case "INVALID_INPUT":
    case "MISSING_KEY":
    case "INVALID_URL":
    case "INVALID_REF":
    case "INVALID_PATH":
    case "TYPE_MISMATCH":
    case "NOT_IN_GIT":
      return 400;
    case "NOT_FOUND":
      return 404;
    case "SIZE_LIMIT":
      return 413;
    case "NETWORK":
      return 502;
    default:
      return 500;
  }
}

function validateSimpleKey(raw: unknown, label: string): string {
  if (typeof raw !== "string") {
    throw new ViewerApiError(400, "INVALID_INPUT", `${label} key must be a string`);
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed !== raw) {
    throw new ViewerApiError(400, "INVALID_INPUT", `${label} key must not be empty or have surrounding whitespace`);
  }
  if (/[\r\n\0]/.test(trimmed)) {
    throw new ViewerApiError(400, "INVALID_INPUT", `${label} key contains invalid control characters`);
  }
  return trimmed;
}

function requireQueryKey(url: URL, label: string): string {
  const key = url.searchParams.get("key");
  if (key === null) {
    throw new ViewerApiError(400, "MISSING_KEY", `missing required query parameter: key`);
  }
  return validateSimpleKey(key, label);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const failOnce = (err: Error) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    };
    req.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_VIEWER_BODY_BYTES) {
        failOnce(
          new ViewerApiError(
            413,
            "PAYLOAD_TOO_LARGE",
            `request body exceeds ${MAX_VIEWER_BODY_BYTES} bytes`
          )
        );
        req.resume();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    });
    req.on("close", () => {
      if (!settled && !req.complete) {
        failOnce(new ViewerApiError(400, "INVALID_INPUT", "request aborted before body completed"));
      }
    });
    req.on("error", (err) => failOnce(err));
  });

  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) {
    throw new ViewerApiError(400, "INVALID_INPUT", "request body must be a JSON object");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ViewerApiError(400, "INVALID_INPUT", "request body is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ViewerApiError(400, "INVALID_INPUT", "request body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

async function listHashKeys(store: Store, hash: string): Promise<string[]> {
  if (store.keys) {
    return store.keys(hash);
  }
  const entries = await store.list(hash);
  return entries.map((e) => e.field).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function buildTextItemResponse(key: string, raw: string): ViewerTextItemResponse {
  return {
    key,
    raw,
    body: stripMetadata(raw),
    meta: extractMetadata(raw),
    bytes: Buffer.byteLength(raw, "utf8"),
  };
}

async function inspectSkillpack(key: string, raw: string): Promise<ViewerSkillItemResponse> {
  const bytes = Buffer.byteLength(raw, "utf8");
  const base64 = raw.slice(SKILLPACK_HEADER.length);
  const buffer = Buffer.from(base64, "base64");
  const archiveBytes = buffer.length;

  if (archiveBytes < 2 || buffer[0] !== 0x1f || buffer[1] !== 0x8b) {
    return {
      key,
      type: "skillpack",
      bytes,
      archiveBytes,
      entries: [],
      inspectError: "invalid skillpack archive (not gzip data)",
    };
  }
  if (archiveBytes > MAX_SKILLPACK_BYTES) {
    return {
      key,
      type: "skillpack",
      bytes,
      archiveBytes,
      entries: [],
      inspectError: `skillpack archive size ${archiveBytes} exceeds ${MAX_SKILLPACK_BYTES} bytes`,
    };
  }

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ctxbin-viewer-pack-"));
  const tarPath = path.join(tmpRoot, "skillpack.tar.gz");
  try {
    await fs.writeFile(tarPath, buffer);
    const rawEntries = await listTarEntries(tarPath);
    if (rawEntries.length === 0) {
      return {
        key,
        type: "skillpack",
        bytes,
        archiveBytes,
        entries: [],
        inspectError: "skillpack archive contained no readable entries",
      };
    }
    const entries: ViewerSkillpackEntry[] = rawEntries
      .map((entry) => ({
        path: entry.path,
        type: entry.type,
        size: entry.size,
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return {
      key,
      type: "skillpack",
      bytes,
      archiveBytes,
      entries,
    };
  } catch (err) {
    return {
      key,
      type: "skillpack",
      bytes,
      archiveBytes,
      entries: [],
      inspectError: err instanceof Error ? err.message : "failed to inspect skillpack archive",
    };
  } finally {
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  ctx: ViewerApiContext
): Promise<void> {
  const method = (req.method ?? "GET").toUpperCase();
  const pathname = url.pathname;

  try {
    if (ctx.readonly && method !== "GET" && method !== "HEAD") {
      throw new ViewerApiError(403, "READONLY", "viewer is running in read-only mode");
    }

    if (pathname === "/api/info") {
      if (method !== "GET") {
        throw new ViewerApiError(405, "METHOD_NOT_ALLOWED", "expected GET");
      }
      const hasGitCheck = Boolean(
        ctx.gitProject && (ctx.gitRepoRoot || ctx.checkGitRemoteBranches)
      );
      const info: ViewerInfo = {
        version: ctx.version,
        storeHost: ctx.storeHost,
        defaultProject: ctx.defaultProject,
        gitCheckProject: hasGitCheck ? ctx.gitProject! : null,
        readonly: ctx.readonly,
      };
      sendJson(res, 200, info);
      return;
    }

    if (pathname === "/api/branches/git-status") {
      if (method !== "GET") {
        throw new ViewerApiError(405, "METHOD_NOT_ALLOWED", "expected GET");
      }
      if (!ctx.gitProject || (!ctx.gitRepoRoot && !ctx.checkGitRemoteBranches)) {
        throw new ViewerApiError(
          400,
          "NOT_IN_GIT",
          "viewer was not started inside a git repository"
        );
      }
      const remoteBranches = ctx.checkGitRemoteBranches
        ? await ctx.checkGitRemoteBranches()
        : await listOriginBranches(ctx.gitRepoRoot!);
      const payload: ViewerGitStatusResponse = {
        project: ctx.gitProject,
        remote: "origin",
        remoteBranches,
        checkedAt: new Date().toISOString(),
      };
      sendJson(res, 200, payload);
      return;
    }

    if (pathname === "/api/branches") {
      if (method === "GET") {
        const projectFilter = url.searchParams.get("project")?.trim() || undefined;
        const statusParam = url.searchParams.get("status")?.trim() || undefined;
        if (statusParam !== undefined && !isBranchStatus(statusParam)) {
          throw new ViewerApiError(
            400,
            "INVALID_INPUT",
            `invalid status filter: ${statusParam}; expected active or done`
          );
        }

        const warnings: string[] = [];
        const allItems = await listBranches(ctx.store, {
          all: true,
          onWarning: (msg) => warnings.push(msg),
        });
        const projects = Array.from(
          new Set(allItems.map((item) => item.project).filter(Boolean))
        ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

        let items = allItems;
        if (projectFilter) {
          items = items.filter((item) => item.project === projectFilter);
        }
        if (statusParam) {
          items = items.filter((item) => item.record.status === statusParam);
        }

        const payload: ViewerBranchesResponse = { items, projects, warnings };
        sendJson(res, 200, payload);
        return;
      }

      if (method === "POST") {
        const body = await readJsonBody(req);
        if (typeof body.key !== "string") {
          throw new ViewerApiError(400, "INVALID_INPUT", "key is required");
        }
        if (typeof body.desc !== "string") {
          throw new ViewerApiError(400, "INVALID_INPUT", "desc is required");
        }
        if (body.status !== undefined && (typeof body.status !== "string" || !isBranchStatus(body.status))) {
          throw new ViewerApiError(400, "INVALID_INPUT", "status must be active or done");
        }
        if (body.by !== undefined && typeof body.by !== "string") {
          throw new ViewerApiError(400, "INVALID_INPUT", "by must be a string");
        }
        const record = await setBranch(ctx.store, body.key, {
          desc: body.desc,
          status: body.status,
          by: body.by,
        });
        const payload: ViewerBranchMutationResponse = { key: body.key, record };
        sendJson(res, 200, payload);
        return;
      }

      if (method === "DELETE") {
        const key = requireQueryKey(url, "branch");
        const withCtxParam = url.searchParams.get("withCtx");
        const withCtx = withCtxParam === "1" || withCtxParam === "true";
        await deleteBranch(ctx.store, key, { withCtx });
        const payload: ViewerBranchDeleteResponse = { deleted: true, key, withCtx };
        sendJson(res, 200, payload);
        return;
      }

      throw new ViewerApiError(405, "METHOD_NOT_ALLOWED", "expected GET, POST, or DELETE");
    }

    if (pathname === "/api/branches/done") {
      if (method !== "POST") {
        throw new ViewerApiError(405, "METHOD_NOT_ALLOWED", "expected POST");
      }
      const body = await readJsonBody(req);
      if (typeof body.key !== "string") {
        throw new ViewerApiError(400, "INVALID_INPUT", "key is required");
      }
      if (body.desc !== undefined && typeof body.desc !== "string") {
        throw new ViewerApiError(400, "INVALID_INPUT", "desc must be a string");
      }
      if (body.by !== undefined && typeof body.by !== "string") {
        throw new ViewerApiError(400, "INVALID_INPUT", "by must be a string");
      }
      const record = await markBranchDone(ctx.store, body.key, {
        desc: body.desc,
        by: body.by,
      });
      const payload: ViewerBranchMutationResponse = { key: body.key, record };
      sendJson(res, 200, payload);
      return;
    }

    if (pathname === "/api/ctx") {
      if (method !== "GET") {
        throw new ViewerApiError(405, "METHOD_NOT_ALLOWED", "expected GET");
      }
      const keys = await listHashKeys(ctx.store, "ctx");
      const projects = Array.from(
        new Set(keys.map((k) => splitBranchKey(k).project).filter(Boolean))
      ).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const payload: ViewerCtxListResponse = { keys, projects };
      sendJson(res, 200, payload);
      return;
    }

    if (pathname === "/api/ctx/item") {
      if (method === "GET") {
        const key = requireQueryKey(url, "ctx");
        const raw = await ctx.store.get("ctx", key);
        if (raw === null) {
          throw new ViewerApiError(404, "NOT_FOUND", `no value for ctx:${key}`);
        }
        sendJson(res, 200, buildTextItemResponse(key, raw));
        return;
      }

      if (method === "PUT") {
        const body = await readJsonBody(req);
        const key = validateSimpleKey(body.key, "ctx");
        if (typeof body.body !== "string") {
          throw new ViewerApiError(400, "INVALID_INPUT", "body must be a string");
        }
        if (body.by !== undefined && typeof body.by !== "string") {
          throw new ViewerApiError(400, "INVALID_INPUT", "by must be a string");
        }
        const rawFlag = body.raw === true;
        const cleanedBy = normalizeActor(body.by);
        const storedValue = rawFlag
          ? body.body
          : injectMetadata(body.body, {
              savedAt: new Date().toISOString(),
              ...(cleanedBy ? { by: cleanedBy } : {}),
            });
        await ctx.store.set("ctx", key, storedValue);
        sendJson(res, 200, buildTextItemResponse(key, storedValue));
        return;
      }

      if (method === "DELETE") {
        const key = requireQueryKey(url, "ctx");
        await ctx.store.delete("ctx", key);
        const payload: ViewerDeleteResponse = { deleted: true, key };
        sendJson(res, 200, payload);
        return;
      }

      throw new ViewerApiError(405, "METHOD_NOT_ALLOWED", "expected GET, PUT, or DELETE");
    }

    if (pathname === "/api/skills") {
      if (method !== "GET") {
        throw new ViewerApiError(405, "METHOD_NOT_ALLOWED", "expected GET");
      }
      const keys = await listHashKeys(ctx.store, "skill");
      const payload: ViewerKeysResponse = { keys };
      sendJson(res, 200, payload);
      return;
    }

    if (pathname === "/api/skills/item") {
      if (method !== "GET") {
        throw new ViewerApiError(405, "METHOD_NOT_ALLOWED", "expected GET");
      }
      const key = requireQueryKey(url, "skill");
      const raw = await ctx.store.get("skill", key);
      if (raw === null) {
        throw new ViewerApiError(404, "NOT_FOUND", `no value for skill:${key}`);
      }
      const valueType = detectSkillValueType(raw);
      if (valueType === "skillref") {
        let skillref: { url: string; path: string; ref?: string; track?: "default" } | null = null;
        let inspectError: string | undefined;
        try {
          skillref = parseSkillrefValue(raw);
        } catch (err) {
          inspectError = err instanceof Error ? err.message : "invalid skillref payload";
        }
        const payload: ViewerSkillItemResponse = {
          key,
          type: "skillref",
          raw,
          skillref,
          bytes: Buffer.byteLength(raw, "utf8"),
          ...(inspectError ? { inspectError } : {}),
        };
        sendJson(res, 200, payload);
        return;
      }
      if (valueType === "skillpack") {
        const payload = await inspectSkillpack(key, raw);
        sendJson(res, 200, payload);
        return;
      }
      const textItem = buildTextItemResponse(key, raw);
      const payload: ViewerSkillItemResponse = {
        ...textItem,
        type: "string",
      };
      sendJson(res, 200, payload);
      return;
    }

    if (pathname === "/api/agents") {
      if (method !== "GET") {
        throw new ViewerApiError(405, "METHOD_NOT_ALLOWED", "expected GET");
      }
      const keys = await listHashKeys(ctx.store, "agent");
      const payload: ViewerKeysResponse = { keys };
      sendJson(res, 200, payload);
      return;
    }

    if (pathname === "/api/agents/item") {
      if (method !== "GET") {
        throw new ViewerApiError(405, "METHOD_NOT_ALLOWED", "expected GET");
      }
      const key = requireQueryKey(url, "agent");
      const raw = await ctx.store.get("agent", key);
      if (raw === null) {
        throw new ViewerApiError(404, "NOT_FOUND", `no value for agent:${key}`);
      }
      sendJson(res, 200, buildTextItemResponse(key, raw));
      return;
    }

    throw new ViewerApiError(404, "NOT_FOUND", `unknown API route: ${pathname}`);
  } catch (err) {
    if (err instanceof ViewerApiError) {
      sendError(res, err.status, err.code, err.message);
      return;
    }
    if (err instanceof CtxbinError) {
      sendError(res, statusForCtxbinError(err), err.code, err.message);
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    sendError(res, 500, "IO", message);
  }
}
