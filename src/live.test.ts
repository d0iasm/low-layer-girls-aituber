import assert from "node:assert/strict";
import type { Readable } from "node:stream";
import test from "node:test";
import { loadConfig, parseVoiceMode } from "./config.js";
import {
  buildLiveSystemInstruction,
  createLiveConversation,
  expectsEnglish,
  playableAtEnd,
  readyToPlay,
  saysSomething,
} from "./liveConversation.js";
import { MIXER_FRAME_BYTES, createLiveMixer } from "./liveMixer.js";
import {
  buildLiveConnectConfig,
  createLiveSession,
  type ConnectLive,
  type LiveConnectCallbacks,
  type LiveMessage,
} from "./liveSession.js";
import { DISCORD_OUTPUT_FRAME_BYTES } from "./speaker.js";

function frame(value: number, bytes = MIXER_FRAME_BYTES): Buffer {
  const pcm = Buffer.alloc(bytes);
  for (let offset = 0; offset < bytes; offset += 2) {
    pcm.writeInt16LE(value, offset);
  }
  return pcm;
}

function createManualClock() {
  let nowMs = 0;
  let tick: (() => void) | null = null;
  return {
    now: () => nowMs,
    setInterval: (callback: () => void) => {
      tick = callback;
      return 1;
    },
    clearInterval: () => {
      tick = null;
    },
    running: () => tick !== null,
    advance(ms: number): void {
      for (let passed = 0; passed < ms; passed += 20) {
        nowMs += 20;
        tick?.();
      }
    },
  };
}

test("mixer adds overlapping talkers, then sends trailing silence and goes idle", () => {
  const clock = createManualClock();
  const sent: Buffer[] = [];
  let idle = 0;
  const mixer = createLiveMixer({
    onAudio: (pcm) => sent.push(pcm),
    onIdle: () => {
      idle += 1;
    },
    tailMs: 100,
    now: clock.now,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
  });

  for (let i = 0; i < 3; i += 1) {
    mixer.push("a", frame(1000));
    mixer.push("b", frame(2000));
  }
  clock.advance(60);
  assert.equal(sent.length, 3);
  // 20ms at 16kHz mono.
  assert.equal(sent[0]!.length, 640);
  assert.equal(sent[0]!.readInt16LE(0), 3000);

  clock.advance(400);
  assert.equal(idle, 1);
  assert.equal(clock.running(), false);
  const silence = sent.slice(3);
  assert.ok(silence.length >= 5);
  assert.ok(silence.every((pcm) => pcm.length === 640 && pcm.every((byte) => byte === 0)));

  // A new voice starts the clock again.
  mixer.push("a", frame(500));
  mixer.push("a", frame(500));
  assert.equal(clock.running(), true);
  clock.advance(40);
  assert.equal(sent.at(-1)!.readInt16LE(0), 500);
  mixer.stop();
});

test("mixer clips the sum, sends a lone frame, and drops audio older than half a second", () => {
  const clock = createManualClock();
  const sent: Buffer[] = [];
  const mixer = createLiveMixer({
    onAudio: (pcm) => sent.push(pcm),
    onIdle: () => {},
    now: clock.now,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
  });
  mixer.push("a", frame(30_000));
  mixer.push("a", frame(30_000));
  mixer.push("b", frame(30_000));
  mixer.push("b", frame(30_000));
  clock.advance(20);
  assert.equal(sent[0]!.readInt16LE(0), 32_767);
  clock.advance(200);

  sent.length = 0;
  mixer.push("c", frame(700));
  clock.advance(200);
  assert.equal(sent.filter((pcm) => pcm.readInt16LE(0) === 700).length, 1);

  sent.length = 0;
  for (let i = 0; i < 100; i += 1) {
    mixer.push("d", frame(900));
  }
  clock.advance(3_000);
  assert.equal(sent.filter((pcm) => pcm.readInt16LE(0) === 900).length, 25);
  mixer.stop();
});

