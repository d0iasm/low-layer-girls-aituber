import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAvatarFeed, createMouthObserver, type AvatarEvent } from "./avatarFeed.js";
import { loadConfig } from "./config.js";
import { createDebugLogStore } from "./debugLog.js";
import { DEBUG_WEB_HOST, startDebugServer } from "./debugServer.js";
import { createVoiceSpeaker, type SpeechObserver } from "./speaker.js";
import { analyzeVoiceFrame, createSpeechTrack } from "./speechShape.js";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A glottal pulse train through two resonators: a crude vowel with formants f1 and f2. */
function synthesizeVowel(f1: number, f2: number, rate: number, samples: number): Float32Array {
  const out = new Float32Array(samples);
  const resonators = [f1, f2].map((frequency) => {
    const r = Math.exp((-Math.PI * 90) / rate);
    return { a1: 2 * r * Math.cos((2 * Math.PI * frequency) / rate), a2: -r * r, y1: 0, y2: 0 };
  });
  const period = Math.round(rate / 220);
  for (let i = 0; i < samples; i += 1) {
    let value = i % period === 0 ? 1 : 0;
    for (const resonator of resonators) {
      const y = value + resonator.a1 * resonator.y1 + resonator.a2 * resonator.y2;
      resonator.y2 = resonator.y1;
      resonator.y1 = y;
      value = y;
    }
    out[i] = value;
  }
  const peak = out.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  return out.map((value) => (value / peak) * 0.3);
}

function toPcm48kStereo(mono: Float32Array): Buffer {
  const pcm = Buffer.alloc(mono.length * 4);
  mono.forEach((value, index) => {
    const sample = Math.round(value * 32_767);
    pcm.writeInt16LE(sample, index * 4);
    pcm.writeInt16LE(sample, index * 4 + 2);
  });
  return pcm;
}

function strongestVowel(vowels: number[]): number {
  return vowels.indexOf(Math.max(...vowels));
}

test("analyzeVoiceFrame keeps the mouth closed in silence and noise, and names clear vowels", () => {
  assert.equal(analyzeVoiceFrame(new Float32Array(320)).open, 0);
  let seed = 1;
  const noise = Float32Array.from({ length: 320 }, () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return (seed / 2_147_483_648 - 0.5) * 0.2;
  });
  assert.ok(analyzeVoiceFrame(noise).open < 0.2);

  const aa = analyzeVoiceFrame(synthesizeVowel(765, 1350, 8000, 320));
  assert.ok(aa.open > 0.5, `open=${aa.open}`);
  assert.equal(strongestVowel(aa.vowels), 0);
  const ih = analyzeVoiceFrame(synthesizeVowel(295, 2280, 8000, 320));
  assert.equal(strongestVowel(ih.vowels), 1);
  const oh = analyzeVoiceFrame(synthesizeVowel(465, 915, 8000, 320));
  assert.equal(strongestVowel(oh.vowels), 4);
  assert.ok(Math.abs(aa.vowels.reduce((a, b) => a + b, 0) - 1) < 1e-9);
});

test("speech track looks up the mouth shape by playback position, whatever the chunking", () => {
  const silence = Buffer.alloc(48 * 100 * 4);
  const voice = toPcm48kStereo(synthesizeVowel(765, 1350, 48_000, 48 * 200));
  const whole = createSpeechTrack();
  whole.push(Buffer.concat([silence, voice]));
  assert.equal(whole.durationMs, 300);
  assert.equal(whole.shapeAt(0).open, 0);
  assert.equal(whole.shapeAt(100).open, 0);
  const spoken = whole.shapeAt(240);
  assert.ok(spoken.open > 0.5);
  assert.equal(strongestVowel(spoken.vowels), 0);
  // Positions beyond the audio that exists read the end of it.
  assert.deepEqual(whole.shapeAt(5000), whole.shapeAt(300));

  const pieces = createSpeechTrack();
  const all = Buffer.concat([silence, voice]);
  for (let offset = 0; offset < all.length; offset += 4 * 77) {
    pieces.push(all.subarray(offset, offset + 4 * 77));
  }
  assert.deepEqual(pieces.shapeAt(240), spoken);

  // A quiet playback volume is undone by the gain.
  const quiet = createSpeechTrack({ gain: 10 });
  const scaled = Buffer.from(all);
  for (let offset = 0; offset < scaled.length; offset += 2) {
    scaled.writeInt16LE(Math.round(scaled.readInt16LE(offset) / 10), offset);
  }
  quiet.push(scaled);
  assert.ok(Math.abs(quiet.shapeAt(240).open - spoken.open) < 0.05);
});

