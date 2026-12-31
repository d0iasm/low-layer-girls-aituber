import assert from "node:assert/strict";
import { request } from "node:http";
import test from "node:test";
import { loadConfig } from "./config.js";
import { createDebugLogStore, installConsoleCapture, parseLogLine } from "./debugLog.js";
import { DEBUG_WEB_HOST, isAllowedHostHeader, startDebugServer } from "./debugServer.js";

const REQUIRED_ENV = {
  DISCORD_TOKEN: "token",
  DISCORD_CLIENT_ID: "client",
  DISCORD_GUILD_ID: "guild",
  GEMINI_API_KEY: "key",
};

interface SimpleResponse {
  status: number;
  contentType: string;
  body: string;
}

function get(port: number, path: string, host = `localhost:${port}`, method = "GET"): Promise<SimpleResponse> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: DEBUG_WEB_HOST, port, path, method, headers: { host } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            contentType: String(response.headers["content-type"] ?? ""),
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("parseLogLine splits timestamp, tag and message", () => {
  assert.deepEqual(parseLogLine("[2026-12-31T11:24:47.082Z] [TEXT ] Aさん [11:24:44Z] こんにちは"), {
    time: "2026-12-31T11:24:47.082Z",
    tag: "TEXT",
    message: "Aさん [11:24:44Z] こんにちは",
  });
  const now = new Date("2026-01-02T03:04:05.006Z");
  assert.deepEqual(parseLogLine("plain library output", now), {
    time: "2026-01-02T03:04:05.006Z",
    tag: "",
    message: "plain library output",
  });
});

test("debug log store keeps a bounded buffer and notifies subscribers", () => {
  const store = createDebugLogStore({ capacity: 3 });
  const seen: number[] = [];
  const unsubscribe = store.subscribe((entry) => seen.push(entry.id));
  store.append("stdout", "one\ntwo\n\n");
  store.append("stderr", "three");
  store.append("stdout", "four");
  unsubscribe();
  store.append("stdout", "five");

  assert.deepEqual(seen, [1, 2, 3, 4]);
  assert.deepEqual(store.since(0).map((entry) => entry.message), ["three", "four", "five"]);
  assert.deepEqual(store.since(4).map((entry) => entry.id), [5]);
  assert.deepEqual(store.since(5), []);
  assert.deepEqual(store.since(99), []);
  assert.equal(store.since(0)[0]?.stream, "stderr");
});

test("installConsoleCapture mirrors console output and can be restored", () => {
  const written: string[] = [];
  const original = (...args: unknown[]): void => {
    written.push(args.join(" "));
  };
  const target = { log: original, info: original, debug: original, warn: original, error: original };
  const store = createDebugLogStore();
  const restore = installConsoleCapture(store, target);

  target.log("[2026-12-31T00:00:00.000Z] [BOT  ] hello %s", "noa");
  target.error("boom");
  restore();
  target.log("not captured");

  assert.deepEqual(written, ["[2026-12-31T00:00:00.000Z] [BOT  ] hello %s noa", "boom", "not captured"]);
  const entries = store.since(0);
  assert.deepEqual(
    entries.map((entry) => [entry.stream, entry.tag, entry.message]),
    [
      ["stdout", "BOT", "hello noa"],
      ["stderr", "", "boom"],
    ],
  );
  assert.equal(target.log, original);
});

test("isAllowedHostHeader only accepts loopback host names", () => {
  assert.equal(isAllowedHostHeader("localhost:8787"), true);
  assert.equal(isAllowedHostHeader("127.0.0.1:8787"), true);
  assert.equal(isAllowedHostHeader("[::1]:8787"), true);
  assert.equal(isAllowedHostHeader("LOCALHOST"), true);
  assert.equal(isAllowedHostHeader("evil.example:8787"), false);
  assert.equal(isAllowedHostHeader("localhost.evil.example"), false);
  assert.equal(isAllowedHostHeader(undefined), false);
});

