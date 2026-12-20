import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSnapshot } from "./ui-model.ts";
import { createHistoryReader, isSafeRunId, type UiHistoryReader } from "./ui-history.ts";
import { Store } from "./store.ts";
import { sanitizeLocalPaths } from "./public-rules.ts";
import { isSafeId } from "./util.ts";

export interface UiServerOptions {
  root: string;
  port: number;
  host?: "127.0.0.1";
}

export interface UiServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

interface Asset {
  body: Buffer;
  contentType: string;
}

const UI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "ui");

const ASSET_FILES: Record<string, { file: string; contentType: string }> = {
  "/": { file: "index.html", contentType: "text/html; charset=utf-8" },
  "/style.css": { file: "style.css", contentType: "text/css; charset=utf-8" },
  "/app.js": { file: "app.js", contentType: "text/javascript; charset=utf-8" },
  "/scene.js": { file: "scene.js", contentType: "text/javascript; charset=utf-8" },
  "/timeline.js": { file: "timeline.js", contentType: "text/javascript; charset=utf-8" },
  "/timeline.css": { file: "timeline.css", contentType: "text/css; charset=utf-8" },
};

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
};

function loadAssets(): Map<string, Asset> {
  const assets = new Map<string, Asset>();
  for (const [route, spec] of Object.entries(ASSET_FILES)) {
    let body: Buffer;
    try {
      body = readFileSync(join(UI_DIR, spec.file));
    } catch {
      throw new Error(`ui asset missing: runtime/ui/${spec.file}`);
    }
    assets.set(route, { body, contentType: spec.contentType });
  }
  return assets;
}

function hostAllowed(header: string | undefined): boolean {
  if (!header) return false;
  let host = header.trim().toLowerCase();
  if (!host) return false;
  const colon = host.lastIndexOf(":");
  if (colon !== -1 && /^\d+$/.test(host.slice(colon + 1))) host = host.slice(0, colon);
  return host === "localhost" || host === "127.0.0.1";
}

function send(
  res: ServerResponse,
  status: number,
  headers: Record<string, string>,
  body: string | Buffer,
): void {
  const length = Buffer.isBuffer(body) ? body.length : Buffer.byteLength(body, "utf8");
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers, "Content-Length": String(length) });
  res.end(body);
}

export function createUiHandler(
  root: string,
  assets: Map<string, Asset>,
  history: UiHistoryReader = createHistoryReader(root),
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    if (req.method !== "GET") {
      send(res, 405, { Allow: "GET", "Content-Type": "text/plain; charset=utf-8" }, "Method Not Allowed\n");
      return;
    }
    if (!hostAllowed(req.headers.host)) {
      send(res, 421, { "Content-Type": "text/plain; charset=utf-8" }, "Misdirected Request\n");
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      send(res, 400, { "Content-Type": "text/plain; charset=utf-8" }, "Bad Request\n");
      return;
    }
    const pathname = url.pathname;
    if (pathname === "/api/snapshot") {
      try {
        const snapshot = buildSnapshot(root, { now: new Date() });
        send(res, 200, { "Content-Type": "application/json; charset=utf-8" }, JSON.stringify(snapshot));
      } catch {
        send(res, 500, { "Content-Type": "application/json; charset=utf-8" }, '{"error":"snapshot_failed"}');
      }
      return;
    }
    if (pathname === "/api/brief") {
      const sprintRaw = url.searchParams.get("sprint") ?? "";
      const taskId = url.searchParams.get("task") ?? "";
      const sprint = Number(sprintRaw);
      if (!Number.isInteger(sprint) || sprint <= 0 || !isSafeId(taskId)) {
        send(res, 400, { "Content-Type": "text/plain; charset=utf-8" }, "Bad Request\n");
        return;
      }
      let briefPath: string;
      try {
        briefPath = join(new Store(root).taskDir(sprint, taskId), "brief.md");
      } catch {
        send(res, 400, { "Content-Type": "text/plain; charset=utf-8" }, "Bad Request\n");
        return;
      }
      if (!existsSync(briefPath)) {
        send(res, 404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found\n");
        return;
      }
      try {
        const body = sanitizeLocalPaths(readFileSync(briefPath, "utf8"), [root, tmpdir()]);
        send(res, 200, { "Content-Type": "text/plain; charset=utf-8" }, body);
      } catch {
        send(res, 500, { "Content-Type": "text/plain; charset=utf-8" }, "Internal Server Error\n");
      }
      return;
    }
    if (pathname === "/api/history") {
      try {
        const now = new Date();
        const runId = url.searchParams.get("run");
        if (runId === null) {
          const index = history.listRuns({ now });
          send(res, 200, { "Content-Type": "application/json; charset=utf-8" }, JSON.stringify(index));
        } else if (!isSafeRunId(runId)) {
          send(res, 404, { "Content-Type": "application/json; charset=utf-8" }, '{"error":"run_not_found"}');
        } else {
          const timeline = history.getTimeline(runId, { now });
          if (!timeline) {
            send(res, 404, { "Content-Type": "application/json; charset=utf-8" }, '{"error":"run_not_found"}');
          } else {
            send(res, 200, { "Content-Type": "application/json; charset=utf-8" }, JSON.stringify(timeline));
          }
        }
      } catch {
        send(res, 500, { "Content-Type": "application/json; charset=utf-8" }, '{"error":"history_failed"}');
      }
      return;
    }
    const asset = assets.get(pathname);
    if (!asset) {
      send(res, 404, { "Content-Type": "text/plain; charset=utf-8" }, "Not Found\n");
      return;
    }
    send(res, 200, { "Content-Type": asset.contentType }, asset.body);
  };
}

export async function startUiServer(options: UiServerOptions): Promise<UiServer> {
  if (options.host && options.host !== "127.0.0.1") {
    throw new Error("ui server only listens on 127.0.0.1");
  }
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65_535) {
    throw new Error("port must be an integer between 0 and 65535");
  }
  const assets = loadAssets();
  const history = createHistoryReader(options.root);
  const handler = createUiHandler(options.root, assets, history);
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port, "127.0.0.1");
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("ui server did not report a TCP address");
  }
  return {
    url: `http://127.0.0.1:${address.port}/`,
    port: address.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