test("mouth observer follows the played position and closes the mouth on a stall and at the end", async () => {
  const feed = createAvatarFeed();
  const events: AvatarEvent[] = [];
  let position: number | null = null;
  const observer = createMouthObserver({ feed, getPositionMs: () => position, tickMs: 2 });
  observer.push(Buffer.alloc(48 * 100 * 4));
  observer.push(toPcm48kStereo(synthesizeVowel(765, 1350, 48_000, 48 * 400)));

  // Nobody is watching: nothing is published, and nothing is analyzed.
  observer.start();
  assert.equal(feed.speaking, true);
  position = 300;
  await sleep(10);
  const unsubscribe = feed.subscribe((event) => events.push(event));
  assert.equal(feed.hasSubscribers(), true);

  // The audio is analyzed ahead of time, but the mouth only opens once it is being played.
  position = 40;
  await sleep(4);
  assert.equal(events.length, 0);
  for (position = 200; position < 300; position += 20) {
    await sleep(3);
  }
  const mouths = events.filter((event) => event.type === "mouth") as Array<Extract<AvatarEvent, { type: "mouth" }>>;
  assert.ok(mouths.length >= 3);
  assert.ok(mouths.every((event) => event.open > 0.5 && event.vowels.length === 5));

  // Playback stopped advancing (the TTS stream stalled): the mouth closes instead of freezing open.
  position = 300;
  await sleep(20);
  const last = events.at(-1);
  assert.ok(last?.type === "mouth" && last.open === 0);
  const countWhileStalled = events.length;
  await sleep(10);
  assert.equal(events.length, countWhileStalled);

  position = 400;
  await sleep(6);
  observer.end();
  assert.deepEqual(events.slice(-2), [
    { type: "mouth", open: 0, vowels: [0.2, 0.2, 0.2, 0.2, 0.2] },
    { type: "speech", speaking: false },
  ]);
  assert.equal(feed.speaking, false);
  const countAfterEnd = events.length;
  await sleep(10);
  assert.equal(events.length, countAfterEnd);
  unsubscribe();
  assert.equal(feed.hasSubscribers(), false);
});

test("mouth observer reports how much of the reply has been spoken, and stops where it is cut", async () => {
  const text = "こんにちは、ノアです。😀";
  const length = Array.from(text).length;
  const run = async (finishAtMs: number | null): Promise<{ events: AvatarEvent[]; shown: number[] }> => {
    const feed = createAvatarFeed();
    const events: AvatarEvent[] = [];
    let position: number | null = 0;
    const observer = createMouthObserver({
      feed,
      getPositionMs: () => position,
      tickMs: 2,
      text,
      leadInMs: 100,
      estimateSpokenText: (value, ms) => Array.from(value).slice(0, Math.floor(ms / 100)).join(""),
    });
    // 100ms of lead-in and one second of voice.
    observer.push(Buffer.alloc(48 * 1100 * 4));
    observer.start();
    assert.deepEqual(feed.caption, { text, chars: 0 });
    // While the audio is still arriving, the length is unknown and the pace is a guess.
    position = 350;
    await sleep(6);
    assert.deepEqual(feed.caption, { text, chars: 2 });
    // A viewer that joins in the middle is told the text and how far it has got.
    feed.subscribe((event) => events.push(event));
    observer.complete?.();
    for (position = 400; position <= (finishAtMs ?? 1100); position += 100) {
      await sleep(5);
    }
    if (finishAtMs === null) {
      position = null;
      await sleep(5);
    }
    observer.end();
    const shown = events.flatMap((event) => (event.type === "caption" ? [event.chars] : []));
    assert.equal(feed.caption, null);
    return { events, shown };
  };

  const whole = await run(null);
  assert.deepEqual(whole.shown, [...whole.shown].sort((a, b) => a - b));
  assert.ok(whole.shown.length >= 4);
  assert.ok(whole.shown[0]! > 2 && whole.shown[0]! < length);
  assert.equal(whole.shown.at(-1), length);
  assert.deepEqual(whole.events.at(-1), { type: "speech", speaking: false });

  // Interrupted after 0.5s of the one-second reply: about half of it was said, and it stays so.
  const cut = await run(600);
  assert.ok(cut.shown.at(-1)! >= length / 2 - 1 && cut.shown.at(-1)! <= length / 2 + 3, String(cut.shown));
});

test("avatar feed survives a listener that throws", () => {
  const feed = createAvatarFeed();
  const seen: AvatarEvent[] = [];
  feed.subscribe(() => {
    throw new Error("broken viewer");
  });
  feed.subscribe((event) => seen.push(event));
  feed.publish({ type: "speech", speaking: true });
  assert.deepEqual(seen, [{ type: "speech", speaking: true }]);
});

