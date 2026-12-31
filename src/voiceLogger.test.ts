import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { EndBehaviorType } from "@discordjs/voice";
import { createDiscordChatLogger, splitChatLogMessages } from "./chatLogger.js";
import { loadConfig, parseLanguageCodes, parseSpeakerMap, redactConfigValues } from "./config.js";
import { loadSystemPrompt, selectAutoJoinChannelId, type VoiceChannelCandidate } from "./discord.js";
import {
  asksToRepeat,
  createConversationResponder,
  isBackchannel,
  speechSimilarity,
  createGeminiReplyGenerator,
  estimateSpokenText,
  isSubstantiveUtterance,
  parseReplyText,
  type ReplyInteractionParams,
} from "./responder.js";
import {
  DISCORD_OUTPUT_FRAME_BYTES,
  createGeminiSpeechSynthesizer,
  createVoiceSpeaker,
  createPcm16To48kStereoResampler,
  type ReplyDropReason,
  type SpeechInteractionParams,
  type SpeechStreamEvent,
} from "./speaker.js";
import {
  TRANSCRIBE_SAMPLE_RATE,
  createGeminiTranscriber,
  downsample48kTo16kPcm16,
  encodeWavPcm16,
  type TranscribeInteractionParams,
} from "./transcriber.js";
import { createVoiceFloorDetector } from "./voiceFloor.js";
import {
  OPUS_CHANNELS,
  OPUS_FRAME_SIZE,
  OPUS_SAMPLE_RATE,
  attachVoiceLogger,
  computePeakPcm16,
  type CapturedUtterance,
  type VoiceReceiverLike,
} from "./voiceLogger.js";
import { ignoreUnreadablePackets } from "./voiceReceiver.js";
import prism from "prism-media";

function createFakeReceiver() {
  const speaking = new EventEmitter();
  const streams = new Map<string, PassThrough>();
  let subscribeCalls = 0;

  const receiver: VoiceReceiverLike = {
    speaking,
    subscribe(userId, options) {
      assert.equal(options.end.behavior, EndBehaviorType.AfterSilence);
      subscribeCalls += 1;
      const existing = streams.get(userId);
      if (existing && !existing.destroyed) {
        return existing;
      }
      const stream = new PassThrough({ objectMode: true });
      streams.set(userId, stream);
      return stream;
    },
  };

  return {
    receiver,
    speaking,
    streams,
    getSubscribeCalls: () => subscribeCalls,
  };
}

function encodeSilenceAndToneFrames(frameCount = 3): Buffer[] {
  const encoder = new prism.opus.Encoder({
    rate: OPUS_SAMPLE_RATE,
    channels: OPUS_CHANNELS,
    frameSize: OPUS_FRAME_SIZE,
  });
  const encoded: Buffer[] = [];
  encoder.on("data", (chunk: Buffer) => encoded.push(chunk));

  const frameBytes = OPUS_FRAME_SIZE * OPUS_CHANNELS * 2;
  const tone = Buffer.alloc(frameBytes);
  for (let i = 0; i < OPUS_FRAME_SIZE; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / OPUS_SAMPLE_RATE) * 16_384);
    tone.writeInt16LE(sample, i * 2);
  }

  for (let i = 0; i < frameCount; i += 1) {
    encoder.write(tone);
  }
  encoder.destroy();
  return encoded;
}

test("parseSpeakerMap parses trimmed entries and rejects malformed input", () => {
  const map = parseSpeakerMap(" 111 = Aさん , 222=B=さん , ");
  assert.deepEqual([...map.entries()], [
    ["111", "Aさん"],
    ["222", "B=さん"],
  ]);
  assert.equal(parseSpeakerMap(undefined).size, 0);
  assert.throws(() => parseSpeakerMap("111"), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.match(err.message, /Expected "userId=label"/);
    assert.doesNotMatch(err.message, /111/);
    return true;
  });
  assert.throws(() => parseSpeakerMap("=Aさん"), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.match(err.message, /Both userId and label are required/);
    assert.doesNotMatch(err.message, /Aさん/);
    return true;
  });
});

test("loadConfig validates required variables, Gemini defaults, and redaction", () => {
  assert.throws(
    () => loadConfig({}),
    /DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID, GEMINI_API_KEY/,
  );
  assert.throws(
    () =>
      loadConfig({
        DISCORD_TOKEN: "t",
        DISCORD_CLIENT_ID: "c",
        DISCORD_GUILD_ID: "g",
        GEMINI_API_KEY: "k",
        SILENCE_TIMEOUT_MS: "50",
      }),
    /SILENCE_TIMEOUT_MS/,
  );

  const config = loadConfig({
    DISCORD_TOKEN: " tok ",
    DISCORD_CLIENT_ID: " cid ",
    DISCORD_GUILD_ID: " gid ",
    GEMINI_API_KEY: " key ",
    DEBUG_VOICE: "true",
  });
  assert.equal(config.discordToken, "tok");
  assert.equal(config.autoJoinVoice, true);
  assert.equal(config.discordVoiceChannelId, undefined);
  assert.equal(config.geminiApiKey, "key");
  assert.equal(config.geminiModel, "gemini-transcribe-1");
  assert.equal(config.geminiReplyModel, "gemini-3.5-flash-lite");
  assert.equal(config.geminiTtsModel, "gemini-3.8-flash-lite-tts");
  assert.equal(config.geminiTtsVoice, "Leda");
  assert.equal(config.ttsVolumePercent, 60);
  assert.equal(config.ttsLeadInMs, 100);
  assert.equal(config.replyDebounceMs, 250);
  assert.equal(config.replyMaxWaitMs, 4000);
  assert.equal(config.voiceQuietGapMs, 450);
  assert.equal(config.voiceHoldMaxMs, 4500);
  assert.equal(config.voiceBargeInMs, 700);
  assert.equal(config.characterPromptPath, "prompts/character.md");
  assert.equal(config.replyPromptPath, "prompts/system.md");
  assert.deepEqual(config.geminiLanguageCodes, ["ja-JP"]);
  assert.equal(config.silenceTimeoutMs, 500);
  assert.equal(config.debugVoice, true);

  assert.throws(
    () =>
      loadConfig({
        DISCORD_TOKEN: "t",
        DISCORD_CLIENT_ID: "c",
        DISCORD_GUILD_ID: "g",
        GEMINI_API_KEY: "k",
        REPLY_DEBOUNCE_MS: "50",
      }),
    /REPLY_DEBOUNCE_MS/,
  );
  assert.throws(
    () =>
      loadConfig({
        DISCORD_TOKEN: "t",
        DISCORD_CLIENT_ID: "c",
        DISCORD_GUILD_ID: "g",
        GEMINI_API_KEY: "k",
        REPLY_MAX_WAIT_MS: "100",
      }),
    /REPLY_MAX_WAIT_MS/,
  );

  assert.deepEqual(parseLanguageCodes("ja-JP, en-US"), ["ja-JP", "en-US"]);
  assert.deepEqual(parseLanguageCodes("auto"), []);

  assert.equal(
    redactConfigValues("tok / cid / gid / key", config),
    "[REDACTED] / [REDACTED] / [REDACTED] / [REDACTED]",
  );

  const manualConfig = loadConfig({
    DISCORD_TOKEN: "tok",
    DISCORD_CLIENT_ID: "cid",
    DISCORD_GUILD_ID: "gid",
    DISCORD_VOICE_CHANNEL_ID: " vid ",
    DISCORD_LOG_CHANNEL_ID: " lid ",
    AUTO_JOIN_VOICE: "false",
    GEMINI_API_KEY: "key",
  });
  assert.equal(manualConfig.autoJoinVoice, false);
  assert.equal(manualConfig.discordVoiceChannelId, "vid");
  assert.equal(manualConfig.discordLogChannelId, "lid");
  assert.equal(redactConfigValues("channel=vid log=lid", manualConfig), "channel=[REDACTED] log=[REDACTED]");
});