test("debug server serves the page, buffered logs and a live stream on loopback", async () => {
  const store = createDebugLogStore();
  store.append("stdout", "[2026-12-31T00:00:00.000Z] [TEXT ] first");
  const server = await startDebugServer({ store, port: 0 });
  try {
    const page = await get(server.port, "/");
    assert.equal(page.status, 200);
    assert.match(page.contentType, /^text\/html/);
    assert.match(page.body, /api\/logs\/stream/);

    const logs = await get(server.port, "/api/logs");
    assert.equal(logs.status, 200);
    const parsed = JSON.parse(logs.body) as { epoch: string; entries: { message: string }[] };
    assert.equal(parsed.epoch, store.epoch);
    assert.deepEqual(parsed.entries.map((entry) => entry.message), ["first"]);

    assert.equal((await get(server.port, "/missing")).status, 404);
    assert.equal((await get(server.port, "/", "evil.example")).status, 403);
    assert.equal((await get(server.port, "/api/logs", undefined, "POST")).status, 405);

    // A cursor from another run (different epoch) is ignored, so the backlog is replayed.
    const events = await new Promise<string>((resolve, reject) => {
      const req = request(
        {
          host: DEBUG_WEB_HOST,
          port: server.port,
          path: "/api/logs/stream?after=50&epoch=stale",
          headers: { host: `localhost:${server.port}` },
        },
        (response) => {
          let text = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => {
            text += chunk;
            if (text.includes("second")) {
              req.destroy();
              resolve(text);
            } else if (text.includes("first")) {
              store.append("stdout", "[2026-12-31T00:00:01.000Z] [REPLY] second");
            }
          });
        },
      );
      req.on("error", reject);
      req.end();
    });
    assert.match(events, /event: hello\ndata: \{"epoch":"/);
    assert.match(events, /id: 1\ndata: .*"message":"first"/);
    assert.match(events, /id: 2\ndata: .*"tag":"REPLY".*"message":"second"/);
  } finally {
    await server.close();
  }
});

test("loadConfig reads DEBUG_WEB_PORT", () => {
  assert.equal(loadConfig(REQUIRED_ENV).debugWebPort, 8787);
  assert.equal(loadConfig({ ...REQUIRED_ENV, DEBUG_WEB_PORT: "0" }).debugWebPort, 0);
  assert.equal(loadConfig({ ...REQUIRED_ENV, DEBUG_WEB_PORT: "9000" }).debugWebPort, 9000);
  assert.throws(() => loadConfig({ ...REQUIRED_ENV, DEBUG_WEB_PORT: "70000" }), /DEBUG_WEB_PORT/);
});

test("the browser panel's routes show the state and the last screenshot", async () => {
  const { createBrowserMonitor } = await import("./webResearch.js");
  const store = createDebugLogStore();
  const without = await startDebugServer({ store, port: 0 });
  try {
    assert.deepEqual(JSON.parse((await get(without.port, "/api/browser/state")).body), { available: false });
    assert.equal((await get(without.port, "/api/browser/screenshot")).status, 404);
  } finally {
    await without.close();
  }
  const monitor = createBrowserMonitor();
  const server = await startDebugServer({ store, port: 0, browser: monitor });
  try {
    assert.equal((await get(server.port, "/api/browser/screenshot")).status, 404);
    monitor.begin("RISC-V を調べる");
    monitor.step("SEARCH RISC-V");
    monitor.page({ url: "https://example.com/", title: "Example" }, Buffer.from("jpeg-bytes"));
    const state = JSON.parse((await get(server.port, "/api/browser/state")).body);
    assert.deepEqual(
      [state.available, state.status, state.task, state.url, state.title, state.shot, state.steps.length],
      [true, "working", "RISC-V を調べる", "https://example.com/", "Example", 1, 1],
    );
    const shot = await get(server.port, "/api/browser/screenshot?v=1");
    assert.deepEqual([shot.status, shot.contentType, shot.body], [200, "image/jpeg", "jpeg-bytes"]);
    monitor.end({ ok: true, summary: "分かった" });
    const after = JSON.parse((await get(server.port, "/api/browser/state")).body);
    assert.deepEqual([after.status, after.result], ["idle", { ok: true, summary: "分かった" }]);
    // The panel is read-only: nothing can be sent to the browser from the page.
    assert.equal((await get(server.port, "/api/browser/state", undefined, "POST")).status, 405);
  } finally {
    await server.close();
  }
});
