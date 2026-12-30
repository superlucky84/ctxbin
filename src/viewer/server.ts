import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Store } from "../store";
import { CtxbinError } from "../errors";
import { extractStoreHost, handleApiRequest, sendJson } from "./api";

export const DEFAULT_VIEWER_PORT = 4317;

const LOOPBACK_HOST = "127.0.0.1";

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

const STATIC_ASSETS: Record<string, { filename: string; contentType: string }> = {
  "/assets/app.js": {
    filename: "app.js",
    contentType: "application/javascript; charset=utf-8",
  },
  "/assets/app.css": {
    filename: "app.css",
    contentType: "text/css; charset=utf-8",
  },
};

export interface ViewerServerOptions {
  store: Store;
  storeUrl: string;
  version: string;
  port?: number;
  defaultProject?: string | null;
  gitRepoRoot?: string | null;
  gitProject?: string | null;
  checkGitRemoteBranches?: () => Promise<string[]>;
  readonly?: boolean;
  assetsDir?: string;
}

export interface ViewerServerHandle {
  url: string;
  port: number;
  token: string;
  server: http.Server;
  close(): Promise<void>;
}

function isAllowedHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const normalized = hostHeader.trim().toLowerCase();
  if (normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}`) {
    return true;
  }
  return port === 80 && (normalized === "127.0.0.1" || normalized === "localhost");
}

function isAllowedOrigin(originHeader: string | undefined, port: number): boolean {
  if (originHeader === undefined) return true;
  const normalized = originHeader.trim().toLowerCase();
  if (normalized === `http://127.0.0.1:${port}` || normalized === `http://localhost:${port}`) {
    return true;
  }
  return port === 80 && (normalized === "http://127.0.0.1" || normalized === "http://localhost");
}

function tokensMatch(expected: string, provided: string | undefined): boolean {
  if (!provided) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function renderHtmlShell(token: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="ctxbin-token" content="${token}">
  <title>ctxbin viewer</title>
  <link rel="stylesheet" href="/assets/app.css">
  <script defer src="/assets/app.js"></script>
</head>
<body>
  <div id="app"></div>
</body>
</html>
`;
}

function listenOn(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("failed to determine listening port"));
        return;
      }
      resolve(addr.port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, LOOPBACK_HOST);
  });
}

export async function startViewerServer(opts: ViewerServerOptions): Promise<ViewerServerHandle> {
  const sessionToken = crypto.randomBytes(24).toString("hex");
  const storeHost = extractStoreHost(opts.storeUrl);
  const assetsDir = opts.assetsDir ?? path.resolve(__dirname, "viewer");
  const apiCtx = {
    store: opts.store,
    version: opts.version,
    storeHost,
    defaultProject: opts.defaultProject ?? null,
    gitRepoRoot: opts.gitRepoRoot ?? null,
    gitProject: opts.gitProject ?? null,
    checkGitRemoteBranches: opts.checkGitRemoteBranches,
    readonly: Boolean(opts.readonly),
  };

  let actualPort = 0;

  const server = http.createServer(async (req, res) => {
    try {
      const hostHeader = req.headers.host;
      if (!isAllowedHost(hostHeader, actualPort)) {
        sendJson(res, 403, { error: { code: "FORBIDDEN", message: "invalid Host header" } });
        return;
      }

      const originHeader = Array.isArray(req.headers.origin)
        ? req.headers.origin[0]
        : req.headers.origin;
      if (!isAllowedOrigin(originHeader, actualPort)) {
        sendJson(res, 403, { error: { code: "FORBIDDEN", message: "invalid Origin header" } });
        return;
      }

      let url: URL;
      try {
        url = new URL(req.url ?? "/", `http://${LOOPBACK_HOST}:${actualPort}`);
      } catch {
        sendJson(res, 400, { error: { code: "INVALID_INPUT", message: "malformed request URL" } });
        return;
      }

      const method = (req.method ?? "GET").toUpperCase();

      if (url.pathname.startsWith("/api/")) {
        const rawToken = req.headers["x-ctxbin-token"];
        const providedToken = Array.isArray(rawToken) ? rawToken[0] : rawToken;
        if (!tokensMatch(sessionToken, providedToken)) {
          sendJson(res, 403, {
            error: { code: "FORBIDDEN", message: "missing or invalid X-Ctxbin-Token" },
          });
          return;
        }
        await handleApiRequest(req, res, url, apiCtx);
        return;
      }

      if (url.pathname === "/" || url.pathname === "/index.html") {
        if (method !== "GET" && method !== "HEAD") {
          sendJson(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "expected GET" } });
          return;
        }
        const html = renderHtmlShell(sessionToken);
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": CSP_HEADER,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        });
        res.end(method === "HEAD" ? undefined : html);
        return;
      }

      const asset = STATIC_ASSETS[url.pathname];
      if (asset) {
        if (method !== "GET" && method !== "HEAD") {
          sendJson(res, 405, { error: { code: "METHOD_NOT_ALLOWED", message: "expected GET" } });
          return;
        }
        const filePath = path.join(assetsDir, asset.filename);
        let content: Buffer;
        try {
          content = await fs.readFile(filePath);
        } catch {
          sendJson(res, 404, {
            error: { code: "NOT_FOUND", message: `viewer asset not found: ${asset.filename}` },
          });
          return;
        }
        res.writeHead(200, {
          "Content-Type": asset.contentType,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-cache",
        });
        res.end(method === "HEAD" ? undefined : content);
        return;
      }

      sendJson(res, 404, { error: { code: "NOT_FOUND", message: `not found: ${url.pathname}` } });
    } catch (err) {
      if (!res.headersSent) {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 500, { error: { code: "IO", message } });
      } else {
        res.end();
      }
    }
  });

  if (opts.port !== undefined) {
    try {
      actualPort = await listenOn(server, opts.port);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      const msg =
        code === "EADDRINUSE"
          ? `port ${opts.port} is already in use`
          : `failed to start viewer server on port ${opts.port}: ${err instanceof Error ? err.message : String(err)}`;
      throw new CtxbinError("IO", msg);
    }
  } else {
    try {
      actualPort = await listenOn(server, DEFAULT_VIEWER_PORT);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === "EADDRINUSE") {
        try {
          actualPort = await listenOn(server, 0);
        } catch (fallbackErr) {
          throw new CtxbinError(
            "IO",
            `failed to start viewer server on fallback port: ${
              fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
            }`
          );
        }
      } else {
        throw new CtxbinError(
          "IO",
          `failed to start viewer server: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
  }

  return {
    url: `http://${LOOPBACK_HOST}:${actualPort}`,
    port: actualPort,
    token: sessionToken,
    server,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
        server.closeIdleConnections?.();
      }),
  };
}