interface FakeLive {
  connect: ConnectLive;
  connections: Array<{
    config: Parameters<ConnectLive>[0]["config"];
    model: string;
    callbacks: LiveConnectCallbacks;
    sent: Array<{ audio?: { data: string; mimeType: string }; audioStreamEnd?: boolean }>;
    closed: boolean;
  }>;
}

function createFakeLive(): FakeLive {
  const fake: FakeLive = {
    connections: [],
    connect: async (params) => {
      const entry: FakeLive["connections"][number] = {
        config: params.config,
        model: params.model,
        callbacks: params.callbacks,
        sent: [],
        closed: false,
      };
      fake.connections.push(entry);
      return {
        sendRealtimeInput: (input) => {
          entry.sent.push(input);
        },
        close: () => {
          entry.closed = true;
        },
      };
    },
  };
  return fake;
}

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function createSessionHarness(fake: FakeLive) {
  const events: string[] = [];
  const timers: Array<{ callback: () => void; ms: number }> = [];
  let nowMs = 0;
  const session = createLiveSession({
    apiKey: "key",
    model: "live-model",
    voice: "Leda",
    buildSystemInstruction: () => `instruction ${fake.connections.length + 1}`,
    onAudio: (pcm, rate) => events.push(`audio ${pcm.length}@${rate}`),
    onInputTranscript: (text) => events.push(`in ${text}`),
    onOutputTranscript: (text) => events.push(`out ${text}`),
    onInterrupted: () => events.push("interrupted"),
    onGenerationComplete: () => events.push("generated"),
    onTurnComplete: () => events.push("turn"),
    onStatus: (message) => events.push(`status ${message}`),
    onError: (error) => events.push(`error ${error instanceof Error ? error.message : String(error)}`),
    connect: fake.connect,
    setTimeout: (callback, ms) => {
      timers.push({ callback, ms });
      return timers.length;
    },
    clearTimeout: () => {},
    now: () => nowMs,
  });
  return {
    session,
    events,
    timers,
    advance: (ms: number) => {
      nowMs += ms;
    },
  };
}

const audioMessage = (bytes: number): LiveMessage => ({
  serverContent: {
    modelTurn: {
      parts: [{ inlineData: { data: Buffer.alloc(bytes).toString("base64"), mimeType: "audio/pcm;rate=24000" } }],
    },
  },
});

test("live connect config asks for audio, transcripts, resumption and compression", () => {
  const config = buildLiveConnectConfig({ voice: "Leda" }, "be Noa", null);
  assert.deepEqual(config.responseModalities, ["AUDIO"]);
  assert.equal(config.systemInstruction, "be Noa");
  assert.deepEqual(config.speechConfig, {
    voiceConfig: { prebuiltVoiceConfig: { voiceName: "Leda" } },
  });
  assert.deepEqual(config.inputAudioTranscription, {});
  assert.deepEqual(config.outputAudioTranscription, {});
  assert.deepEqual(config.sessionResumption, {});
  assert.deepEqual(config.contextWindowCompression, { slidingWindow: {} });
  assert.equal(config.proactivity, undefined);

  const resumed = buildLiveConnectConfig({ voice: "Leda", proactiveAudio: true }, "x", "handle-1");
  assert.deepEqual(resumed.sessionResumption, { handle: "handle-1" });
  assert.deepEqual(resumed.proactivity, { proactiveAudio: true });
  assert.equal(resumed.thinkingConfig, undefined);
  assert.deepEqual(buildLiveConnectConfig({ voice: "Leda", thinkingBudget: 0 }, "x", null).thinkingConfig, {
    thinkingBudget: 0,
  });
});

