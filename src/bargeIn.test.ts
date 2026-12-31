import assert from "node:assert/strict";
import test from "node:test";
import { createBargeInConfirmer, isNonSpeechTranscript } from "./bargeIn.js";

test("isNonSpeechTranscript treats empty and laughter-only transcripts as non-speech", () => {
  for (const text of ["", "  ", "ははは", "あはははは！", "ふふっ。", "ハハハ、ハハ", "(笑)", "（笑い声）", "www", "Hahaha"]) {
    assert.equal(isNonSpeechTranscript(text), true, text);
  }
  for (const text of ["はい。", "ていうわけで", "ははは、それはないわ", "ちょっと待って", "うん"]) {
    assert.equal(isNonSpeechTranscript(text), false, text);
  }
});

function createHarness(transcripts: Record<string, string | Error>) {
  const state = { playbackId: 1 as number | null, interrupts: 0 };
  const events: string[] = [];
  const pending: Array<() => void> = [];
  const confirmer = createBargeInConfirmer({
    snapshotActiveSpeech: () =>
      Object.keys(transcripts).map((speaker) => ({
        userId: speaker,
        speaker,
        pcm48kMono: Buffer.from(speaker),
      })),
    transcribe: (pcm) =>
      new Promise<string>((resolve, reject) => {
        pending.push(() => {
          const result = transcripts[pcm.toString()]!;
          if (result instanceof Error) {
            reject(result);
          } else {
            resolve(result);
          }
        });
      }),
    getPlaybackId: () => state.playbackId,
    interrupt: () => {
      if (state.playbackId === null) {
        return false;
      }
      state.interrupts += 1;
      state.playbackId = null;
      return true;
    },
    onYield: (reason) => events.push(`yield:${reason}`),
    onIgnore: (speakers) => events.push(`ignore:${speakers.join("+")}`),
  });
  const release = (): void => {
    for (const run of pending.splice(0)) {
      run();
    }
  };
  return { state, events, confirmer, release, pending };
}

test("createBargeInConfirmer keeps talking over laughter and checks again later", async () => {
  const { state, events, confirmer, release, pending } = createHarness({ A: "", B: "あははは" });

  const first = confirmer.handleSustainedVoice();
  // A second trigger while the first check is running starts no extra transcription.
  await confirmer.handleSustainedVoice();
  assert.equal(pending.length, 2);
  release();
  await first;
  assert.deepEqual(events, ["ignore:A+B"]);
  assert.equal(state.interrupts, 0);

  const second = confirmer.handleSustainedVoice();
  assert.equal(pending.length, 2);
  release();
  await second;
  assert.deepEqual(events, ["ignore:A+B", "ignore:A+B"]);
});

test("createBargeInConfirmer yields when anyone is talking, or when it cannot tell", async () => {
  const speech = createHarness({ A: "ははは", B: "ていうわけで" });
  const check = speech.confirmer.handleSustainedVoice();
  speech.release();
  await check;
  assert.deepEqual(speech.events, ["yield:speech"]);
  assert.equal(speech.state.interrupts, 1);

  const failed = createHarness({ A: new Error("boom") });
  const failedCheck = failed.confirmer.handleSustainedVoice();
  failed.release();
  await failedCheck;
  assert.deepEqual(failed.events, ["yield:unconfirmed"]);

  const noAudio = createHarness({});
  await noAudio.confirmer.handleSustainedVoice();
  assert.deepEqual(noAudio.events, ["yield:speech"]);
});

test("createBargeInConfirmer leaves a later reply alone when the checked one already ended", async () => {
  const { state, events, confirmer, release } = createHarness({ A: "ちょっと待って" });
  const check = confirmer.handleSustainedVoice();
  state.playbackId = 2;
  release();
  await check;
  assert.deepEqual(events, []);
  assert.equal(state.interrupts, 0);

  state.playbackId = null;
  await confirmer.handleSustainedVoice();
  assert.deepEqual(events, []);
});
