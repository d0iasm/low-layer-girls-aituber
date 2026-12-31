import assert from "node:assert/strict";
import { request } from "node:http";
import test from "node:test";
import type { ChatContentPart } from "./chatFeed.js";
import { createContextView, estimateSectionTokens, readUsage } from "./contextView.js";
import { DEBUG_WEB_HOST, startDebugServer } from "./debugServer.js";
import { createDebugLogStore } from "./debugLog.js";
import { createConversationResponder, createGeminiReplyGenerator } from "./responder.js";
import { createGeminiSpeechSynthesizer } from "./speaker.js";

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function get(port: number, path: string, host = `localhost:${port}`): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: DEBUG_WEB_HOST, port, path, headers: { host } }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () =>
        resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
      );
    });
    req.on("error", reject);
    req.end();
  });
}

test("readUsage reads the counts of an Interactions API response", () => {
  assert.equal(readUsage(undefined), null);
  assert.equal(readUsage({}), null);
  assert.deepEqual(
    readUsage({
      total_input_tokens: 1200,
      total_output_tokens: 30,
      total_thought_tokens: 5,
      total_tokens: 1235,
      input_tokens_by_modality: [
        { modality: "text", tokens: 900 },
        { modality: "image", tokens: 300 },
        { modality: 7, tokens: 1 },
      ],
    }),
    {
      inputTokens: 1200,
      outputTokens: 30,
      thoughtTokens: 5,
      cachedTokens: null,
      totalTokens: 1235,
      inputByModality: [
        { modality: "text", tokens: 900 },
        { modality: "image", tokens: 300 },
      ],
    },
  );
});

test("estimateSectionTokens splits only the text tokens, by length", () => {
  assert.deepEqual(estimateSectionTokens(["あ", "い"], null), [null, null]);
  const usage = readUsage({
    total_input_tokens: 1200,
    input_tokens_by_modality: [{ modality: "image", tokens: 300 }],
  });
  // Three times the Japanese text gets three times the share; ASCII weighs a quarter.
  assert.deepEqual(estimateSectionTokens(["あああ", "あ", "abcd", ""], usage), [540, 180, 180, 0]);
});

test("the context view keeps only the newest turn, with the sizes of the earlier ones", () => {
  let clock = 0;
  const view = createContextView({
    redact: (text) => text.replaceAll("SECRET", "[REDACTED]"),
    clock: () => clock,
    now: () => new Date("2026-12-31T13:00:00.000Z"),
  });
  const versions: number[] = [];
  view.subscribe((version) => versions.push(version));
  view.configure({
    model: "reply-model",
    inputTokenLimit: 1000,
    systemSections: [{ key: "character", label: "prompts/character.md", text: "ノアの設定 SECRET" }],
  });
  assert.equal(view.snapshot().turn, null);

  const first = view.beginTurn();
  const call = first.beginCall("reply", [{ key: "history", label: "会話ログ", text: "A: こんにちは" }]);
  assert.equal(view.snapshot().turn?.calls[0]?.state, "running");
  clock = 800;
  call.complete({ output: "NO_REPLY", usage: { total_input_tokens: 400, total_output_tokens: 2 } });
  first.finish("skipped");

  const second = view.beginTurn();
  const speech = view.beginSpeech({ text: "やっほー", model: "tts-model", voice: "Leda" });
  clock = 1000;
  speech.firstAudio();
  clock = 1500;
  speech.finish({ total_input_tokens: 6 });
  second.finish("replied", "やっほー");

  const snapshot = view.snapshot();
  assert.equal(snapshot.turn?.id, 2);
  assert.equal(snapshot.turn?.status, "replied");
  assert.equal(snapshot.turn?.speech, "やっほー");
  assert.deepEqual(snapshot.turn?.calls, []);
  assert.deepEqual(
    snapshot.turn?.speechCalls.map((entry) => [entry.text, entry.voice, entry.firstAudioMs, entry.durationMs, entry.usage?.inputTokens]),
    [["やっほー", "Leda", 200, 700, 6]],
  );
  // Of the first turn only its size is left.
  assert.deepEqual(
    snapshot.trend.map((point) => [point.id, point.status, point.inputTokens]),
    [
      [1, "skipped", 400],
      [2, "replied", null],
    ],
  );
  assert.ok(versions.length > 5);
  assert.equal(snapshot.version, versions.at(-1));
  assert.ok(!JSON.stringify(snapshot).includes("SECRET"));

  // Speech of an earlier turn that finishes late does not touch the newest one.
  view.beginTurn();
  const before = view.version;
  speech.fail("late");
  assert.equal(view.version, before);
  assert.deepEqual(view.snapshot().turn?.speechCalls, []);
});