test("computePeakPcm16 handles full-scale negative sample and ignores trailing odd byte", () => {
  const buf = Buffer.alloc(5);
  buf.writeInt16LE(8192, 0);
  buf.writeInt16LE(-32768, 2);
  buf[4] = 0xff;
  assert.equal(computePeakPcm16(buf, 0), 1);
});

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

test("attachVoiceLogger decodes real Opus frames for two overlapping speakers independently", async () => {
  const { receiver, speaking, streams, getSubscribeCalls } = createFakeReceiver();
  const lines: string[] = [];
  const fixedNow = new Date("2026-12-20T00:00:00.000Z");

  const handle = attachVoiceLogger(receiver, {
    silenceTimeoutMs: 1000,
    resolveSpeakerName: (id) => (id === "u1" ? "Aさん" : id === "u2" ? "Bさん" : undefined),
    shouldIgnoreUser: (id) => id === "bot",
    writeLine: (line) => lines.push(line),
    now: () => fixedNow,
  });

  const frames = encodeSilenceAndToneFrames();
  assert.equal(frames.length, 3);
  const expectedOpusBytes = frames.reduce((sum, frame) => sum + frame.length, 0);
  const expectedPcmBytes = frames.length * OPUS_FRAME_SIZE * OPUS_CHANNELS * 2;

  speaking.emit("start", "bot");
  speaking.emit("start", "u1");
  speaking.emit("start", "u1"); // duplicate start while active should be ignored
  speaking.emit("start", "u2");

  assert.equal(getSubscribeCalls(), 2);

  for (const frame of frames) {
    streams.get("u1")!.write(frame);
  }
  // Discord 3-byte Opus silence frame
  const discordSilenceFrame = Buffer.from([0xf8, 0xff, 0xfe]);
  streams.get("u2")!.write(discordSilenceFrame);

  streams.get("u2")!.end();
  await flushAsync();
  streams.get("u1")!.end();
  await flushAsync();
  handle.stop();

  assert.equal(lines[0], "[2026-12-20T00:00:00.000Z] [START] Aさん (u1)");
  assert.equal(lines[1], "[2026-12-20T00:00:00.000Z] [START] Bさん (u2)");
  assert.equal(
    lines[2],
    `[2026-12-20T00:00:00.000Z] [END  ] Bさん (u2) duration=0.02s packets=1 opus=3B pcm=1920B peak=0.000`,
  );

  const u1End = lines[3];
  assert.ok(u1End);
  assert.match(
    u1End,
    new RegExp(
      `^\\[2026-12-20T00:00:00\\.000Z\\] \\[END  \\] Aさん \\(u1\\) duration=0\\.06s packets=3 opus=${expectedOpusBytes}B pcm=${expectedPcmBytes}B peak=0\\.[1-9]\\d{2}$`,
    ),
  );
});

test("attachVoiceLogger recovers after a corrupt Opus packet and handles stream errors without throwing", async () => {
  const { receiver, speaking, streams } = createFakeReceiver();
  const lines: string[] = [];
  const handle = attachVoiceLogger(receiver, {
    silenceTimeoutMs: 1000,
    resolveSpeakerName: () => "Aさん",
    writeLine: (line) => lines.push(line),
    now: () => new Date("2026-12-20T00:00:00.000Z"),
  });

  speaking.emit("start", "u1");
  const stream1 = streams.get("u1")!;
  stream1.write(Buffer.from([0x03, 0xff])); // malformed Opus TOC/frame count
  stream1.write(Buffer.from([0xf8, 0xff, 0xfe]));
  stream1.end();
  await flushAsync();

  assert.ok(lines.some((line) => line.includes("[WARN ] Aさん (u1) opus decode error:")));
  assert.ok(
    lines.some(
      (line) =>
        line.includes("[END  ] Aさん (u1)") &&
        line.includes("packets=2") &&
        line.includes("pcm=1920B") &&
        line.includes("decodeErrors=1"),
    ),
  );

  speaking.emit("start", "u1");
  const stream2 = streams.get("u1")!;
  stream2.destroy(new Error("decrypt boom"));
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(lines.some((line) => line.includes("[ERROR] Aさん (u1) stream error: decrypt boom")));
  assert.ok(lines.some((line) => line.includes("reason=stream-error")));

  handle.stop();
});