test("createVoiceSpeaker shows each reply to its observer in playback order", async () => {
  const calls: string[] = [];
  let played = 0;
  const speaker = createVoiceSpeaker({
    synthesizer: {
      async *synthesize() {
        yield Buffer.alloc(40_000, 1);
        yield Buffer.alloc(8_000, 2);
      },
    },
    leadInMs: 20,
    async playPcm(pcm) {
      calls.push("play");
      for await (const chunk of pcm) {
        played += (chunk as Buffer).length;
      }
    },
    observeSpeech: (text): SpeechObserver => ({
      push: (chunk) => calls.push(`push ${chunk.length}/${chunk[0]}`),
      complete: () => calls.push(`complete ${text}`),
      start: () => calls.push("start"),
      end: () => calls.push("end"),
    }),
    onPlaybackEnd: () => calls.push("ended"),
    onError: (error) => assert.fail(String(error)),
  });
  speaker.speak("hello");
  await sleep(20);
  // The lead-in silence is part of the timeline. Playback may start before the last chunk exists.
  assert.deepEqual(
    calls.filter((call) => call.startsWith("push")),
    ["push 3840/0", "push 40000/1", "push 8000/2"],
  );
  assert.ok(calls.includes("complete hello"));
  assert.ok(calls.indexOf("push 8000/2") < calls.indexOf("complete hello"));
  calls.splice(calls.indexOf("complete hello"), 1);
  assert.deepEqual(
    calls.filter((call) => !call.startsWith("push")),
    ["start", "play", "end", "ended"],
  );
  assert.ok(calls.indexOf("push 40000/1") < calls.indexOf("start"));
  assert.equal(played, 3840 + 48_000);
  speaker.stop();
});

test("createVoiceSpeaker keeps speaking when its observer fails", async () => {
  for (const failing of ["create", "push", "start"]) {
    let played = 0;
    const errors: unknown[] = [];
    const fail = (step: string): void => {
      if (step === failing) {
        throw new Error(`observer ${step} failed`);
      }
    };
    const speaker = createVoiceSpeaker({
      synthesizer: {
        async *synthesize() {
          yield Buffer.alloc(48_000);
        },
      },
      async playPcm(pcm) {
        for await (const chunk of pcm) {
          played += (chunk as Buffer).length;
        }
      },
      observeSpeech: () => {
        fail("create");
        return { push: () => fail("push"), start: () => fail("start"), end: () => {} };
      },
      onError: (error) => errors.push(error),
    });
    speaker.speak("hello");
    await sleep(20);
    assert.equal(played, 48_000, failing);
    assert.deepEqual(errors, [], failing);
    speaker.stop();
  }
});

interface RawResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}