test("live session sends audio and reports what the server says", async () => {
  const fake = createFakeLive();
  const { session, events } = createSessionHarness(fake);
  session.sendAudio(Buffer.alloc(640));
  await settle();
  assert.equal(session.isConnected(), true);
  const connection = fake.connections[0]!;
  assert.equal(connection.model, "live-model");
  assert.equal(connection.sent.length, 0, "audio before the connection is dropped");

  session.sendAudio(Buffer.from([1, 2, 3, 4]));
  session.endAudioStream();
  assert.deepEqual(connection.sent, [
    { audio: { data: Buffer.from([1, 2, 3, 4]).toString("base64"), mimeType: "audio/pcm;rate=16000" } },
    { audioStreamEnd: true },
  ]);

  connection.callbacks.onmessage({ serverContent: { inputTranscription: { text: "ノア、聞いてる？" } } });
  connection.callbacks.onmessage({
    serverContent: {
      modelTurn: { parts: [{ thought: true, inlineData: { data: "AAAA" } }] },
    },
  });
  connection.callbacks.onmessage(audioMessage(480));
  connection.callbacks.onmessage({ serverContent: { outputTranscription: { text: "聞いてるよ。" } } });
  connection.callbacks.onmessage({ serverContent: { generationComplete: true } });
  connection.callbacks.onmessage({ serverContent: { turnComplete: true } });
  assert.deepEqual(events.slice(1), [
    "in ノア、聞いてる？",
    "audio 480@24000",
    "out 聞いてるよ。",
    "generated",
    "turn",
  ]);
  session.stop();
  assert.equal(connection.closed, true);
});

test("live session resumes the talk on a new connection after the server closes the old one", async () => {
  const fake = createFakeLive();
  const { session, events, timers, advance } = createSessionHarness(fake);
  await settle();
  const first = fake.connections[0]!;
  first.callbacks.onmessage({ sessionResumptionUpdate: { newHandle: "h1", resumable: true } });
  first.callbacks.onmessage({ sessionResumptionUpdate: { newHandle: "", resumable: false } });
  first.callbacks.onmessage(audioMessage(480));
  advance(60_000);
  first.callbacks.onclose({ code: 1006 });
  // The turn that was cut by the loss is closed, so what arrived still plays to its end.
  assert.equal(events.at(-1), "turn");
  assert.equal(session.isConnected(), false);
  assert.equal(timers.length, 1);
  assert.equal(timers[0]!.ms, 1_000);

  timers[0]!.callback();
  await settle();
  const second = fake.connections[1]!;
  assert.deepEqual(second.config.sessionResumption, { handle: "h1" });
  assert.equal(second.config.systemInstruction, "instruction 2");
  assert.ok(events.includes("status connected (resumed the talk)"));

  // A late message of the old connection is ignored.
  const before = events.length;
  first.callbacks.onmessage(audioMessage(480));
  assert.equal(events.length, before);

  // A handle the server refuses is dropped, and the wait grows.
  second.callbacks.onclose({ code: 1008, reason: "bad handle" });
  assert.equal(timers[1]!.ms, 2_000);
  timers[1]!.callback();
  await settle();
  assert.deepEqual(fake.connections[2]!.config.sessionResumption, {});
  fake.connections[2]!.callbacks.onclose({ code: 1011 });
  assert.equal(timers[2]!.ms, 4_000);
  session.stop();
});

test("live session moves to a new connection on go-away, after the running turn", async () => {
  const fake = createFakeLive();
  const { session, events } = createSessionHarness(fake);
  await settle();
  const first = fake.connections[0]!;
  first.callbacks.onmessage({ sessionResumptionUpdate: { newHandle: "h1" } });
  first.callbacks.onmessage(audioMessage(480));
  first.callbacks.onmessage({ goAway: { timeLeft: "10s" } });
  assert.equal(fake.connections.length, 1);
  assert.equal(first.closed, false);
  first.callbacks.onmessage({ serverContent: { turnComplete: true } });
  assert.equal(first.closed, true);
  await settle();
  assert.equal(fake.connections.length, 2);
  assert.deepEqual(fake.connections[1]!.config.sessionResumption, { handle: "h1" });
  assert.equal(events.filter((event) => event === "interrupted").length, 0);
  session.stop();
});

