import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ASM_SNIPPETS, createAsmStream, parseStageDirective } from "./asmStream.js";
import { createAvatarFeed, createMouthObserver, type AvatarEvent } from "./avatarFeed.js";
import { createDebugLogStore } from "./debugLog.js";
import { DEBUG_WEB_HOST, startDebugServer } from "./debugServer.js";
import { createConversationResponder, type ReplyInput } from "./responder.js";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test("the snippets are short lines the avatar can show and the AI can explain", () => {
  assert.ok(ASM_SNIPPETS.length >= 10);
  for (const snippet of ASM_SNIPPETS) {
    assert.ok(snippet.note.length > 0);
    assert.ok(snippet.lines.length > 0);
    for (const line of snippet.lines) {
      assert.match(line, /^[\x20-\x7e]{1,24}$/, line);
    }
  }
});

test("asm stream lets out more lines for a wider mouth, in order, and remembers them", () => {
  const snippets = [
    { note: "0 を返す", lines: ["xor eax, eax", "ret"] },
    { note: "何もしない", lines: ["nop"] },
  ];
  let pick = 0;
  let time = new Date("2026-12-31T13:00:00Z");
  const stream = createAsmStream({ snippets, random: () => (pick++ % 2) / 2, now: () => time });
  assert.equal(stream.enabled, true);
  assert.match(stream.describe(), /今はオン。\*\* 最近はまだ何も流れていない/);

  // A closed or barely open mouth lets nothing out.
  assert.deepEqual(stream.advance(0, 1000), []);
  assert.deepEqual(stream.advance(0.1, 1000), []);
  const loud: string[] = [];
  const soft: string[] = [];
  for (let ms = 0; ms < 2000; ms += 20) {
    loud.push(...stream.advance(1, 20));
  }
  assert.ok(loud.length >= 9 && loud.length <= 12, String(loud.length));
  assert.deepEqual(loud.slice(0, 5), ["xor eax, eax", "ret", "nop", "xor eax, eax", "ret"]);
  for (let ms = 0; ms < 2000; ms += 20) {
    soft.push(...stream.advance(0.3, 20));
  }
  assert.ok(soft.length >= 2 && soft.length < loud.length / 2, String(soft.length));

  const described = stream.describe();
  assert.match(described, /最近あなたの口から流れたコード/);
  assert.match(described, /- xor eax, eax \/ ret（0 を返す）/);
  assert.match(described, /ASM_OFF/);
  // What came out long ago is no longer "lately".
  time = new Date("2026-12-31T13:10:00Z");
  assert.match(stream.describe(), /最近はまだ何も流れていない/);

  assert.equal(stream.setEnabled(false), true);
  assert.equal(stream.setEnabled(false), false);
  assert.deepEqual(stream.advance(1, 1000), []);
  assert.match(stream.describe(), /今はオフ/);
  assert.match(stream.describe(), /ASM_ON/);
});