test("the responder records the sections, the response and the outcome of each generation", async () => {
  const view = createContextView();
  view.configure({
    model: "reply-model",
    systemSections: [
      { key: "character", label: "prompts/character.md", text: "キャラクター" },
      { key: "system", label: "prompts/system.md", text: "返答のルール" },
    ],
  });
  const inputs: unknown[] = [];
  const script = ["NO_REPLY", "SEE_CHAT F1", "いい写真だね ASM_OFF"];
  const generator = createGeminiReplyGenerator({
    apiKey: "key",
    model: "reply-model",
    systemPrompt: "キャラクター\n\n返答のルール",
    createInteraction: async (params) => {
      inputs.push(params.input);
      return { output_text: script.shift(), usage: { total_input_tokens: 500 + inputs.length, total_output_tokens: 4 } };
    },
  });
  const parts: ChatContentPart[] = [
    { type: "text", text: "F1 photo.png" },
    { type: "image", data: Buffer.from("png").toString("base64"), mime_type: "image/png" },
  ];
  const replies: string[] = [];
  const responder = createConversationResponder({
    generator,
    debounceMs: 5,
    contextView: view,
    chatContext: {
      formatIndex: () => "F1 photo.png",
      resolveRefs: (refs) => [...refs],
      loadAttachments: async () => parts,
    },
    getStageStatus: () => "アセンブリの演出: オン",
    onStageRequest: () => {},
    onReply: (reply) => replies.push(reply),
    onError: (error) => {
      throw error;
    },
  });

  responder.addUtterance({ speakerName: "A", text: "こんにちは", timestamp: new Date("2026-12-31T13:00:00Z") });
  await wait(40);
  let turn = view.snapshot().turn!;
  assert.equal(turn.status, "skipped");
  assert.equal(turn.calls.length, 1);
  const call = turn.calls[0]!;
  assert.equal(call.output, "NO_REPLY");
  assert.equal(call.usage?.inputTokens, 501);
  assert.deepEqual(call.system.map((section) => section.key), ["character", "system"]);
  assert.deepEqual(
    call.input.map((section) => section.key),
    ["time", "instruction", "chat", "stage", "history", "latest"],
  );
  // The sections are exactly what was sent, in order.
  assert.equal(call.input.map((section) => section.text).join("\n\n"), inputs[0]);
  const estimated = [...call.system, ...call.input].reduce((sum, section) => sum + (section.estimatedTokens ?? 0), 0);
  assert.ok(Math.abs(estimated - 501) <= 8);

  responder.addUtterance({ speakerName: "A", text: "この写真を見てほしい", timestamp: new Date("2026-12-31T13:00:05Z") });
  await wait(40);
  turn = view.snapshot().turn!;
  assert.equal(turn.id, 2);
  assert.equal(turn.status, "replied");
  // The directive is in the response but not in what is spoken.
  assert.equal(turn.speech, "いい写真だね");
  assert.deepEqual(replies, ["いい写真だね"]);
  assert.deepEqual(turn.calls.map((entry) => [entry.kind, entry.state, entry.output]), [
    ["reply", "done", "SEE_CHAT F1"],
    ["look", "done", "いい写真だね ASM_OFF"],
  ]);
  const look = turn.calls[1]!;
  assert.deepEqual(look.input.slice(-3).map((section) => section.key), [
    "attachments-intro",
    "attachment-text-0",
    "attachments-outro",
  ]);
  assert.deepEqual(
    look.attachments.map((attachment) => [attachment.type, attachment.mimeType, attachment.bytes]),
    [["image", "image/png", 3]],
  );
  assert.ok(look.attachments[0]!.dataUrl?.startsWith("data:image/png;base64,"));
  assert.equal(view.snapshot().trend.length, 2);
  responder.stop();
});