test("live session retries a failed connection and stops retrying when stopped", async () => {
  const timers: Array<() => void> = [];
  const errors: string[] = [];
  let attempts = 0;
  const session = createLiveSession({
    apiKey: "key",
    model: "m",
    voice: "Leda",
    buildSystemInstruction: () => "x",
    onAudio: () => {},
    onInputTranscript: () => {},
    onOutputTranscript: () => {},
    onInterrupted: () => {},
    onGenerationComplete: () => {},
    onTurnComplete: () => {},
    onStatus: () => {},
    onError: (error) => errors.push(String(error)),
    connect: async () => {
      attempts += 1;
      throw new Error("no such model");
    },
    setTimeout: (callback) => {
      timers.push(callback);
      return timers.length;
    },
    clearTimeout: () => {},
  });
  await settle();
  assert.equal(attempts, 1);
  assert.match(errors[0]!, /no such model/);
  timers[0]!();
  await settle();
  assert.equal(attempts, 2);
  session.stop();
  timers[1]!();
  await settle();
  assert.equal(attempts, 2);
});

test("live system instruction carries the situation, the memory and the earlier talk", () => {
  const text = buildLiveSystemInstruction({
    characterPrompt: "# キャラクター",
    livePrompt: "声で話す",
    now: new Date("2027-01-01T12:00:00Z"),
    participants: ["hikalium", "Asami"],
    memoryText: "[2026-12-28 hikalium] 年越しそばを食べた",
    recent: [
      { at: "2026-12-31T11:00:00Z", role: "user", speaker: "Asami", text: "また明日ね" },
      { at: "2027-01-01T11:59:00Z", role: "ai", speaker: "ノア", text: "おはよう" },
    ],
    eventText: "再起動した",
  });
  assert.ok(text.startsWith("# キャラクター\n\n声で話す\n\n## いまの状況"));
  assert.match(text, /21:00:00/);
  assert.match(text, /ボイスチャンネルにいる人: hikalium、Asami/);
  assert.match(text, /あなたに起きたこと: 再起動した/);
  assert.match(text, /## あなたの記憶[^\n]*\n\[2026-12-28 hikalium\] 年越しそばを食べた/);
  assert.match(text, /\[2026-12-31 20:00:00\] Asami: また明日ね/);
  assert.match(text, /\[20:59:00\] あなた: おはよう/);

  const bare = buildLiveSystemInstruction({
    characterPrompt: "c",
    livePrompt: "l",
    now: new Date("2027-01-01T12:00:00Z"),
    participants: [],
    memoryText: null,
    recent: [],
  });
  assert.doesNotMatch(bare, /あなたの記憶|ここまでの会話/);
});

function createConversationHarness(holdMaxMs?: number) {
  const fake = createFakeLive();
  const logs: string[] = [];
  const recorded: Array<{ role: string; speaker: string; text: string }> = [];
  const played: Array<{ stream: Readable; signal: AbortSignal; bytes: number; ended: boolean }> = [];
  const playing: boolean[] = [];
  let stops = 0;
  const conversation = createLiveConversation({
    apiKey: "key",
    model: "m",
    voice: "Leda",
    proactiveAudio: false,
    characterPrompt: "c",
    livePrompt: "l",
    volume: 1,
    leadInMs: 20,
    playPcm: (stream, signal) =>
      new Promise<void>((resolve) => {
        const entry = { stream, signal, bytes: 0, ended: false };
        played.push(entry);
        stream.on("data", (chunk: Buffer) => {
          entry.bytes += chunk.length;
        });
        stream.on("end", () => {
          entry.ended = true;
          resolve();
        });
        signal.addEventListener("abort", () => resolve(), { once: true });
      }),
    stopPlayback: () => {
      stops += 1;
    },
    getParticipants: () => ["hikalium"],
    resolveSpeakerName: (userId) => (userId === "1" ? "hikalium" : "Asami"),
    memory: {
      record: (entry: { role: string; speaker: string; text: string }) => {
        recorded.push({ role: entry.role, speaker: entry.speaker, text: entry.text });
        return recorded.length;
      },
      promptText: () => null,
      recent: () => [],
    } as never,
    onPlayingChange: (value) => playing.push(value),
    log: (tag, message) => logs.push(`${tag} ${message}`),
    connect: fake.connect,
    ...(holdMaxMs === undefined ? {} : { holdMaxMs }),
  });
  return { fake, logs, recorded, played, playing, conversation, stops: () => stops };
}

test("live conversation plays the model's turn and records both sides", async () => {
  const { fake, logs, recorded, played, playing, conversation } = createConversationHarness();
  await settle();
  const server = fake.connections[0]!.callbacks;
  conversation.pushPcm("1", frame(8_000));
  server.onmessage({ serverContent: { inputTranscription: { text: "ノア、" } } });
  server.onmessage({ serverContent: { inputTranscription: { text: "元気？" } } });
  // 100ms of 24kHz mono becomes 100ms of 48kHz stereo.
  server.onmessage(audioMessage(4_800));
  server.onmessage({ serverContent: { outputTranscription: { text: "元気だよ。" } } });
  server.onmessage({ serverContent: { generationComplete: true } });
  server.onmessage({ serverContent: { turnComplete: true } });
  await settle();
  await settle();

  assert.equal(played.length, 1);
  assert.equal(played[0]!.ended, true);
  // The lead-in frame, then the audio padded to whole 20ms frames.
  assert.equal(played[0]!.bytes, DISCORD_OUTPUT_FRAME_BYTES * 6);
  assert.deepEqual(playing, [true, false]);
  assert.deepEqual(recorded, [
    { role: "user", speaker: "hikalium", text: "ノア、元気？" },
    { role: "ai", speaker: "ノア", text: "元気だよ。" },
  ]);
  assert.ok(logs.includes("TEXT hikalium ノア、元気？"));
  assert.ok(logs.includes("REPLY 元気だよ。"));
  conversation.stop();
});

test("live conversation stops the playback when the server reports an interruption", async () => {
  const { fake, logs, recorded, played, conversation, stops } = createConversationHarness();
  await settle();
  const server = fake.connections[0]!.callbacks;
  server.onmessage(audioMessage(4_800));
  server.onmessage({ serverContent: { outputTranscription: { text: "えっとね、" } } });
  await settle();
  assert.equal(played.length, 1);
  server.onmessage({ serverContent: { interrupted: true } });
  server.onmessage({ serverContent: { turnComplete: true } });
  await settle();
  assert.equal(played[0]!.signal.aborted, true);
  assert.equal(stops(), 1);
  assert.ok(logs.includes("BARGE yielded to speaker"));
  assert.match(recorded[0]!.text, /^えっとね、（途中で遮られて/);

  // The next turn plays as usual.
  server.onmessage(wordsMessage("それでね、"));
  server.onmessage(audioMessage(4_800));
  await settle();
  assert.equal(played.length, 2);
  assert.equal(played[1]!.signal.aborted, false);
  conversation.stop();
});

const wordsMessage = (text: string): LiveMessage => ({
  serverContent: { outputTranscription: { text } },
});

test("live conversation cut here drops the rest of that turn but not the next one", async () => {
  const { fake, played, conversation } = createConversationHarness();
  await settle();
  const server = fake.connections[0]!.callbacks;
  assert.equal(conversation.cutPlayback(), false);
  server.onmessage(wordsMessage("あのね、"));
  server.onmessage(audioMessage(4_800));
  await settle();
  assert.equal(conversation.cutPlayback(), true);
  assert.equal(played[0]!.signal.aborted, true);
  server.onmessage(audioMessage(4_800));
  await settle();
  assert.equal(played.length, 1);
  server.onmessage({ serverContent: { turnComplete: true } });
  server.onmessage(wordsMessage("それでね、"));
  server.onmessage(audioMessage(4_800));
  await settle();
  assert.equal(played.length, 2);

  // A reply that was already sent in full is only playing here: the next one is not dropped.
  server.onmessage({ serverContent: { turnComplete: true } });
  assert.equal(conversation.cutPlayback(), true);
  server.onmessage(wordsMessage("うん。"));
  server.onmessage(audioMessage(4_800));
  await settle();
  assert.equal(played.length, 3);
  conversation.stop();
  assert.equal(played[2]!.signal.aborted, true);
});

test("live conversation never plays the sound of a reply that has no words", async () => {
  const { fake, logs, recorded, played, playing, conversation } = createConversationHarness();
  await settle();
  const server = fake.connections[0]!.callbacks;
  // 1.1 seconds of sound with dots, and 0.1 seconds with a zero-width space: both stay unheard.
  for (const [bytes, text] of [
    [52_800, "..."],
    [4_800, "\u200b"],
    [4_800, ""],
    // The model naming its silence, in whatever language, is not a reply either.
    [52_800, "নীরব"],
    [52_800, "（無言）"],
    [52_800, "沈"],
    [52_800, "(Silence)"],
    // Audio arrives much faster than it plays: its length alone never lets it through.
    [86_400, ""],
  ] as const) {
    server.onmessage(audioMessage(bytes));
    if (text !== "") {
      server.onmessage(wordsMessage(text));
    }
    server.onmessage({ serverContent: { generationComplete: true } });
    server.onmessage({ serverContent: { turnComplete: true } });
    await settle();
  }
  assert.equal(played.length, 0);
  assert.deepEqual(playing, []);
  assert.deepEqual(recorded, []);
  assert.equal(logs.filter((line) => line.startsWith("SKIP (no reply")).length, 8);
  assert.equal(logs.filter((line) => line.startsWith("REPLY")).length, 0);

  // The reply after them is played as usual.
  server.onmessage(audioMessage(4_800));
  server.onmessage(wordsMessage("呼んだ？"));
  await settle();
  assert.equal(played.length, 1);
  conversation.stop();
});

test("live conversation plays a short reply whose words come after all of its sound", async () => {
  const { fake, recorded, played, conversation } = createConversationHarness();
  await settle();
  const server = fake.connections[0]!.callbacks;
  server.onmessage(audioMessage(4_800));
  server.onmessage({ serverContent: { generationComplete: true } });
  await settle();
  assert.equal(played.length, 0);
  server.onmessage(wordsMessage("うん。"));
  server.onmessage({ serverContent: { turnComplete: true } });
  await settle();
  await settle();
  assert.equal(played.length, 1);
  assert.equal(played[0]!.ended, true);
  assert.equal(played[0]!.bytes, DISCORD_OUTPUT_FRAME_BYTES * 6);
  assert.deepEqual(recorded, [{ role: "ai", speaker: "ノア", text: "うん。" }]);
  conversation.stop();
});

test("live conversation holds a wordless reply by the clock, and lets a long one through", async () => {
  const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  const { fake, logs, played, conversation } = createConversationHarness(30);
  await settle();
  const server = fake.connections[0]!.callbacks;

  // All of it has arrived without a word: it waits for the end of its turn however long that takes.
  server.onmessage(audioMessage(86_400));
  server.onmessage({ serverContent: { generationComplete: true } });
  await wait(60);
  assert.equal(played.length, 0);
  server.onmessage({ serverContent: { turnComplete: true } });
  await settle();
  assert.equal(played.length, 0);
  assert.equal(logs.filter((line) => line.startsWith("SKIP (no reply")).length, 1);

  // Still arriving when the time is up: a long reply, played even without its text.
  server.onmessage(audioMessage(24_000));
  await settle();
  assert.equal(played.length, 0);
  await wait(60);
  assert.equal(played.length, 1);
  assert.ok(logs.some((line) => /^SPEAK started held=\d+\.\d\ds \(long\)$/.test(line)));
  server.onmessage({ serverContent: { turnComplete: true } });

  // The timer of a reply that was dropped or played does nothing later.
  server.onmessage(audioMessage(4_800));
  server.onmessage(wordsMessage("..."));
  server.onmessage({ serverContent: { turnComplete: true } });
  await wait(60);
  assert.equal(played.length, 1);
  conversation.stop();
});

test("only the letters the AI talks in count as words, and a word for silence does not", () => {
  for (const text of ["…。 \u200b", "নীরব", "無言", "（沈黙）", "無", "Silence.", "sil", "no reply", "٣"]) {
    assert.equal(saysSomething(text), false, text);
  }
  for (const text of ["うん", "ノア", "無理だよ", "沈黙は金だね", "4", "OK", "silence is golden", "無言で行くね"]) {
    assert.equal(saysSomething(text), true, text);
  }
});

const heardMessage = (text: string): LiveMessage => ({
  serverContent: { inputTranscription: { text } },
});

test("live conversation drops the model thinking aloud in English, and plays a short answer at its end", async () => {
  const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  const { fake, logs, recorded, played, conversation } = createConversationHarness(30);
  await settle();
  const server = fake.connections[0]!.callbacks;
  conversation.pushPcm("1", frame(8_000));
  server.onmessage(heardMessage("へえ、そうなんだ。それはたいへんだったね。"));

  // Four seconds of it, still arriving when the time is up: English alone is not let through.
  server.onmessage(audioMessage(96_000));
  server.onmessage(wordsMessage("To provide the best response, "));
  await wait(60);
  server.onmessage(audioMessage(96_000));
  server.onmessage(wordsMessage("I need to make sure I shouldn't interrupt."));
  server.onmessage({ serverContent: { generationComplete: true } });
  server.onmessage({ serverContent: { turnComplete: true } });
  await settle();
  assert.equal(played.length, 0);
  assert.ok(logs.some((line) => /^SKIP \(no reply: 4\.00s of talk that is not Japanese\)$/.test(line)));
  assert.equal(logs.filter((line) => line.startsWith("REPLY")).length, 0);
  assert.deepEqual(recorded.map((entry) => entry.role), ["user"]);

  // A short answer in Latin letters is played once it is known to be short.
  server.onmessage(audioMessage(4_800));
  server.onmessage(wordsMessage("RISC-V"));
  await wait(60);
  assert.equal(played.length, 0);
  server.onmessage({ serverContent: { turnComplete: true } });
  await settle();
  assert.equal(played.length, 1);
  assert.ok(logs.includes("REPLY RISC-V"));

  // Japanese after a Latin word starts at once.
  server.onmessage(audioMessage(4_800));
  server.onmessage(wordsMessage("OK"));
  await settle();
  assert.equal(played.length, 1);
  server.onmessage(wordsMessage("、やってみるね。"));
  await settle();
  assert.equal(played.length, 2);
  server.onmessage({ serverContent: { turnComplete: true } });
  conversation.stop();
});

test("live conversation answers in English when it was spoken to in English or asked to", async () => {
  for (const heard of ["Hey Noa, how are you today?", "ノア、英語で自己紹介して。"]) {
    const { fake, played, conversation } = createConversationHarness();
    await settle();
    const server = fake.connections[0]!.callbacks;
    server.onmessage(heardMessage(heard));
    server.onmessage(audioMessage(4_800));
    server.onmessage(wordsMessage("I'm doing great, thanks for asking."));
    await settle();
    assert.equal(played.length, 1, heard);
    conversation.stop();
  }
});

test("a reply shows itself by Japanese, and English alone is judged by its length and the talk", () => {
  assert.equal(readyToPlay("うん", false), true);
  assert.equal(readyToPlay("OK", false), false);
  assert.equal(readyToPlay("OK", true), true);
  assert.equal(readyToPlay("silence", true), false);
  assert.equal(readyToPlay("4", false), false);
  assert.equal(playableAtEnd("OK", false), true);
  assert.equal(playableAtEnd("4", false), true);
  assert.equal(playableAtEnd("RISC-V", false), true);
  assert.equal(playableAtEnd("Sounds good", false), true);
  assert.equal(playableAtEnd("I shouldn't interrupt.", false), false);
  assert.equal(playableAtEnd("I shouldn't interrupt.", true), true);
  assert.equal(playableAtEnd("...", true), false);
  assert.equal(expectsEnglish(["今日は寒いねえ。"]), false);
  assert.equal(expectsEnglish(["RISC-V って知ってる？"]), false);
  assert.equal(expectsEnglish(["OK"]), false);
  assert.equal(expectsEnglish(["How are you?"]), true);
  assert.equal(expectsEnglish(["How are you?", "元気だよ"]), false);
  assert.equal(expectsEnglish(["英語で話して", "うん", ""]), true);
  assert.equal(expectsEnglish(["Speak English please", "はい", "それで"]), true);
  assert.equal(expectsEnglish([]), false);
});

test("a reply played without any text does not get the next, dropped reply logged and remembered", async () => {
  const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  const { fake, logs, recorded, played, conversation } = createConversationHarness(30);
  await settle();
  const server = fake.connections[0]!.callbacks;

  // A long reply whose text never comes is played, and leaves nothing to write down.
  server.onmessage(audioMessage(24_000));
  await wait(60);
  assert.equal(played.length, 1);
  server.onmessage({ serverContent: { generationComplete: true } });
  server.onmessage({ serverContent: { turnComplete: true } });
  await settle();

  // The next reply is the model thinking aloud: dropped, so neither logged nor remembered.
  server.onmessage(audioMessage(96_000));
  server.onmessage(wordsMessage("I need to make sure I shouldn't interrupt."));
  server.onmessage({ serverContent: { generationComplete: true } });
  server.onmessage({ serverContent: { turnComplete: true } });
  await settle();
  assert.equal(played.length, 1);
  assert.equal(logs.filter((line) => line.startsWith("REPLY")).length, 0);
  assert.deepEqual(recorded, []);

  // The same after an interruption that came before any text.
  server.onmessage(audioMessage(24_000));
  await wait(60);
  assert.equal(played.length, 2);
  server.onmessage({ serverContent: { interrupted: true } });
  server.onmessage({ serverContent: { turnComplete: true } });
  server.onmessage(audioMessage(4_800));
  server.onmessage(wordsMessage("..."));
  server.onmessage({ serverContent: { turnComplete: true } });
  await settle();
  assert.equal(logs.filter((line) => line.startsWith("REPLY")).length, 0);
  assert.deepEqual(recorded, []);
  conversation.stop();
});

test("voice mode defaults to the pipeline and rejects unknown values", () => {
  const base = { DISCORD_TOKEN: "t", DISCORD_CLIENT_ID: "c", DISCORD_GUILD_ID: "g", GEMINI_API_KEY: "k" };
  const defaults = loadConfig(base);
  assert.equal(defaults.voiceMode, "pipeline");
  assert.equal(defaults.geminiLiveModel, "gemini-3.8-live");
  assert.equal(defaults.geminiLiveProactiveAudio, false);
  assert.equal(defaults.livePromptPath, "prompts/live.md");
  assert.equal(defaults.geminiLiveThinkingBudget, null);
  assert.equal(loadConfig({ ...base, GEMINI_LIVE_THINKING_BUDGET: "0" }).geminiLiveThinkingBudget, 0);
  assert.throws(() => loadConfig({ ...base, GEMINI_LIVE_THINKING_BUDGET: "-1" }), /THINKING_BUDGET/);
  const live = loadConfig({
    ...base,
    VOICE_MODE: " Live ",
    GEMINI_LIVE_MODEL: "gemini-4-live",
    GEMINI_LIVE_PROACTIVE_AUDIO: "true",
  });
  assert.equal(live.voiceMode, "live");
  assert.equal(live.geminiLiveModel, "gemini-4-live");
  assert.equal(live.geminiLiveProactiveAudio, true);
  assert.throws(() => parseVoiceMode("realtime"), /VOICE_MODE/);
});