test("attachVoiceLogger emits voiced utterances, skips silence, and splits at maxUtterancePcmBytes", async () => {
  const { receiver, speaking, streams } = createFakeReceiver();
  const captured: CapturedUtterance[] = [];
  const bytesPerFrame = OPUS_FRAME_SIZE * OPUS_CHANNELS * 2; // 1920 bytes = 20ms

  const handle = attachVoiceLogger(receiver, {
    silenceTimeoutMs: 1000,
    resolveSpeakerName: () => "Aさん",
    writeLine: () => {},
    maxUtterancePcmBytes: bytesPerFrame * 12, // 0.24s
    onUtterance: (utterance) => captured.push(utterance),
    now: () => new Date("2026-12-20T00:00:00.000Z"),
  });

  // 15 frames of silence (0.30s) -> skipped because peak is 0
  speaking.emit("start", "u1");
  const silenceStream = streams.get("u1")!;
  for (let i = 0; i < 15; i += 1) {
    silenceStream.write(Buffer.from([0xf8, 0xff, 0xfe]));
  }
  silenceStream.end();
  await flushAsync();
  assert.equal(captured.length, 0);

  // 22 frames of tone (0.44s) -> splits into 12 frames (0.24s) + 10 frames (0.20s)
  const toneFrames = encodeSilenceAndToneFrames(22);
  speaking.emit("start", "u1");
  const toneStream = streams.get("u1")!;
  for (const frame of toneFrames) {
    toneStream.write(frame);
  }
  toneStream.end();
  await flushAsync();
  assert.equal(captured.length, 2);
  assert.equal(captured[0]!.pcm48kMono.length, bytesPerFrame * 12);
  assert.equal(captured[1]!.pcm48kMono.length, bytesPerFrame * 10);
  assert.ok(captured[0]!.peak > 0.1);

  // Active utterance stopped on shutdown should not emit
  speaking.emit("start", "u1");
  for (const frame of toneFrames.slice(0, 10)) {
    streams.get("u1")!.write(frame);
  }
  handle.stop();
  await flushAsync();
  assert.equal(captured.length, 2);
});

test("attachVoiceLogger ends an utterance on quiet audio even while packets keep arriving", async () => {
  const { receiver, speaking, streams } = createFakeReceiver();
  const captured: CapturedUtterance[] = [];
  const bytesPerFrame = OPUS_FRAME_SIZE * OPUS_CHANNELS * 2;
  const handle = attachVoiceLogger(receiver, {
    silenceTimeoutMs: 60,
    resolveSpeakerName: () => "Aさん",
    writeLine: () => {},
    onUtterance: (utterance) => captured.push(utterance),
  });
  const silence = Buffer.from([0xf8, 0xff, 0xfe]);
  speaking.emit("start", "u1");
  const stream = streams.get("u1")!;
  const sendSilence = async (count: number): Promise<void> => {
    for (let i = 0; i < count; i += 1) {
      stream.write(silence);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  await sendSilence(30);
  for (const frame of encodeSilenceAndToneFrames(20)) {
    stream.write(frame);
  }
  await sendSilence(30);
  assert.equal(captured.length, 1);
  assert.equal(stream.destroyed, false);
  // Leading silence is trimmed to a short preroll.
  assert.ok(captured[0]!.pcm48kMono.length <= bytesPerFrame * (20 + 10 + 30));
  assert.ok(captured[0]!.endedAt.getTime() - captured[0]!.startedAt.getTime() < 60);

  // The same open stream yields the next utterance too.
  for (const frame of encodeSilenceAndToneFrames(20)) {
    stream.write(frame);
  }
  stream.end();
  await flushAsync();
  assert.equal(captured.length, 2);
  handle.stop();
});

test("downsample48kTo16kPcm16, encodeWavPcm16, and createGeminiTranscriber produce valid WAV interaction requests", async () => {
  const pcm48k = Buffer.alloc(6 * 2);
  const samples = [300, 600, 900, -300, -600, -900];
  samples.forEach((value, idx) => pcm48k.writeInt16LE(value, idx * 2));

  const pcm16k = downsample48kTo16kPcm16(pcm48k);
  assert.equal(pcm16k.length, 4);
  assert.equal(pcm16k.readInt16LE(0), 600);
  assert.equal(pcm16k.readInt16LE(2), -600);

  const wav = encodeWavPcm16(pcm16k, TRANSCRIBE_SAMPLE_RATE, 1);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.readUInt32LE(4), 40);
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt32LE(24), 16_000);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(40), 4);
  assert.equal(wav.length, 48);

  const calls: TranscribeInteractionParams[] = [];
  const transcriber = createGeminiTranscriber({
    apiKey: "dummy-key",
    model: "gemini-transcribe-1",
    languageCodes: ["ja-JP"],
    createInteraction: async (params) => {
      calls.push(params);
      return { output_text: "  こんにちは\n世界  " };
    },
  });

  const text = await transcriber.transcribe(pcm48k);
  assert.equal(text, "こんにちは 世界");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.model, "gemini-transcribe-1");
  assert.equal(calls[0]!.store, false);
  assert.equal(calls[0]!.input[0]!.mime_type, "audio/wav");
  assert.equal(calls[0]!.input[0]!.data, wav.toString("base64"));
  assert.deepEqual(calls[0]!.generation_config, {
    transcription_config: { language_codes: ["ja-JP"] },
  });

  const autoTranscriber = createGeminiTranscriber({
    apiKey: "dummy-key",
    model: "gemini-transcribe-1",
    languageCodes: [],
    createInteraction: async (params) => {
      calls.push(params);
      return { output_text: "   " };
    },
  });
  assert.equal(await autoTranscriber.transcribe(pcm48k), "");
  assert.equal(calls[1]!.generation_config, undefined);
});

test("parseReplyText and createGeminiReplyGenerator handle replies and NO_REPLY", async () => {
  assert.equal(parseReplyText("NO_REPLY"), null);
  assert.equal(parseReplyText("  `NO_REPLY`。 "), null);
  assert.equal(parseReplyText("   "), null);
  assert.equal(parseReplyText(" こんにちは！\nいいね！ "), "こんにちは！ いいね！");

  const calls: ReplyInteractionParams[] = [];
  const generator = createGeminiReplyGenerator({
    apiKey: "dummy",
    model: "gemini-3.5-flash-lite",
    systemPrompt: "sys prompt",
    createInteraction: async (params) => {
      calls.push(params);
      return { output_text: calls.length === 1 ? "NO_REPLY" : "了解です！" };
    },
  });

  assert.equal(await generator.generate("hello"), null);
  assert.equal(await generator.generate("hello again"), "了解です！");
  assert.equal(calls[0]!.model, "gemini-3.5-flash-lite");
  assert.equal(calls[0]!.store, false);
  assert.equal(calls[0]!.system_instruction, "sys prompt");
  assert.equal(calls[0]!.input, "hello");
});

test("isSubstantiveUtterance separates short backchannels from full utterances", () => {
  assert.equal(isSubstantiveUtterance("うん。"), false);
  assert.equal(isSubstantiveUtterance("なるほど！"), false);
  assert.equal(isSubstantiveUtterance("そうだね"), false);
  assert.equal(isSubstantiveUtterance("ちょっと待って"), true);
  assert.equal(isSubstantiveUtterance("明日にしよう"), true);
});

