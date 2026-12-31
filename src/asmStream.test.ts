import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAsmStream, parseStageDirective, type CodeStreamEvent } from "./asmStream.js";
import type { CodeLanguage, CodeProgram } from "./codePrograms.js";
import { createAvatarFeed, createMouthObserver, type AvatarEvent } from "./avatarFeed.js";
import { createDebugLogStore } from "./debugLog.js";
import { DEBUG_WEB_HOST, startDebugServer } from "./debugServer.js";
import { createConversationResponder, type ReplyInput } from "./responder.js";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const program = (id: string, language: CodeLanguage, lines: string[], output: string): CodeProgram => ({
  id,
  language,
  title: `題 ${id}`,
  note: `${id} の説明`,
  file: `${id}.txt`,
  output,
  lines,
});
const PROGRAMS: CodeProgram[] = [
  program("a1", "asm", ["_start:", "    mov eax, 60", "", "    syscall"], "\n"),
  program("a2", "asm", ["nop"], ""),
  program("r1", "rust", ["fn main() {", "}"], "hi\n"),
];

const lines = (events: CodeStreamEvent[]): string[] =>
  events.map((event) => (event.type === "code" ? `${event.index}:${event.text}` : `done:${event.id}`));

test("asm stream lets a whole program out in order, then its output, then the next one", () => {
  let time = 0;
  const stream = createAsmStream({ programs: PROGRAMS, random: () => 0, now: () => time, holdMs: 5000 });
  assert.equal(stream.enabled, true);
  assert.equal(stream.language, "asm");
  assert.equal(stream.snapshot(), null);
  assert.match(stream.describe(), /今はオン。言語は アセンブリ/);
  assert.match(stream.describe(), /「題 a1」（a1\.txt）。a1 の説明。まだ 1 行も出していない/);

  // A closed or barely open mouth lets nothing out.
  assert.deepEqual(stream.advance(0, 1000), []);
  assert.deepEqual(stream.advance(0.1, 1000), []);
  const speak = (open: number, ms: number): CodeStreamEvent[] => {
    const out: CodeStreamEvent[] = [];
    for (let at = 0; at < ms; at += 20) {
      out.push(...stream.advance(open, 20));
    }
    return out;
  };
  // About 7 lines a second with the mouth wide open: two in 0.3 seconds.
  const first = speak(1, 300);
  assert.deepEqual(lines(first), ["0:_start:", "1:    mov eax, 60"]);
  assert.deepEqual(first[0], {
    type: "code",
    program: { id: "a1", language: "asm", title: "題 a1", total: 4 },
    index: 0,
    text: "_start:",
  });
  assert.deepEqual(stream.snapshot()?.lines, ["_start:", "    mov eax, 60"]);
  assert.match(stream.describe(), /全 4 行のうち 2 行目まで出した/);
  assert.match(stream.describe(), /```\n_start:\n    mov eax, 60\n```/);
  assert.match(stream.describe(), /実行したときの出力（[^）]*）:\n```\n\n```/);

  // The empty line comes with the line before it, and the output after the last line.
  assert.deepEqual(lines(speak(1, 450)), ["2:", "3:    syscall", "done:a1"]);
  assert.deepEqual(stream.snapshot(), {
    program: { id: "a1", language: "asm", title: "題 a1", total: 4 },
    lines: PROGRAMS[0]!.lines,
    output: "\n",
  });
  assert.match(stream.describe(), /全 4 行を出し終えて、実行結果も表示した/);

  // The finished program stays for a while; then the next one of the language starts.
  assert.deepEqual(speak(1, 1000), []);
  time = 5000;
  assert.deepEqual(lines(speak(1, 450)), ["0:nop", "done:a2"]);
  time = 10_000;
  assert.deepEqual(lines(speak(1, 200)), ["0:_start:"]);

  // A softer voice lets out fewer lines.
  time = 0;
  const soft = createAsmStream({ programs: [program("long", "c", Array(50).fill("x;"), "")] });
  let count = 0;
  for (let at = 0; at < 2000; at += 20) {
    count += soft.advance(0.3, 20).length;
  }
  assert.ok(count >= 3 && count <= 5, String(count));

  assert.equal(stream.setEnabled(false), true);
  assert.equal(stream.setEnabled(false), false);
  assert.deepEqual(stream.advance(1, 1000), []);
  assert.match(stream.describe(), /今はオフ。あなたの口からは今は何も出ていない/);
  assert.match(stream.describe(), /CODE_ON/);
  assert.match(stream.describe(), /出せる言語は次の 2 つ.*Rust は CODE_RUST/);
  // Languages without a program are not offered.
  assert.doesNotMatch(stream.describe(), /CODE_PYTHON/);
});

