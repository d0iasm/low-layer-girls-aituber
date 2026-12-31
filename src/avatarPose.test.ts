import assert from "node:assert/strict";
import test from "node:test";
import { createAvatarFeed, createMouthObserver, type AvatarEvent } from "./avatarFeed.js";
import { parsePoseDirective } from "./avatarPose.js";

test("parsePoseDirective takes the pose out of the spoken line", () => {
  assert.deepEqual(parsePoseDirective("はーい、上げたよ。 POSE_RIGHT_UP"), {
    reply: "はーい、上げたよ。",
    pose: "RIGHT_UP",
  });
  assert.deepEqual(parsePoseDirective("やっほー。`pose_both_wave`"), { reply: "やっほー。", pose: "BOTH_WAVE" });
  assert.deepEqual(parsePoseDirective("POSE_DOWN"), { reply: "", pose: "DOWN" });
});

test("parsePoseDirective leaves other replies alone and never speaks an unknown pose", () => {
  assert.deepEqual(parsePoseDirective("ポーズって難しいね。"), { reply: "ポーズって難しいね。", pose: null });
  assert.deepEqual(parsePoseDirective("PURPOSE_RIGHT_UP は違う。"), {
    reply: "PURPOSE_RIGHT_UP は違う。",
    pose: null,
  });
  assert.deepEqual(parsePoseDirective("飛ぶね。 POSE_JUMP"), { reply: "飛ぶね。", pose: null });
});

test("the mouth observer sends the pose when the reply starts to play", () => {
  const feed = createAvatarFeed();
  const events: AvatarEvent[] = [];
  feed.subscribe((event) => events.push(event));
  const observer = createMouthObserver({ feed, getPositionMs: () => 0, text: "はーい。", pose: "RIGHT_UP" });
  assert.equal(events.length, 0);
  observer.start();
  observer.end();
  assert.deepEqual(events.slice(0, 2), [
    { type: "speech", speaking: true, text: "はーい。" },
    { type: "pose", pose: "RIGHT_UP" },
  ]);
});