test("createConversationResponder orders chronologically, highlights new utterances, drops superseded replies, and waits while speaker is busy", async () => {
  const prompts: string[] = [];
  const replies: string[] = [];
  let skips = 0;

  const responder = createConversationResponder({
    debounceMs: 25,
    maxWaitMs: 60,
    onReply: (reply) => {
      replies.push(reply);
      responder.recordSpokenReply(reply);
    },
    onSkip: () => {
      skips += 1;
    },
    onError: (err) => {
      throw err;
    },
    generator: {
      async generate(prompt) {
        prompts.push(String(prompt));
        return prompts.length === 1 ? null : "なるほど！";
      },
    },
  });

  // Add out of order (second utterance arrives before first finished transcribing)
  responder.addUtterance({
    speakerName: "B",
    text: "うん",
    timestamp: new Date("2026-12-20T00:00:02.000Z"),
  });
  responder.addUtterance({
    speakerName: "A",
    text: "テストだよ",
    timestamp: new Date("2026-12-20T00:00:01.000Z"),
  });

  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.equal(prompts.length, 1);
  assert.equal(skips, 1);
  assert.equal(replies.length, 0);
  const idxA = prompts[0]!.indexOf("09:00:01] A: テストだよ");
  const idxB = prompts[0]!.indexOf("09:00:02] B: うん");
  assert.ok(idxA >= 0 && idxB > idxA);

  // Continuous utterances faster than debounceMs must still trigger once maxWaitMs elapses
  for (let i = 0; i < 6; i += 1) {
    responder.addUtterance({
      speakerName: i % 2 === 0 ? "A" : "B",
      text: `発話${i}`,
      timestamp: new Date(Date.parse("2026-12-20T00:00:03.000Z") + i * 1000),
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  assert.ok(prompts.length >= 2);
  assert.ok(replies.includes("なるほど！"));

  // Second prompt's new-utterance section should exclude already-evaluated entries
  const latestSection = prompts[1]!.split("--- 最新の発話 ---")[1] ?? "";
  assert.doesNotMatch(latestSection, /テストだよ/);
  assert.match(latestSection, /発話0/);
  responder.stop();

  // Short backchannel mid-generation keeps the reply; substantive utterance discards it
  const followUpReplies: string[] = [];
  const followUpPrompts: string[] = [];
  let releaseCall!: (value: string) => void;
  let callCount = 0;

  const followUpResponder = createConversationResponder({
    debounceMs: 10,
    maxWaitMs: 50,
    onReply: (reply) => {
      followUpReplies.push(reply);
      followUpResponder.recordSpokenReply(reply);
    },
    onError: (err) => {
      throw err;
    },
    generator: {
      generate(prompt) {
        followUpPrompts.push(String(prompt));
        callCount += 1;
        if (callCount <= 2) {
          return new Promise<string>((resolve) => {
            releaseCall = resolve;
          });
        }
        return Promise.resolve("最新の返答");
      },
    },
  });

  followUpResponder.addUtterance({
    speakerName: "A",
    text: "最初",
    timestamp: new Date("2026-12-20T00:01:00.000Z"),
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(callCount, 1);

  followUpResponder.addUtterance({
    speakerName: "B",
    text: "うん。",
    timestamp: new Date("2026-12-20T00:01:01.000Z"),
  });
  releaseCall("最初の返答");
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.deepEqual(followUpReplies, ["最初の返答"]);
  // The backchannel belongs to what came before the reply: it is not answered again.
  assert.equal(callCount, 1);

  followUpResponder.addUtterance({
    speakerName: "A",
    text: "じゃあ次の話をしようか",
    timestamp: new Date(),
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(callCount, 2);
  assert.match(followUpPrompts[1]!, /あなた: 最初の返答/);
  assert.match(followUpPrompts[1]!, /B: うん。[\s\S]*--- 最新の発話 ---\n.*じゃあ次の話をしようか$/);

  followUpResponder.addUtterance({
    speakerName: "B",
    text: "やっぱり話題を変えよう",
    timestamp: new Date(),
  });
  releaseCall("捨てられる返答");
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.deepEqual(followUpReplies, ["最初の返答", "最新の返答"]);
  assert.doesNotMatch(followUpPrompts[2]!, /捨てられる返答/);
  followUpResponder.stop();

  // Does not evaluate while speaker is busy, and resumes immediately after notifySpeakerIdle (no cooldown)
  let speakerBusy = false;
  let gatedCalls = 0;
  const gatedResponder = createConversationResponder({
    debounceMs: 10,
    maxWaitMs: 20,
    isSpeakerBusy: () => speakerBusy,
    onReply: () => {
      speakerBusy = true;
    },
    onError: (err) => {
      throw err;
    },
    generator: {
      async generate() {
        gatedCalls += 1;
        return `reply-${gatedCalls}`;
      },
    },
  });

  gatedResponder.addUtterance({
    speakerName: "A",
    text: "1回目",
    timestamp: new Date("2026-12-20T00:02:00.000Z"),
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(gatedCalls, 1);

  gatedResponder.addUtterance({
    speakerName: "B",
    text: "再生中の発話",
    timestamp: new Date("2026-12-20T00:02:01.000Z"),
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(gatedCalls, 1);

  speakerBusy = false;
  gatedResponder.notifySpeakerIdle();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(gatedCalls, 2);
  gatedResponder.stop();
});

async function* asChunks(...chunks: Buffer[]): AsyncGenerator<Buffer> {
  yield* chunks;
}

async function readAll(chunks: AsyncIterable<Buffer>): Promise<Buffer> {
  const collected: Buffer[] = [];
  for await (const chunk of chunks) {
    collected.push(chunk);
  }
  return Buffer.concat(collected);
}

test("createPcm16To48kStereoResampler gives the same padded output wherever chunks are split", () => {
  const pcm24k = Buffer.alloc(50 * 2);
  for (let i = 0; i < 50; i += 1) {
    pcm24k.writeInt16LE(1000 * (i % 7), i * 2);
  }
  const whole = createPcm16To48kStereoResampler({ sampleRate: 24_000, channels: 1 });
  const expected = Buffer.concat([whole.push(pcm24k), whole.flush()]);
  assert.equal(expected.length, DISCORD_OUTPUT_FRAME_BYTES);
  assert.equal(expected.readInt16LE(0), 0);
  assert.equal(expected.readInt16LE(4), 500);
  assert.equal(expected.readInt16LE(6), 500);
  assert.equal(expected.readInt16LE(8), 1000);
  assert.equal(expected.readInt16LE(100 * 4), 0);

  for (const size of [1, 3, 8, 33]) {
    const split = createPcm16To48kStereoResampler({ sampleRate: 24_000, channels: 1 });
    const parts: Buffer[] = [];
    for (let offset = 0; offset < pcm24k.length; offset += size) {
      parts.push(split.push(pcm24k.subarray(offset, offset + size)));
    }
    parts.push(split.flush());
    assert.deepEqual(Buffer.concat(parts), expected);
  }
});

test("createGeminiSpeechSynthesizer streams audio deltas and rejects failed or empty streams", async () => {
  const calls: SpeechInteractionParams[] = [];
  let events: SpeechStreamEvent[] = [];
  const synthesizer = createGeminiSpeechSynthesizer({
    apiKey: "dummy",
    model: "gemini-3.8-flash-lite-tts",
    voice: "Kore",
    createInteraction: async (params) => {
      calls.push(params);
      return (async function* () {
        yield* events;
      })();
    },
  });

  const delta = { type: "audio", data: Buffer.alloc(480 * 2).toString("base64"), sample_rate: 24_000 };
  events = [
    { event_type: "step.start" },
    { event_type: "step.delta", delta },
    { event_type: "step.delta", delta },
  ];
  const pcm = await readAll(synthesizer.synthesize("こんにちは"));
  assert.equal(pcm.length, 2 * DISCORD_OUTPUT_FRAME_BYTES);
  assert.equal(calls[0]!.model, "gemini-3.8-flash-lite-tts");
  assert.equal(calls[0]!.store, false);
  assert.equal(calls[0]!.stream, true);
  assert.deepEqual(calls[0]!.response_format, { type: "audio", mime_type: "audio/l16" });
  assert.deepEqual(calls[0]!.generation_config, { speech_config: [{ voice: "Kore" }] });
  assert.equal(calls[0]!.input[0]!.content[0]!.text, "こんにちは");

  events = [{ event_type: "error", error: { message: "quota" } }];
  await assert.rejects(readAll(synthesizer.synthesize("a")), /quota/);
  events = [];
  await assert.rejects(readAll(synthesizer.synthesize("a")), /did not include audio/);
});

test("createVoiceSpeaker starts playback before synthesis finishes and reports mid-stream failures", async () => {
  let release!: () => void;
  const started: string[] = [];
  const errors: unknown[] = [];
  let received = 0;
  const speaker = createVoiceSpeaker({
    synthesizer: {
      async *synthesize() {
        yield Buffer.alloc(48_000);
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        throw new Error("stream broke");
      },
    },
    async playPcm(pcm) {
      for await (const chunk of pcm) {
        received += (chunk as Buffer).length;
      }
    },
    onStart: (text, synthesisMs) => {
      started.push(text);
      assert.ok(synthesisMs >= 0);
    },
    onError: (error) => errors.push(error),
  });
  speaker.speak("early");
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(started, ["early"]);
  assert.equal(received, 48_000);
  release();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.match(String(errors[0]), /stream broke/);
  assert.equal(speaker.isBusy(), false);
  speaker.stop();
});

test("createGeminiSpeechSynthesizer applies the configured volume and clips at full scale", async () => {
  const samples = Buffer.alloc(480 * 2);
  for (let index = 0; index < 480; index += 1) {
    samples.writeInt16LE(index % 2 === 0 ? 10_000 : -30_000, index * 2);
  }
  const synthesize = (volume: number): Promise<Buffer> =>
    readAll(
      createGeminiSpeechSynthesizer({
        apiKey: "dummy",
        model: "gemini-3.8-flash-lite-tts",
        voice: "Leda",
        volume,
        createInteraction: async () =>
          (async function* () {
            yield {
              event_type: "step.delta",
              delta: { type: "audio", data: samples.toString("base64"), sample_rate: 48_000 },
            };
          })(),
      }).synthesize("a"),
    );

  const quiet = await synthesize(0.5);
  assert.equal(quiet.readInt16LE(0), 5_000);
  assert.equal(quiet.readInt16LE(4), -15_000);
  const loud = await synthesize(2);
  assert.equal(loud.readInt16LE(0), 20_000);
  assert.equal(loud.readInt16LE(4), -32_768);
});

test("createVoiceSpeaker plays lead-in silence before the reply and skips it when there is no audio", async () => {
  const played: Buffer[] = [];
  let chunks: Buffer[] = [];
  const speaker = createVoiceSpeaker({
    synthesizer: {
      async *synthesize() {
        yield* chunks;
      },
    },
    async playPcm(pcm) {
      const parts: Buffer[] = [];
      for await (const chunk of pcm) {
        parts.push(chunk as Buffer);
      }
      played.push(Buffer.concat(parts));
    },
    leadInMs: 50,
    onError: (error) => assert.fail(String(error)),
  });

  chunks = [Buffer.alloc(DISCORD_OUTPUT_FRAME_BYTES, 1)];
  speaker.speak("a");
  await new Promise((resolve) => setTimeout(resolve, 15));
  // 50ms rounds up to three whole 20ms frames.
  const leadInBytes = 3 * DISCORD_OUTPUT_FRAME_BYTES;
  assert.equal(played[0]!.length, leadInBytes + DISCORD_OUTPUT_FRAME_BYTES);
  assert.ok(played[0]!.subarray(0, leadInBytes).every((byte) => byte === 0));
  assert.ok(played[0]!.subarray(leadInBytes).every((byte) => byte === 1));

  chunks = [];
  speaker.speak("b");
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(played.length, 1);
  speaker.stop();
});

test("ignoreUnreadablePackets drops padding-only packets and packets received before the DAVE keys", () => {
  const parsed: Buffer[] = [];
  const dave = { protocolVersion: 1, session: { ready: true } };
  const receiver = {
    voiceConnection: { state: { networking: { state: { dave } } } },
    // Stands in for transport decryption: the payload follows the clear-text header.
    decrypt: (buffer: Buffer) => buffer.subarray((buffer[0]! & 0x10) !== 0 ? 16 : 12),
    parsePacket(buffer: Buffer): Buffer | null {
      parsed.push(buffer);
      return buffer;
    },
  };
  ignoreUnreadablePackets(receiver);
  const packet = (firstByte: number, payload: number[]): Buffer =>
    Buffer.from([firstByte, 0x78, ...new Array<number>(10).fill(0), ...payload]);
  const parse = (buffer: Buffer) =>
    receiver.parsePacket.call(receiver, buffer, ...([] as unknown as []));

  assert.equal(parse(packet(0xa0, [0, 0, 3])), null);
  assert.equal(parsed.length, 0);
  // One 4-byte extension word: with padding only, then with two bytes of audio.
  const extension = [0xbe, 0xde, 0, 1, 1, 2, 3, 4];
  assert.equal(parse(packet(0xb0, [...extension, 0, 0, 3])), null);
  assert.equal(parsed.length, 0);
  const extended = packet(0xb0, [...extension, 9, 9, 0, 0, 3]);
  assert.equal(parse(extended), extended);
  const padded = packet(0xa0, [9, 9, 0, 2]);
  assert.equal(parse(padded), padded);
  const plain = packet(0x80, [9, 9, 9, 3]);
  assert.equal(parse(plain), plain);

  dave.session.ready = false;
  assert.equal(parse(plain), null);
  dave.protocolVersion = 0;
  assert.equal(parse(plain), plain);
});

test("createVoiceSpeaker plays sequentially, keeps only the latest queued reply, and stops cleanly", async () => {
  const synthesized: string[] = [];
  const played: string[] = [];
  const errors: unknown[] = [];
  let releaseFirstPlay!: () => void;
  let stopCalls = 0;

  const speaker = createVoiceSpeaker({
    synthesizer: {
      async *synthesize(text) {
        synthesized.push(text);
        if (text === "fail") {
          throw new Error("tts boom");
        }
        yield Buffer.from(text, "utf8");
      },
    },
    playPcm(pcm) {
      const label = String(pcm.read());
      played.push(label);
      if (label === "first") {
        return new Promise<void>((resolve) => {
          releaseFirstPlay = resolve;
        });
      }
      return Promise.resolve();
    },
    stopPlayback() {
      stopCalls += 1;
    },
    onError(error) {
      errors.push(error);
    },
  });

  speaker.speak("first");
  await flushAsync();
  speaker.speak("dropped");
  speaker.speak("latest");
  releaseFirstPlay();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(synthesized, ["first", "latest"]);
  assert.deepEqual(played, ["first", "latest"]);

  speaker.speak("fail");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(errors.length, 1);

  speaker.speak("after-error");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(played, ["first", "latest", "after-error"]);

  speaker.stop();
  assert.equal(stopCalls, 1);
  speaker.speak("ignored");
  await flushAsync();
  assert.equal(played.length, 3);
});

test("selectAutoJoinChannelId picks busiest non-AFK joinable channel and respects preferred or paused channel", () => {
  const candidates: VoiceChannelCandidate[] = [
    { id: "empty", position: 0, joinable: true, isAfk: false, humanCount: 0 },
    { id: "afk", position: 1, joinable: true, isAfk: true, humanCount: 5 },
    { id: "locked", position: 2, joinable: false, isAfk: false, humanCount: 4 },
    { id: "room-a", position: 3, joinable: true, isAfk: false, humanCount: 1 },
    { id: "room-b", position: 4, joinable: true, isAfk: false, humanCount: 2 },
  ];

  assert.equal(selectAutoJoinChannelId(candidates, undefined, null), "room-b");
  assert.equal(selectAutoJoinChannelId(candidates, undefined, "room-b"), "room-a");
  assert.equal(selectAutoJoinChannelId(candidates, "room-a", null), "room-a");
  assert.equal(selectAutoJoinChannelId(candidates, "room-a", "room-a"), null);
  assert.equal(selectAutoJoinChannelId(candidates, "empty", null), null);
});

test("loadSystemPrompt combines character profile and system prompt files", () => {
  const combined = loadSystemPrompt("prompts/character.md", "prompts/system.md");
  assert.match(combined, /ノア/);
  assert.match(combined, /NO_REPLY/);
  assert.ok(combined.indexOf("キャラクター設定") < combined.indexOf("返答するかの判断"));
});

test("createVoiceFloorDetector ignores isolated clicks, waits for quiet gap or times out, and triggers barge-in on sustained speech", async () => {
  let bargeIns = 0;
  const floor = createVoiceFloorDetector({
    peakThreshold: 0.025,
    quietGapMs: 40,
    maxHoldMs: 90,
    bargeInMs: 60,
    burstWindowMs: 50,
    bargeInResetGapMs: 30,
    onBargeIn: () => {
      bargeIns += 1;
    },
  });

  const t0 = Date.now();
  // Single isolated spike should not mark floor busy
  floor.recordFrame(0.5, t0);
  assert.equal(floor.isQuiet(t0), true);

  // Two frames within burstWindowMs mark floor busy until quietGapMs passes
  floor.recordFrame(0.5, t0 + 20);
  assert.equal(floor.isQuiet(t0 + 20), false);
  const acquired = await floor.waitForQuietFloor();
  assert.equal(acquired, true);

  // Sustained speech past maxHoldMs causes waitForQuietFloor to return false
  const start = Date.now();
  floor.recordFrame(0.3, start);
  floor.recordFrame(0.3, start + 1);
  const feeder = setInterval(() => floor.recordFrame(0.3), 15);
  const timedOut = await floor.waitForQuietFloor();
  clearInterval(feeder);
  assert.equal(timedOut, false);

  // Barge-in requires sustained speech during playback (short blip does not trigger)
  floor.setPlaying(true);
  const b0 = Date.now() + 200;
  floor.recordFrame(0.4, b0);
  floor.recordFrame(0.4, b0 + 20);
  floor.recordFrame(0.4, b0 + 40);
  assert.equal(bargeIns, 0);

  // Gap > bargeInResetGapMs resets streak
  floor.recordFrame(0.4, b0 + 120);
  floor.recordFrame(0.4, b0 + 140);
  floor.recordFrame(0.4, b0 + 160);
  floor.recordFrame(0.4, b0 + 180);
  floor.recordFrame(0.4, b0 + 200);
  assert.equal(bargeIns, 1);
  floor.stop();
});

test("createVoiceSpeaker drops prepared replies on busy-timeout or cancelPending, and interrupts active playback on barge-in", async () => {
  const drops: Array<[string, ReplyDropReason]> = [];
  const started: string[] = [];
  const endedInterrupted: boolean[] = [];
  let releaseFloor!: (ok: boolean) => void;
  let floorMode: "timeout" | "hold" | "immediate" = "timeout";

  const speaker = createVoiceSpeaker({
    synthesizer: {
      synthesize: (text) => asChunks(Buffer.from(text, "utf8")),
    },
    waitForFloor(signal) {
      if (floorMode === "timeout") {
        return Promise.resolve(false);
      }
      if (floorMode === "immediate") {
        return Promise.resolve(true);
      }
      return new Promise<boolean>((resolve) => {
        releaseFloor = resolve;
        signal.addEventListener("abort", () => resolve(false), { once: true });
      });
    },
    playPcm(_pcm, signal) {
      return new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    },
    onStart: (text) => started.push(text),
    onPlaybackEnd: (interrupted, text, playedMs) => {
      endedInterrupted.push(interrupted);
      assert.equal(text, "active-speech");
      assert.ok(playedMs >= 10 && playedMs < 1000);
    },
    onDrop: (text, reason) => drops.push([text, reason]),
    onError: (err) => {
      throw err;
    },
  });

  speaker.speak("no-gap");
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(drops, [["no-gap", "busy-timeout"]]);
  assert.deepEqual(started, []);

  floorMode = "hold";
  speaker.speak("old-idea");
  await new Promise((resolve) => setTimeout(resolve, 15));
  speaker.cancelPending();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(drops, [
    ["no-gap", "busy-timeout"],
    ["old-idea", "superseded"],
  ]);
  assert.ok(releaseFloor);

  floorMode = "immediate";
  speaker.speak("active-speech");
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(started, ["active-speech"]);
  assert.equal(speaker.interrupt(), true);
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(endedInterrupted, [true]);
  speaker.stop();
});

test("splitChatLogMessages formats timestamps, escapes fences, and splits within maxLength", () => {
  const messages = splitChatLogMessages(
    [
      "[2026-12-20T13:52:16.123Z] [BOT  ] ready ```test```",
      "[2026-12-20T13:52:17.000Z] [REPLY] second line",
    ],
    55,
  );
  assert.equal(messages.length, 2);
  assert.ok(messages[0]!.length <= 55);
  assert.ok(messages[1]!.length <= 55);
  assert.match(messages[0]!, /^```text\n\[13:52:16Z\] \[BOT  \] ready ``\u200b`test``\u200b`\n```$/);
  assert.match(messages[1]!, /^```text\n\[13:52:17Z\] \[REPLY\] second line\n```$/);

  const truncated = splitChatLogMessages(["[2026-12-20T13:52:17.000Z] [TEXT ] 1234567890abcdef"], 30);
  assert.equal(truncated.length, 1);
  assert.ok(truncated[0]!.length <= 30);
  assert.match(truncated[0]!, /…\n```$/);
});

test("createDiscordChatLogger filters noisy tags, buffers until ready, batches, and reports errors safely", async () => {
  let ready = false;
  const sent: string[] = [];
  const errors: unknown[] = [];

  const chatLogger = createDiscordChatLogger({
    flushIntervalMs: 15,
    maxBufferedLines: 2,
    canSend: () => ready,
    send: async (content) => {
      if (content.includes("boom")) {
        throw new Error("send failed");
      }
      sent.push(content);
    },
    onError: (err) => errors.push(err),
  });

  chatLogger.push("DEBUG", "[2026-12-20T00:00:00.000Z] [DEBUG] ignored");
  chatLogger.push("SKIP", "[2026-12-20T00:00:00.000Z] [SKIP ] ignored");
  chatLogger.push("TEXT", "[2026-12-20T00:00:00.000Z] [TEXT ] ignored");
  chatLogger.push("REPLY", "[2026-12-20T00:00:00.000Z] [REPLY] ignored");
  chatLogger.push("VOICE", "[2026-12-20T00:00:00.000Z] [VOICE] ignored");
  chatLogger.push("WARN", "[2026-12-20T00:00:00.000Z] [WARN ] ignored");
  chatLogger.pushFormattedLine("[2026-12-20T00:00:00.000Z] [START] ignored");
  chatLogger.push("BOT", "[2026-12-20T00:00:00.000Z] [BOT  ] oldest-dropped");
  chatLogger.push("BOT", "[2026-12-20T00:00:01.000Z] [BOT  ] registered commands");
  chatLogger.pushFormattedLine("[2026-12-20T00:00:02.000Z] [BOT  ] logged in");
  assert.equal(sent.length, 0);

  ready = true;
  chatLogger.notifyReady();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(sent.length, 1);
  assert.doesNotMatch(sent[0]!, /oldest-dropped|ignored/);
  assert.match(sent[0]!, /registered commands\n\[00:00:02Z\] \[BOT  \] logged in/);

  chatLogger.push("BOT", "[2026-12-20T00:00:03.000Z] [BOT  ] boom");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(errors.length, 1);
  chatLogger.stop();
});

test("attachVoiceLogger snapshots the newest audio of utterances that are still going on", async () => {
  const { receiver, speaking, streams } = createFakeReceiver();
  let nowMs = Date.parse("2026-12-20T00:00:00.000Z");
  const handle = attachVoiceLogger(receiver, {
    silenceTimeoutMs: 1000,
    resolveSpeakerName: () => "Aさん",
    writeLine: () => {},
    onUtterance: () => {},
    now: () => new Date(nowMs),
  });
  assert.deepEqual(handle.snapshotActiveSpeech(3, 300), []);

  speaking.emit("start", "u1");
  const stream = streams.get("u1")!;
  for (const frame of encodeSilenceAndToneFrames(5)) {
    stream.write(frame);
  }
  await flushAsync();

  const frameBytes = OPUS_FRAME_SIZE * OPUS_CHANNELS * 2;
  const [whole] = handle.snapshotActiveSpeech(3, 300);
  assert.equal(whole?.speaker, "Aさん (u1)");
  assert.equal(whole?.pcm48kMono.length, frameBytes * 5);
  const [tail] = handle.snapshotActiveSpeech(0.04, 300);
  assert.equal(tail?.pcm48kMono.length, frameBytes * 2);

  // A voice that stopped a while ago no longer overlaps anything.
  nowMs += 400;
  assert.deepEqual(handle.snapshotActiveSpeech(3, 300), []);

  handle.stop();
  assert.deepEqual(handle.snapshotActiveSpeech(3, 300), []);
});

test("createConversationResponder records where a reply was cut off and offers it again once", async () => {
  assert.equal(estimateSpokenText("アバターは青い髪がいいな。", 1200), "アバターは青");
  assert.equal(estimateSpokenText("うん。", 5000), "うん。");

  const prompts: string[] = [];
  let nowMs = Date.parse("2026-12-20T00:00:00.000Z");
  const responder = createConversationResponder({
    debounceMs: 5,
    unsaidTtlMs: 60_000,
    now: () => new Date(nowMs),
    generator: {
      async generate(input) {
        prompts.push(typeof input === "string" ? input : "");
        return null;
      },
    },
    onReply: () => {},
    onError: (error) => {
      throw error;
    },
  });
  const say = async (text: string): Promise<string> => {
    nowMs += 1000;
    responder.addUtterance({ speakerName: "A", text, timestamp: new Date(nowMs) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return prompts.at(-1)!;
  };

  // A reply that was said in full leaves nothing to return to.
  responder.recordSpokenReply("うん。");
  assert.equal(responder.recordInterruptedReply("うん。", 5000), null);
  assert.doesNotMatch(await say("それでね"), /言いかけて中断した発言/);

  responder.recordSpokenReply("アバターは青い髪がいいな。");
  assert.equal(responder.recordInterruptedReply("アバターは青い髪がいいな。", 1200), "アバターは青");
  const offered = await say("ていうわけで候補を作らせたんですよ");
  assert.match(offered, /あなた: アバターは青…（ここで割り込まれて中断した）/);
  assert.match(offered, /約 1 秒前、あなたは「アバターは青い髪がいいな。」と言おうとして、「アバターは青」のあたりで割り込まれて/);
  // It stays on offer while Noa keeps quiet.
  assert.match(await say("どれにしようかな"), /言いかけて中断した発言/);

  // Saying something uses up the offer, and a second cut is not remembered again.
  responder.recordSpokenReply("私は青い髪がいいな。");
  assert.equal(responder.recordInterruptedReply("私は青い髪がいいな。", 400), "私は");
  const afterRetry = await say("それでさ");
  assert.match(afterRetry, /あなた: 私は…（ここで割り込まれて中断した）/);
  assert.doesNotMatch(afterRetry, /言いかけて中断した発言/);

  // A cut-off reply expires, and fillers are never remembered.
  responder.recordSpokenReply("NORの形だね、こだわりを感じるよ。");
  responder.recordInterruptedReply("NORの形だね、こだわりを感じるよ。", 1000);
  nowMs += 61_000;
  assert.doesNotMatch(await say("ところで"), /言いかけて中断した発言/);
  responder.recordSpokenReply("ちょっと見てみるね。");
  responder.recordInterruptedReply("ちょっと見てみるね。", 600, false);
  assert.doesNotMatch(await say("えっと"), /言いかけて中断した発言/);

  responder.stop();
});

test("a reply is not said twice in a row, unless someone asks to hear it again", async () => {
  assert.equal(speechSimilarity("両手とも振るね。", "両手とも振るね POSE_BOTH_WAVE"), 1);
  assert.ok(speechSimilarity("ループしててごめん、気をつけるね。", "ループしててごめん、気を付けるね") >= 0.8);
  assert.ok(speechSimilarity("両手とも振るね。", "両手で振ってみたよ。") < 0.5);
  assert.ok(asksToRepeat("ごめん、もう一回言って"));
  assert.ok(asksToRepeat("今なんて言ったの"));
  assert.ok(!asksToRepeat("何回も同じこと言ってる"));
  assert.ok(isBackchannel("おお。"));
  assert.ok(!isBackchannel("ノア？"));
  assert.ok(!isBackchannel("それは違うと思うよ"));

  const spoken: string[] = [];
  const repeats: string[] = [];
  let answer = "両手とも振るね。 POSE_BOTH_WAVE";
  let calls = 0;
  const responder = createConversationResponder({
    debounceMs: 5,
    generator: {
      async generate() {
        calls += 1;
        return answer;
      },
    },
    onReply: (reply) => {
      spoken.push(reply);
      if (!/^[A-Z_ ]+$/.test(reply)) {
        responder.recordSpokenReply(reply.replace(/ POSE_\w+$/, ""));
      }
    },
    onRepeat: (reply) => repeats.push(reply),
    onError: (error) => {
      throw error;
    },
  });
  const say = async (text: string): Promise<void> => {
    responder.addUtterance({ speakerName: "hikalium", text, timestamp: new Date() });
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  await say("ノア、両手を振ってみて");
  assert.deepEqual(spoken, ["両手とも振るね。 POSE_BOTH_WAVE"]);
  // Cut off after everything but the full stop was heard: it counts as said and is not kept to be said again.
  assert.equal(responder.recordInterruptedReply("両手とも振るね。", 1500), "両手とも振るね");
  responder.notifySpeakerIdle();

  // The model says the same line again: the words are dropped, the pose is kept.
  await say("え、両手で振ってほしい");
  assert.deepEqual(spoken, ["両手とも振るね。 POSE_BOTH_WAVE", "POSE_BOTH_WAVE"]);
  assert.deepEqual(repeats, ["両手とも振るね。 POSE_BOTH_WAVE"]);

  // A word of agreement said under the reply is not answered at all.
  const callsBefore = calls;
  responder.addUtterance({ speakerName: "Asami", text: "おお。", timestamp: new Date(Date.now() - 1000) });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(calls, callsBefore);

  // Asked to say it again, the same line is allowed.
  await say("ごめんノア、今なんて言ったの？もう一回言って");
  assert.equal(spoken.at(-1), "両手とも振るね。 POSE_BOTH_WAVE");

  // A reply of which only the start was heard may be said again in full.
  answer = "ループしててごめん、気をつけるね。";
  await say("ノア、同じことを繰り返してるよ");
  assert.equal(spoken.at(-1), "ループしててごめん、気をつけるね。");
  assert.equal(responder.recordInterruptedReply("ループしててごめん、気をつけるね。", 1200), "ループしてて");
  responder.notifySpeakerIdle();
  await say("ごめん、かぶっちゃった、続けて");
  assert.equal(spoken.at(-1), "ループしててごめん、気をつけるね。");
  // But not a third time.
  responder.notifySpeakerIdle();
  await say("うんうん、わかったよノア");
  assert.equal(spoken.filter((line) => line === "ループしててごめん、気をつけるね。").length, 2);
  assert.equal(repeats.at(-1), "ループしててごめん、気をつけるね。");
  responder.stop();
});