test("asm stream switches language and starts that language's program from the top", () => {
  const stream = createAsmStream({ programs: PROGRAMS, random: () => 0 });
  stream.advance(1, 200);
  assert.equal(stream.setLanguage("rust"), true);
  assert.equal(stream.setLanguage("rust"), false);
  // No program in that language: stays.
  assert.equal(stream.setLanguage("python"), false);
  assert.equal(stream.language, "rust");
  assert.equal(stream.snapshot(), null);
  assert.match(stream.describe(), /言語は Rust。/);
  assert.match(stream.describe(), /アセンブリ（Linux x86-64） は CODE_ASM/);
  assert.deepEqual(lines(stream.advance(1, 200)), ["0:fn main() {"]);
});

test("the real programs load, and the stream starts with assembly", () => {
  const stream = createAsmStream();
  assert.equal(stream.language, "asm");
  const first = stream.advance(1, 200)[0];
  assert.ok(first?.type === "code" && first.index === 0 && first.program.language === "asm");
  for (const token of ["CODE_OFF", "CODE_C", "CODE_RUST", "CODE_PYTHON", "CODE_JS"]) {
    assert.ok(stream.describe().includes(token), token);
  }
});

test("asm stream keeps its choices in a file and tells the feed", () => {
  const dir = mkdtempSync(join(tmpdir(), "asm-test-"));
  try {
    const statePath = join(dir, "nested", "state.json");
    const feed = createAvatarFeed();
    const events: AvatarEvent[] = [];
    feed.subscribe((event) => events.push(event));
    const first = createAsmStream({ feed, statePath, programs: PROGRAMS });
    assert.deepEqual(feed.effects, { asm: true, lang: "asm" });
    first.setEnabled(false);
    assert.deepEqual(events.at(-1), { type: "effects", asm: false, lang: "asm" });
    first.setLanguage("rust");
    assert.deepEqual(feed.effects, { asm: false, lang: "rust" });
    assert.deepEqual(JSON.parse(readFileSync(statePath, "utf8")), { asm: false, lang: "rust" });
    const second = createAsmStream({ statePath, programs: PROGRAMS });
    assert.deepEqual([second.enabled, second.language], [false, "rust"]);
    // A state file from before there were languages.
    writeFileSync(statePath, '{"asm":false}');
    assert.deepEqual(createAsmStream({ statePath, programs: PROGRAMS }).language, "asm");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseStageDirective takes the switch out of the reply", () => {
  assert.deepEqual(parseStageDirective("はーい、止めるね。 CODE_OFF"), { reply: "はーい、止めるね。", asm: false, lang: null });
  assert.deepEqual(parseStageDirective("出すね。`CODE_ON`"), { reply: "出すね。", asm: true, lang: null });
  assert.deepEqual(parseStageDirective("Rust にするね。 CODE_RUST"), { reply: "Rust にするね。", asm: true, lang: "rust" });
  assert.deepEqual(parseStageDirective("「CODE_JS」"), { reply: "", asm: true, lang: "javascript" });
  assert.deepEqual(parseStageDirective("code_off"), { reply: "", asm: false, lang: null });
  assert.deepEqual(parseStageDirective("止めるね。 ASM_OFF"), { reply: "止めるね。", asm: false, lang: null });
  assert.deepEqual(parseStageDirective("いいね"), { reply: "いいね", asm: null, lang: null });
  assert.deepEqual(parseStageDirective("もう出てるよ。 CODE_ASSEMBLY"), { reply: "もう出てるよ。", asm: null, lang: null });
  assert.deepEqual(parseStageDirective("BARCODE_ONE は別物"), { reply: "BARCODE_ONE は別物", asm: null, lang: null });
});

test("mouth observer lets assembly out of an open mouth only while the effect is on", async () => {
  const feed = createAvatarFeed();
  const asm = createAsmStream({ feed, programs: [program("n", "asm", Array(40).fill("nop"), "")] });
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
    return events.filter((event) => event.type === "code").length;
  };
  assert.ok((await run()) >= 1);
  assert.ok(events.some((event) => event.type === "code" && event.text === "nop"));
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
      onStageRequest: (request) => events.push(`asm:${request.asm}${request.lang ? `:${request.lang}` : ""}`),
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
  script = ["はーい、止めるね。 CODE_OFF"];
  await say(responder, "ノア、アセンブリ止めて");
  assert.deepEqual(events, ["asm:false", "say:はーい、止めるね。"]);

  events.length = 0;
  // "Off" that nobody asked for is not acted on (and still not spoken).
  script = ["もう出てるよ。 CODE_OFF"];
  await say(responder, "ノア、コード出して");
  assert.deepEqual(events, ["say:もう出てるよ。"]);

  events.length = 0;
  script = ["CODE_ON"];
  await say(responder, "ノア、やっぱり出して");
  assert.deepEqual(events, ["asm:true", "say:うん、切り替えたよ。"]);

  events.length = 0;
  script = ["Rust にするね。 CODE_RUST"];
  await say(responder, "ノア、Rust 出して");
  assert.deepEqual(events, ["asm:true:rust", "say:Rust にするね。"]);
  responder.stop();

  // Without an avatar the model is not told, and a stray directive is neither spoken nor acted on.
  const plain = makeResponder(false);
  events.length = 0;
  inputs.length = 0;
  script = ["止めるね。 CODE_OFF"];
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
  const asm = createAsmStream({ feed, programs: PROGRAMS, random: () => 0 });
  const server = await startDebugServer({
    store: createDebugLogStore(),
    port: 0,
    avatar: { feed, asm, modelPaths: [] },
  });
  try {
    const json = { "content-type": "application/json" };
    const path = "/api/avatar/effects";
    const off = await post(server.port, path, '{"asm":false}', { ...json, origin: `http://localhost:${server.port}` });
    assert.deepEqual([off.status, JSON.parse(off.body)], [200, { asm: false, lang: "asm" }]);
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
    assert.equal((await post(server.port, path, '{"lang":"../.env"}', json)).status, 400);
    assert.equal((await post(server.port, path, "{}", json)).status, 400);
    const rust = await post(server.port, path, '{"lang":"rust"}', json);
    assert.deepEqual([rust.status, JSON.parse(rust.body)], [200, { asm: true, lang: "rust" }]);
    assert.equal((await post(server.port, path, '{"lang":"asm"}', json)).status, 200);
    assert.equal((await post(server.port, path, "not json", json)).status, 400);
    assert.equal((await post(server.port, path, JSON.stringify({ asm: false, pad: "x".repeat(4000) }), json)).status, 400);
    assert.equal(asm.enabled, true);
    // Nothing else accepts a POST.
    assert.equal((await post(server.port, "/api/avatar/info", "{}", json)).status, 405);
    assert.equal((await post(server.port, "/", "{}", json)).status, 405);

    // A page that connects is told the state.
    asm.advance(1, 200);
    asm.setEnabled(false);
    const hello = await new Promise<string>((resolve, reject) => {
      let text = "";
      const req = request(
        { host: DEBUG_WEB_HOST, port: server.port, path: "/api/avatar/stream", headers: { host: `localhost:${server.port}` } },
        (response) => {
          response.on("data", (chunk: Buffer) => {
            text += chunk.toString();
            if (text.includes("event: codeState") && text.includes("event: version") && text.endsWith("\n\n")) {
              req.destroy();
              resolve(text);
            }
          });
        },
      );
      req.on("error", reject);
      req.end();
    });
    assert.match(hello, /event: effects\ndata: {"asm":false,"lang":"asm"}\n\n/);
    // And which version of the page is served, so that an old page reloads itself.
    assert.match(hello, /event: version\ndata: {"v":"\d+-\d+"}\n\n/);
    assert.match(hello, /event: codeState\ndata: {"program":{"id":"a1","language":"asm","title":"題 a1","total":4},"lines":\["_start:"\]}\n\n/);
  } finally {
    await server.close();
  }
});
