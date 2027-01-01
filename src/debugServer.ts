import { createReadStream } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AsmStream } from "./asmStream.js";
import { isCodeLanguage } from "./codePrograms.js";
import type { AvatarEvent, AvatarFeed } from "./avatarFeed.js";
import type { ClaudeRequests } from "./claudeRequests.js";
import type { ClaudeStatus } from "./claudeStatus.js";
import type { ContextView } from "./contextView.js";
import type { DebugLogEntry, DebugLogStore } from "./debugLog.js";
import type { BrowserMonitor } from "./webResearch.js";

export const DEFAULT_DEBUG_WEB_PORT = 8787;
/** The debug view shows conversation content, so it is only ever served on loopback. */
export const DEBUG_WEB_HOST = "127.0.0.1";

const DEFAULT_PAGE_PATH = fileURLToPath(new URL("../web/debug/index.html", import.meta.url));
const WEB_DEBUG_DIR = fileURLToPath(new URL("../web/debug/", import.meta.url));
const DEFAULT_AVATAR_SCRIPT_PATH = fileURLToPath(
  new URL("../web/debug/avatar.js", import.meta.url),
);
// The 2D avatar: its script and the parts cut from the illustration. A fixed table, like the
// vendor files: no part of a request path is ever used to build a file path.
const AVATAR_2D_PARTS = [
  "legs", "body", "armrd", "armld", "armr", "arml", "face", "hair", "blink", "happy", "nomouth",
  // the pictures of the hand (see HAND in avatar2d.js)
  "handpalm", "handback", "handside", "handedge", "handhalfpalm", "handhalfback",
];
const AVATAR_2D_FILES: ReadonlyArray<readonly [route: string, file: string, type: string]> = [
  ["/avatar2d.js", "avatar2d.js", "text/javascript; charset=utf-8"],
  ["/speechBubble.js", "speechBubble.js", "text/javascript; charset=utf-8"],
  ["/avatarZoom.js", "avatarZoom.js", "text/javascript; charset=utf-8"],
  ["/asmStream.js", "asmStream.js", "text/javascript; charset=utf-8"],
  ["/gesture.js", "gesture.js", "text/javascript; charset=utf-8"],
  ["/avatar2d/meta.json", "avatar2d/meta.json", "application/json; charset=utf-8"],
  ...AVATAR_2D_PARTS.map(
    (name) => [`/avatar2d/${name}.png`, `avatar2d/${name}.png`, "image/png"] as const,
  ),
];
const DEFAULT_CONTEXT_PAGE_PATH = fileURLToPath(new URL("../web/debug/context.html", import.meta.url));
const DEFAULT_CONTEXT_SCRIPT_PATH = fileURLToPath(
  new URL("../web/debug/contextView.js", import.meta.url),
);
const PAGE_CSP =
  // blob: is for the textures embedded in the VRM, which the loader reads through blob URLs.
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; " +
  "connect-src 'self' blob:; img-src 'self' blob: data:";
const ALLOWED_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const SSE_KEEPALIVE_MS = 20_000;

export interface DebugAvatarOptions {
  feed: AvatarFeed;
  /** The assembly code effect, switched from the page through `/api/avatar/effects`. */
  asm?: AsmStream;
  /** Candidate VRM files in order of preference; the first one that exists is shown. */
  modelPaths: string[];
  scriptPath?: string;
}

export interface DebugServerOptions {
  store: DebugLogStore;
  port: number;
  pagePath?: string;
  /** Adds the avatar panel's routes. */
  avatar?: DebugAvatarOptions;
  /** Adds the browser panel's routes: what the AI's browser is doing and its last screenshot. */
  browser?: BrowserMonitor;
  /** Adds the context tab's routes: what the models were given for the newest reply. */
  context?: ContextView;
  /** Adds the Claude tab's route: what the Claude sessions working on the project are doing. */
  claudeStatus?: ClaudeStatus;
  /** Adds the requests passed on to Claude to the Claude tab. */
  claudeRequests?: ClaudeRequests;
  contextPagePath?: string;
  contextScriptPath?: string;
}

const require = createRequire(import.meta.url);

/**
 * The browser modules the avatar panel needs, served from the installed packages. This is a fixed
 * table: no part of a request path is ever used to build a file path.
 */
function resolveVendorFiles(): Map<string, string> {
  const files = new Map<string, string>();
  try {
    const three = dirname(dirname(require.resolve("three")));
    const threeVrm = dirname(require.resolve("@pixiv/three-vrm"));
    for (const file of [
      "build/three.module.js",
      "build/three.core.js",
      "examples/jsm/loaders/GLTFLoader.js",
      "examples/jsm/utils/BufferGeometryUtils.js",
      "examples/jsm/utils/SkeletonUtils.js",
    ]) {
      files.set(`/vendor/three/${file}`, join(three, file));
    }
    files.set(
      "/vendor/three-vrm/three-vrm.module.min.js",
      join(threeVrm, "three-vrm.module.min.js"),
    );
  } catch {
    // Without the packages the avatar panel reports that it cannot load; logs still work.
  }
  return files;
}