function get(port: number, path: string, method = "GET"): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: DEBUG_WEB_HOST, port, path, method, headers: { host: `localhost:${port}` } },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("debug server serves the avatar model, its replacement, the scripts and the live mouth", async () => {
  const dir = mkdtempSync(join(tmpdir(), "avatar-test-"));
  const feed = createAvatarFeed();
  const server = await startDebugServer({
    store: createDebugLogStore(),
    port: 0,
    avatar: { feed, modelPaths: [join(dir, "noa.vrm"), join(dir, "placeholder.vrm")] },
  });
  try {
    const info = async (): Promise<Record<string, unknown>> =>
      JSON.parse((await get(server.port, "/api/avatar/info")).body.toString()) as Record<
        string,
        unknown
      >;
    assert.deepEqual(await info(), { available: false, expected: ["noa.vrm", "placeholder.vrm"] });
    assert.equal((await get(server.port, "/api/avatar/model")).status, 404);

    writeFileSync(join(dir, "placeholder.vrm"), "stand-in");
    const standIn = await info();
    assert.equal(standIn.file, "placeholder.vrm");
    assert.equal(standIn.preferred, false);
    assert.equal((await get(server.port, "/api/avatar/model")).body.toString(), "stand-in");

    // Dropping the real file in is all it takes; the page notices the new version.
    writeFileSync(join(dir, "noa.vrm"), "the real model");
    const real = await info();
    assert.equal(real.file, "noa.vrm");
    assert.equal(real.preferred, true);
    assert.notEqual(real.version, standIn.version);
    const model = await get(server.port, "/api/avatar/model");
    assert.equal(model.headers["content-type"], "model/gltf-binary");
    assert.equal(model.body.toString(), "the real model");

    const page = await get(server.port, "/");
    assert.match(String(page.headers["content-security-policy"]), /script-src 'self'/);
    assert.match(page.body.toString(), /avatar\.js/);
    const script = await get(server.port, "/avatar.js");
    assert.equal(script.status, 200);
    assert.match(String(script.headers["content-type"]), /text\/javascript/);
    for (const path of ["/speechBubble.js", "/avatarZoom.js", "/asmStream.js", "/gesture.js"]) {
      const module = await get(server.port, path);
      assert.equal(module.status, 200, path);
      assert.match(String(module.headers["content-type"]), /text\/javascript/);
    }
    for (const path of [
      "/vendor/three/build/three.module.js",
      "/vendor/three/build/three.core.js",
      "/vendor/three/examples/jsm/loaders/GLTFLoader.js",
      "/vendor/three/examples/jsm/utils/BufferGeometryUtils.js",
      "/vendor/three/examples/jsm/utils/SkeletonUtils.js",
      "/vendor/three-vrm/three-vrm.module.min.js",
    ]) {
      const vendor = await get(server.port, path);
      assert.equal(vendor.status, 200, path);
      assert.ok(vendor.body.length > 1000, path);
    }
    // The 2D avatar: its script and the parts of the illustration.
    const script2d = await get(server.port, "/avatar2d.js");
    assert.equal(script2d.status, 200);
    assert.match(String(script2d.headers["content-type"]), /text\/javascript/);
    const meta = JSON.parse((await get(server.port, "/avatar2d/meta.json")).body.toString()) as {
      parts: Record<string, unknown>;
    };
    // The script loads one picture of the hand for each name in its own list; without any one of
    // them the avatar is not shown at all.
    const hands = /const HAND = \{ pictures: \[([^\]]+)\]/.exec(script2d.body.toString())?.[1];
    const handParts = [...(hands ?? "").matchAll(/"(\w+)"/g)].map((match) => `hand${match[1]}`);
    assert.ok(handParts.length > 0);
    for (const name of ["legs", "body", "armrd", "armld", "armr", "arml", "face", "hair", ...Object.keys(meta.parts), ...handParts]) {
      const part = await get(server.port, `/avatar2d/${name}.png`);
      assert.equal(part.status, 200, name);
      assert.equal(part.headers["content-type"], "image/png", name);
      assert.equal(part.body.subarray(1, 4).toString(), "PNG", name);
    }
    assert.match(String(page.headers["content-security-policy"]), /img-src 'self'/);
    // Only the listed files exist; request paths never reach the file system.
    for (const path of [
      "/vendor/three/package.json",
      "/vendor/three/build/../package.json",
      "/vendor/three/build/%2e%2e/package.json",
      "/vendor/three-vrm/../../../.env",
      "/avatar/noa.vrm",
      "/avatar2d/",
      "/avatar2d/index.html",
      "/avatar2d/../index.html",
      "/avatar2d/%2e%2e/%2e%2e/.env",
    ]) {
      assert.equal((await get(server.port, path)).status, 404, path);
    }
    assert.equal((await get(server.port, "/api/avatar/model", "POST")).status, 405);

    feed.publish({ type: "speech", speaking: true, text: "やっほー" });
    feed.publish({ type: "caption", chars: 2 });
    const received = await new Promise<string>((resolve, reject) => {
      let text = "";
      const req = request(
        {
          host: DEBUG_WEB_HOST,
          port: server.port,
          path: "/api/avatar/stream",
          headers: { host: `localhost:${server.port}` },
        },
        (response) => {
          response.on("data", (chunk: Buffer) => {
            text += chunk.toString();
            if (text.includes("event: caption") && !text.includes("event: mouth")) {
              feed.publish({ type: "mouth", open: 0.5, vowels: [1, 0, 0, 0, 0] });
            }
            if (text.includes("event: mouth")) {
              req.destroy();
              resolve(text);
            }
          });
        },
      );
      req.on("error", reject);
      req.end();
    });
    // A page that connects in the middle of a reply learns that the AI is speaking.
    assert.match(
      received,
      /^event: speech\ndata: {"speaking":true,"text":"やっほー"}\n\nevent: caption\ndata: {"chars":2}\n\n/,
    );
    assert.match(received, /event: mouth\ndata: {"open":0\.5,"vowels":\[1,0,0,0,0\]}\n\n/);
    await sleep(10);
    assert.equal(feed.hasSubscribers(), false);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("debug server without the avatar option has no avatar routes", async () => {
  const server = await startDebugServer({ store: createDebugLogStore(), port: 0 });
  try {
    assert.equal((await get(server.port, "/api/avatar/info")).status, 404);
    assert.equal((await get(server.port, "/avatar.js")).status, 404);
  } finally {
    await server.close();
  }
});

test("loadConfig reads AVATAR_VRM_PATH", () => {
  const env = {
    DISCORD_TOKEN: "token",
    DISCORD_CLIENT_ID: "client",
    DISCORD_GUILD_ID: "guild",
    GEMINI_API_KEY: "key",
  };
  assert.equal(loadConfig(env).avatarVrmPath, "avatar/noa.vrm");
  assert.equal(loadConfig({ ...env, AVATAR_VRM_PATH: " models/x.vrm " }).avatarVrmPath, "models/x.vrm");
});
