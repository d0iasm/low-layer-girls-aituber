import assert from "node:assert/strict";
import test from "node:test";
import {
  createCatchphraseLimiter,
  removeCatchphrase,
  toSpokenText,
  usesCatchphrase,
} from "./catchphrase.js";
import { formatConversationPrompt } from "./responder.js";

test("usesCatchphrase finds the phrase as a sentence of its own, not a quoted mention", () => {
  assert.equal(usesCatchphrase("それは真だね。ページテーブルのほうだった。"), true);
  assert.equal(usesCatchphrase("なるほど。それは偽だね"), true);
  assert.equal(usesCatchphrase("私の口癖は「それは真だね」だよ。"), false);
  assert.equal(usesCatchphrase("それは真面目だね。"), false);
  assert.equal(usesCatchphrase("うん、たしかに。"), false);
});

test("removeCatchphrase keeps the rest of the reply", () => {
  assert.equal(removeCatchphrase("それは真だね。ページテーブルのほうだった。"), "ページテーブルのほうだった。");
  assert.equal(removeCatchphrase("なるほど。それは偽だね、実装してないよ。"), "なるほど。実装してないよ。");
  assert.equal(removeCatchphrase("それは真だね。"), "うん、そうだね。");
  assert.equal(removeCatchphrase("それは偽だね"), "ううん、それは違うと思う。");
});

test("the limiter allows the phrase only after enough replies and enough time", () => {
  let nowMs = 0;
  const limiter = createCatchphraseLimiter({ minReplies: 3, minIntervalMs: 1000, now: () => nowMs });
  // Not available right after a start.
  assert.equal(limiter.isAvailable(), false);
  assert.match(limiter.describe(), /使えない/);
  assert.deepEqual(limiter.filter("それは真だね。いい案だと思う。"), {
    text: "いい案だと思う。",
    used: false,
    removed: true,
  });
  limiter.filter("うん。");
  limiter.filter("たしかに。");
  // Enough replies, but not enough time.
  assert.equal(limiter.isAvailable(), false);
  nowMs = 1000;
  assert.equal(limiter.isAvailable(), true);
  assert.match(limiter.describe(), /使ってもよい/);
  assert.deepEqual(limiter.filter("それは偽だね。そこは割り込みだよ。"), {
    text: "それは偽だね。そこは割り込みだよ。",
    used: true,
    removed: false,
  });
  // Using it starts the wait again.
  assert.equal(limiter.isAvailable(), false);
  nowMs = 5000;
  assert.equal(limiter.isAvailable(), false);
  assert.equal(limiter.filter("それは真だね。").text, "うん、そうだね。");
});

test("toSpokenText gives the lone words their readings and leaves other words alone", () => {
  assert.equal(toSpokenText("それは偽だね。"), "それはギだね。");
  assert.equal(toSpokenText("それは真だね。"), "それはシンだね。");
  assert.equal(toSpokenText("真か偽かで言うと偽。"), "シンかギかで言うとギ。");
  for (const text of ["偽物だよ。", "それは偽りだね。", "真偽を調べる。", "写真を貼るね。", "真ん中の真っ赤なやつ。", "真面目だね。"]) {
    assert.equal(toSpokenText(text), text);
  }
});

test("the conversation prompt ends with the catchphrase section when one is given", () => {
  const entry = { speakerName: "hikalium", text: "こんにちは", timestamp: new Date(0) };
  const args = [[entry], [entry], new Date(0), null, 450, undefined, null, undefined, undefined] as const;
  assert.doesNotMatch(formatConversationPrompt(...args), /口癖/);
  assert.match(formatConversationPrompt(...args, "今は口癖を使えない"), /--- 口癖 ---\n今は口癖を使えない$/);
});
