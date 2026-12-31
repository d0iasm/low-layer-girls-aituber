import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { DebugLogEntry, DebugLogStore } from "./debugLog.js";

export const DEFAULT_DEBUG_WEB_PORT = 8787;
/** The debug view shows conversation content, so it is only ever served on loopback. */
export const DEBUG_WEB_HOST = "127.0.0.1";

const DEFAULT_PAGE_PATH = fileURLToPath(new URL("../web/debug/index.html", import.meta.url));
const ALLOWED_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const SSE_KEEPALIVE_MS = 20_000;

export interface DebugServerOptions {
  store: DebugLogStore;
  port: number;
  pagePath?: string;
}

export interface DebugServerHandle {
  port: number;
  url: string;
  close(): Promise<void>;
}

interface RouteContext {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
}

type RouteHandler = (context: RouteContext) => void | Promise<void>;

/** Rejects requests that reached us under a foreign host name (DNS rebinding). */
export function isAllowedHostHeader(host: string | undefined): boolean {
  if (!host) {
    return false;
  }
  const hostname = host.replace(/:\d+$/, "").toLowerCase();
  return ALLOWED_HOSTNAMES.has(hostname);
}

function parseAfterId(raw: string | null | undefined): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(body));
}

function sendText(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(body);
}

export function startDebugServer(options: DebugServerOptions): Promise<DebugServerHandle> {
  const { store } = options;
  const pagePath = options.pagePath ?? DEFAULT_PAGE_PATH;
  const streamClosers = new Set<() => void>();

  // New debug features are added by registering more routes here (and a panel in the page).
  const routes = new Map<string, RouteHandler>([
    [
      "/",
      async ({ response }) => {
        // Read on every request so page edits show up without restarting the bot.
        const page = await readFile(pagePath);
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy":
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
          "x-content-type-options": "nosniff",
        });
        response.end(page);
      },
    ],
    [
      "/api/logs",
      ({ response, url }) => {
        sendJson(response, 200, {
          epoch: store.epoch,
          entries: store.since(parseAfterId(url.searchParams.get("after"))),
        });
      },
    ],
    [
      "/api/logs/stream",
      ({ request, response, url }) => {
        // Ids start over when the bot restarts, so a cursor from another run is meaningless.
        const afterId =
          url.searchParams.get("epoch") === store.epoch
            ? parseAfterId(url.searchParams.get("after"))
            : 0;
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          connection: "keep-alive",
        });
        const write = (entry: DebugLogEntry): void => {
          response.write(`id: ${entry.id}\ndata: ${JSON.stringify(entry)}\n\n`);
        };
        response.write(`event: hello\ndata: ${JSON.stringify({ epoch: store.epoch })}\n\n`);
        for (const entry of store.since(afterId)) {
          write(entry);
        }
        const unsubscribe = store.subscribe(write);
        const keepalive = setInterval(() => response.write(": keepalive\n\n"), SSE_KEEPALIVE_MS);
        const close = (): void => {
          unsubscribe();
          clearInterval(keepalive);
          streamClosers.delete(close);
          response.end();
        };
        streamClosers.add(close);
        request.once("close", close);
      },
    ],
  ]);

  const server = createServer((request, response) => {
    if (!isAllowedHostHeader(request.headers.host)) {
      sendText(response, 403, "forbidden");
      return;
    }
    if (request.method !== "GET") {
      sendText(response, 405, "method not allowed");
      return;
    }
    const url = new URL(request.url ?? "/", `http://${DEBUG_WEB_HOST}`);
    const handler = routes.get(url.pathname);
    if (!handler) {
      sendText(response, 404, "not found");
      return;
    }
    void Promise.resolve()
      .then(() => handler({ request, response, url }))
      .catch(() => {
        if (!response.headersSent) {
          sendText(response, 500, "internal error");
        } else {
          response.end();
        }
      });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, DEBUG_WEB_HOST, () => {
      server.off("error", reject);
      // Later errors must not crash the bot; the debug view is best-effort.
      server.on("error", () => {});
      const { port } = server.address() as AddressInfo;
      resolve({
        port,
        url: `http://localhost:${port}/`,
        close: () =>
          new Promise<void>((done) => {
            for (const close of [...streamClosers]) {
              close();
            }
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