test("asm stream keeps its on/off choice in a file and tells the feed", () => {
  const dir = mkdtempSync(join(tmpdir(), "asm-test-"));
  try {
    const statePath = join(dir, "nested", "state.json");
    const feed = createAvatarFeed();
    const events: AvatarEvent[] = [];
    feed.subscribe((event) => events.push(event));
    const first = createAsmStream({ feed, statePath });
    assert.deepEqual(feed.effects, { asm: true });
    first.setEnabled(false);
    assert.deepEqual(events.at(-1), { type: "effects", asm: false });
    assert.deepEqual(JSON.parse(readFileSync(statePath, "utf8")), { asm: false });
    assert.equal(createAsmStream({ statePath }).enabled, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseStageDirective takes the switch out of the reply", () => {
  assert.deepEqual(parseStageDirective("はーい、止めるね。 ASM_OFF"), { reply: "はーい、止めるね。", asm: false });
  assert.deepEqual(parseStageDirective("出すね。`ASM_ON`"), { reply: "出すね。", asm: true });
  assert.deepEqual(parseStageDirective("asm_off"), { reply: "", asm: false });
  assert.deepEqual(parseStageDirective("いいね"), { reply: "いいね", asm: null });
  assert.deepEqual(parseStageDirective("PLASM_ONE は別物"), { reply: "PLASM_ONE は別物", asm: null });
});

test("mouth observer lets assembly out of an open mouth only while the effect is on", async () => {
  const feed = createAvatarFeed();
  const asm = createAsmStream({ feed, snippets: [{ note: "何もしない", lines: ["nop"] }] });
  const events: AvatarEvent[] = [];
  feed.subscribe((event) => events.push(event));
  const vowel = Buffer.alloc(48 * 600 * 4);
  for (let i = 0; i < 48 * 600; i += 1) {
    const sample = Math.round(9000 * Math.sin((2 * Math.PI * 220 * i) / 48_000) + 4000 * Math.sin((2 * Math.PI * 880 * i) / 48_000));
    vowel.writeInt16LE(sample, i * 4);
    vowel.writeInt16LE(sample, i * 4 + 2);
  }
  const run = async (): Promise<number> => {
    events.length = 0;
    let position = 100;
    const observer = createMouthObserver({ feed, getPositionMs: () => position, tickMs: 20, asm });
    observer.push(vowel);
    observer.start();
    for (; position < 600; position += 25) {
      await sleep(21);
    }
    observer.end();
    return events.filter((event) => event.type === "asm").length;
  };
  assert.ok((await run()) >= 1);
  assert.ok(events.some((event) => event.type === "asm" && event.line === "nop"));
  asm.setEnabled(false);
  assert.equal(await run(), 0);
});

test("responder tells the model about the effect and switches it without speaking the directive", async () => {
  const inputs: ReplyInput[] = [];
  const events: string[] = [];
  let script: Array<string | null> = [];
  const makeResponder = (withStage: boolean) =>
    createConversationResponder({
      debounceMs: 5,
      generator: {
        async generate(input) {
          inputs.push(input);
          return script.shift() ?? null;
        },
      },
      ...(withStage ? { getStageStatus: () => "今はオン。" } : {}),
      onStageRequest: (request) => events.push(`asm:${request.asm}`),
      onReply: (reply) => events.push(`say:${reply}`),
      onSkip: () => events.push("skip"),
      onError: (error) => {
        throw error;
      },
    });
  const say = async (responder: ReturnType<typeof makeResponder>, text: string): Promise<void> => {
    responder.addUtterance({ speakerName: "A", text, timestamp: new Date() });
    await sleep(30);
  };

  const responder = makeResponder(true);
  script = ["うん、私の口から出てるよ。"];
  await say(responder, "ノア、口から何か出てるよ");
  assert.match(String(inputs[0]), /--- アバターの演出 ---\n今はオン。/);
  assert.deepEqual(events, ["say:うん、私の口から出てるよ。"]);

  events.length = 0;
  script = ["はーい、止めるね。 ASM_OFF"];
  await say(responder, "ノア、アセンブリ止めて");
  assert.deepEqual(events, ["asm:false", "say:はーい、止めるね。"]);

  events.length = 0;
  script = ["ASM_ON"];
  await say(responder, "ノア、やっぱり出して");
  assert.deepEqual(events, ["asm:true", "say:うん、切り替えたよ。"]);
  responder.stop();

  // Without an avatar the model is not told, and a stray directive is neither spoken nor acted on.
  const plain = makeResponder(false);
  events.length = 0;
  inputs.length = 0;
  script = ["止めるね。 ASM_OFF"];
  await say(plain, "ノア、止めて");
  assert.doesNotMatch(String(inputs[0]), /アバターの演出/);
  assert.deepEqual(events, ["say:止めるね。"]);
  plain.stop();
});

function post(
  port: number,
  path: string,
  body: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: DEBUG_WEB_HOST, port, path, method: "POST", headers: { host: `localhost:${port}`, ...headers } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString() }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

test("the page switches the effect through the bot, and other sites cannot", async () => {
  const feed = createAvatarFeed();
  const asm = createAsmStream({ feed });
  const server = await startDebugServer({
    store: createDebugLogStore(),
    port: 0,
    avatar: { feed, asm, modelPaths: [] },
  });
  try {
    const json = { "content-type": "application/json" };
    const path = "/api/avatar/effects";
    const off = await post(server.port, path, '{"asm":false}', { ...json, origin: `http://localhost:${server.port}` });
    assert.deepEqual([off.status, JSON.parse(off.body)], [200, { asm: false }]);
    assert.equal(asm.enabled, false);
    assert.match(asm.describe(), /今はオフ/);
    assert.equal((await post(server.port, path, '{"asm":true}', json)).status, 200);
    assert.equal(asm.enabled, true);

    // A form on another site sends no JSON content type; a script on another site names its origin.
    assert.equal((await post(server.port, path, '{"asm":false}', { "content-type": "text/plain" })).status, 403);
    assert.equal((await post(server.port, path, '{"asm":false}', { ...json, origin: "https://example.com" })).status, 403);
    assert.equal((await post(server.port, path, '{"asm":false}', { ...json, origin: "null" })).status, 403);
    assert.equal(asm.enabled, true);
    assert.equal((await post(server.port, path, '{"asm":"no"}', json)).status, 400);
    assert.equal((await post(server.port, path, "not json", json)).status, 400);
    assert.equal((await post(server.port, path, JSON.stringify({ asm: false, pad: "x".repeat(4000) }), json)).status, 400);
    assert.equal(asm.enabled, true);
    // Nothing else accepts a POST.
    assert.equal((await post(server.port, "/api/avatar/info", "{}", json)).status, 405);
    assert.equal((await post(server.port, "/", "{}", json)).status, 405);

    // A page that connects is told the state.
    asm.setEnabled(false);
    const hello = await new Promise<string>((resolve, reject) => {
      let text = "";
      const req = request(
        { host: DEBUG_WEB_HOST, port: server.port, path: "/api/avatar/stream", headers: { host: `localhost:${server.port}` } },
        (response) => {
          response.on("data", (chunk: Buffer) => {
            text += chunk.toString();
            if (text.includes("event: effects")) {
              req.destroy();
              resolve(text);
            }
          });
        },
      );
      req.on("error", reject);
      req.end();
    });
    assert.match(hello, /event: effects\ndata: {"asm":false}\n\n/);
  } finally {
    await server.close();
  }
});