test("a view that throws never breaks a reply", async () => {
  const replies: string[] = [];
  const responder = createConversationResponder({
    generator: { generate: async () => "うん" },
    debounceMs: 5,
    contextView: {
      configure: () => {},
      beginTurn: () => {
        throw new Error("broken view");
      },
      beginSpeech: () => {
        throw new Error("broken view");
      },
      version: 0,
      snapshot: () => {
        throw new Error("broken view");
      },
      subscribe: () => () => {},
    },
    onReply: (reply) => replies.push(reply),
    onError: (error) => {
      throw error;
    },
  });
  responder.addUtterance({ speakerName: "A", text: "こんにちは", timestamp: new Date() });
  await wait(40);
  assert.deepEqual(replies, ["うん"]);
  responder.stop();
});

test("the synthesizer reports what it sent, the first audio and the usage", async () => {
  const events: string[] = [];
  const synthesizer = createGeminiSpeechSynthesizer({
    apiKey: "key",
    model: "tts-model",
    voice: "Leda",
    recordCall: (call) => {
      events.push(`begin ${call.text} ${call.model} ${call.voice}`);
      return {
        firstAudio: () => events.push("first"),
        finish: (usage) => events.push(`finish ${JSON.stringify(usage)}`),
        fail: (message) => events.push(`fail ${message}`),
      };
    },
    createInteraction: async () =>
      (async function* () {
        const data = Buffer.alloc(480).toString("base64");
        yield { event_type: "content.delta", delta: { type: "audio", data, sample_rate: 24_000, channels: 1 } };
        yield { event_type: "content.delta", delta: { type: "audio", data, sample_rate: 24_000, channels: 1 } };
        yield { event_type: "interaction.complete", interaction: { usage: { total_input_tokens: 9 } } };
      })(),
  });
  for await (const chunk of synthesizer.synthesize(" こんにちは ")) {
    assert.ok(chunk.length >= 0);
  }
  assert.deepEqual(events, ["begin こんにちは tts-model Leda", "first", 'finish {"total_input_tokens":9}']);

  // Stopped by the listener before the audio had all arrived.
  events.length = 0;
  for await (const chunk of synthesizer.synthesize("もう一度")) {
    assert.ok(chunk);
    break;
  }
  assert.equal(events.length, 3);
  assert.match(events[2]!, /^fail /);
});

test("debug server serves the context page, its snapshot and change notices", async () => {
  const view = createContextView({ redact: (text) => text.replaceAll("SECRET", "[REDACTED]") });
  const server = await startDebugServer({ store: createDebugLogStore(), port: 0, context: view });
  try {
    const page = await get(server.port, "/context");
    assert.equal(page.status, 200);
    assert.match(page.body, /context-panel/);
    assert.equal((await get(server.port, "/contextView.js")).status, 200);
    assert.equal((await get(server.port, "/api/context", "evil.example")).status, 403);

    const turn = view.beginTurn();
    turn.beginCall("reply", [{ key: "history", label: "会話ログ", text: "A: SECRET の話" }]).complete({ output: "へえ" });
    turn.finish("replied", "へえ");
    const snapshot = JSON.parse((await get(server.port, "/api/context")).body) as ReturnType<typeof view.snapshot>;
    assert.equal(snapshot.turn?.calls[0]?.input[0]?.text, "A: [REDACTED] の話");
    assert.equal(snapshot.version, view.version);

    const notices: string[] = [];
    const stream = request({ host: DEBUG_WEB_HOST, port: server.port, path: "/api/context/stream", headers: { host: `localhost:${server.port}` } });
    stream.on("response", (response) => response.on("data", (chunk: Buffer) => notices.push(chunk.toString("utf8"))));
    stream.on("error", () => {});
    stream.end();
    await wait(30);
    view.beginTurn();
    await wait(30);
    stream.destroy();
    assert.deepEqual(notices.join("").match(/data: \d+/g), [`data: ${view.version - 1}`, `data: ${view.version}`]);
  } finally {
    await server.close();
  }
});

test("without a context view the debug server has no context routes", async () => {
  const server = await startDebugServer({ store: createDebugLogStore(), port: 0 });
  try {
    assert.equal((await get(server.port, "/context")).status, 404);
    assert.equal((await get(server.port, "/api/context")).status, 404);
  } finally {
    await server.close();
  }
});