const MAX_POST_BYTES = 1024;

/**
 * A page of another site can make the browser send a simple POST here. Requiring JSON (which a
 * cross-site form cannot send without a preflight we never answer) and, when the browser names
 * it, our own origin keeps such requests out.
 */
function isSameOriginJsonPost(request: IncomingMessage): boolean {
  if (!/^application\/json\b/i.test(request.headers["content-type"] ?? "")) {
    return false;
  }
  const origin = request.headers.origin;
  if (origin === undefined) {
    return true;
  }
  try {
    return isAllowedHostHeader(new URL(origin).host);
  } catch {
    return false;
  }
}

function readSmallBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_POST_BYTES) {
        // Keep draining so that the refusal can still be answered, but store nothing more.
        chunks.length = 0;
        reject(new Error("body too large"));
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

interface AvatarModelFile {
  path: string;
  size: number;
  mtimeMs: number;
  /** False when a stand-in is shown because the preferred file does not exist. */
  preferred: boolean;
}

async function findAvatarModel(paths: readonly string[]): Promise<AvatarModelFile | null> {
  for (const [index, path] of paths.entries()) {
    try {
      const info = await stat(path);
      if (info.isFile()) {
        return { path, size: info.size, mtimeMs: info.mtimeMs, preferred: index === 0 };
      }
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

async function sendFile(response: ServerResponse, path: string, contentType: string): Promise<void> {
  const body = await readFile(path);
  response.writeHead(200, {
    "content-type": contentType,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(body);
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
  // Changes with every restart and with every edit of the page's files (they are read on request).
  const startedAt = Date.now();
  const pageVersion = async (): Promise<string> => {
    let newest = 0;
    try {
      const names = await readdir(WEB_DEBUG_DIR);
      const times = await Promise.all(
        [pagePath, ...names.map((name) => join(WEB_DEBUG_DIR, name))].map((path) =>
          stat(path).then((entry) => entry.mtimeMs, () => 0),
        ),
      );
      newest = Math.max(0, ...times);
    } catch {
      // The start time alone.
    }
    return `${startedAt}-${Math.round(newest)}`;
  };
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
          "content-security-policy": PAGE_CSP,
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

  const browser = options.browser;
  routes.set("/api/browser/state", ({ response }) => {
    sendJson(response, 200, browser ? { available: true, ...browser.snapshot() } : { available: false });
  });
  routes.set("/api/browser/screenshot", ({ response }) => {
    const shot = browser?.screenshot();
    if (!shot) {
      sendText(response, 404, "no screenshot");
      return;
    }
    response.writeHead(200, {
      "content-type": "image/jpeg",
      "content-length": shot.bytes.length,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(shot.bytes);
  });
  const context = options.context;
  if (context) {
    // The context tab on a page of its own, for a separate browser tab or window.
    routes.set("/context", async ({ response }) => {
      const page = await readFile(options.contextPagePath ?? DEFAULT_CONTEXT_PAGE_PATH);
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": PAGE_CSP,
        "x-content-type-options": "nosniff",
      });
      response.end(page);
    });
    routes.set("/contextView.js", ({ response }) =>
      sendFile(
        response,
        options.contextScriptPath ?? DEFAULT_CONTEXT_SCRIPT_PATH,
        "text/javascript; charset=utf-8",
      ),
    );
    // The snapshot is built here, when a page asks, and never on the reply path.
    routes.set("/api/context", ({ response }) => sendJson(response, 200, context.snapshot()));
    // Only says that something changed; the page then fetches the snapshot at its own pace.
    routes.set("/api/context/stream", ({ request, response }) => {
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      const write = (version: number): void => {
        response.write(`data: ${version}\n\n`);
      };
      write(context.version);
      const unsubscribe = context.subscribe(write);
      const keepalive = setInterval(() => response.write(": keepalive\n\n"), SSE_KEEPALIVE_MS);
      const close = (): void => {
        unsubscribe();
        clearInterval(keepalive);
        streamClosers.delete(close);
        response.end();
      };
      streamClosers.add(close);
      request.once("close", close);
    });
  }

  const claudeStatus = options.claudeStatus;
  if (claudeStatus) {
    // Read from the shared folder when a page asks, like for a reply.
    routes.set("/api/claude-status", ({ response }) => sendJson(response, 200, claudeStatus.snapshot()));
  }

  const claudeRequests = options.claudeRequests;
  if (claudeRequests) {
    routes.set("/api/claude-requests", ({ response }) =>
      sendJson(response, 200, { requests: claudeRequests.snapshot() }),
    );
  }

  // The few things the page may change. Everything else is read-only.
  const postRoutes = new Map<string, RouteHandler>();
  const avatar = options.avatar;
  const asm = avatar?.asm;
  if (asm) {
    postRoutes.set("/api/avatar/effects", async ({ request, response }) => {
      let body: unknown;
      try {
        body = JSON.parse(await readSmallBody(request));
      } catch {
        sendText(response, 400, "bad request");
        return;
      }
      const { asm: wanted, lang } = (body ?? {}) as { asm?: unknown; lang?: unknown };
      if (
        (wanted === undefined && lang === undefined) ||
        (wanted !== undefined && typeof wanted !== "boolean") ||
        (lang !== undefined && !isCodeLanguage(lang))
      ) {
        sendText(response, 400, "bad request");
        return;
      }
      if (isCodeLanguage(lang)) {
        asm.setLanguage(lang);
      }
      if (typeof wanted === "boolean") {
        asm.setEnabled(wanted);
      }
      sendJson(response, 200, { asm: asm.enabled, lang: asm.language });
    });
  }
  if (avatar) {
    const javascript = "text/javascript; charset=utf-8";
    routes.set("/avatar.js", ({ response }) =>
      // Read on every request, like the page.
      sendFile(response, avatar.scriptPath ?? DEFAULT_AVATAR_SCRIPT_PATH, javascript),
    );
    for (const [route, path] of resolveVendorFiles()) {
      routes.set(route, ({ response }) => sendFile(response, path, javascript));
    }
    for (const [route, file, type] of AVATAR_2D_FILES) {
      const path = fileURLToPath(new URL(`../web/debug/${file}`, import.meta.url));
      routes.set(route, ({ response }) => sendFile(response, path, type));
    }
    routes.set("/api/avatar/info", async ({ response }) => {
      const model = await findAvatarModel(avatar.modelPaths);
      sendJson(
        response,
        200,
        model
          ? {
              available: true,
              file: basename(model.path),
              preferred: model.preferred,
              // Changes whenever the file is replaced, so the page knows to load it again.
              version: `${model.size}-${Math.round(model.mtimeMs)}`,
            }
          : { available: false, expected: avatar.modelPaths.map((path) => basename(path)) },
      );
    });
    routes.set("/api/avatar/model", async ({ response }) => {
      const model = await findAvatarModel(avatar.modelPaths);
      if (!model) {
        sendText(response, 404, "no avatar model");
        return;
      }
      response.writeHead(200, {
        "content-type": "model/gltf-binary",
        "content-length": model.size,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      const file = createReadStream(model.path, { end: model.size - 1 });
      file.on("error", () => response.destroy());
      file.pipe(response);
    });
    routes.set("/api/avatar/stream", ({ request, response }) => {
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      const write = (event: AvatarEvent): void => {
        const { type, ...data } = event;
        response.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      const caption = avatar.feed.caption;
      write({
        type: "speech",
        speaking: avatar.feed.speaking,
        ...(caption ? { text: caption.text } : {}),
      });
      if (caption && caption.chars > 0) {
        write({ type: "caption", chars: caption.chars });
      }
      if (avatar.feed.effects) {
        write({ type: "effects", ...avatar.feed.effects });
      }
      // What has piled up so far, so that a page opened in the middle of a program shows it.
      const board = avatar.asm?.snapshot();
      if (board) {
        response.write(`event: codeState\ndata: ${JSON.stringify(board)}\n\n`);
      }
      // Which version of the page this server serves. A page that was opened before a restart or
      // an edit runs old scripts that do not know the newer events; told this, it reloads itself.
      const writeVersion = (): void => {
        void pageVersion().then((v) => {
          if (!response.writableEnded) {
            response.write(`event: version\ndata: ${JSON.stringify({ v })}\n\n`);
          }
        });
      };
      writeVersion();
      const unsubscribe = avatar.feed.subscribe(write);
      const keepalive = setInterval(() => {
        response.write(": keepalive\n\n");
        writeVersion();
      }, SSE_KEEPALIVE_MS);
      const close = (): void => {
        unsubscribe();
        clearInterval(keepalive);
        streamClosers.delete(close);
        response.end();
      };
      streamClosers.add(close);
      request.once("close", close);
    });
  }

  const server = createServer((request, response) => {
    if (!isAllowedHostHeader(request.headers.host)) {
      sendText(response, 403, "forbidden");
      return;
    }
    const url = new URL(request.url ?? "/", `http://${DEBUG_WEB_HOST}`);
    const handler = (request.method === "POST" ? postRoutes : routes).get(url.pathname);
    if (request.method !== "GET" && !(request.method === "POST" && handler)) {
      sendText(response, 405, "method not allowed");
      return;
    }
    if (request.method === "POST" && !isSameOriginJsonPost(request)) {
      sendText(response, 403, "forbidden");
      return;
    }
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
