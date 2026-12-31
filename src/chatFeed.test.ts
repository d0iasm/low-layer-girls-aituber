import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyAttachment,
  createChatFeed,
  normalizeAttachmentRef,
  type ChatContentPart,
} from "./chatFeed.js";
import { loadConfig } from "./config.js";
import { formatChatChannelList, hasMessageContentAccess } from "./discord.js";
import {
  createConversationResponder,
  formatConversationPrompt,
  parseAttachmentNotes,
  parseChatLookRequest,
  type ReplyInput,
} from "./responder.js";

const CDN = "https://cdn.discordapp.com/attachments/1/2";

function fakeFetch(calls: string[], body: (url: string) => Buffer | null) {
  return async (url: string) => {
    calls.push(url);
    const bytes = body(url);
    return {
      ok: bytes !== null,
      status: bytes === null ? 404 : 200,
      arrayBuffer: async () => {
        const copy = new Uint8Array(bytes ?? Buffer.alloc(0));
        return copy.buffer as ArrayBuffer;
      },
    };
  };
}

test("classifyAttachment and ref parsing", () => {
  assert.equal(classifyAttachment("a.png", "image/png").kind, "image");
  assert.equal(classifyAttachment("a.JPG", null).mimeType, "image/jpeg");
  assert.equal(classifyAttachment("doc.pdf", "application/pdf").kind, "pdf");
  assert.equal(classifyAttachment("message.txt", "text/plain; charset=utf-8").kind, "text");
  assert.equal(classifyAttachment("main.rs", null).kind, "text");
  assert.equal(classifyAttachment("model.vrm", "application/octet-stream").kind, "other");
  assert.equal(normalizeAttachmentRef("f03"), "F3");
  assert.equal(normalizeAttachmentRef("12"), "F12");
  assert.equal(normalizeAttachmentRef("x1"), null);

  assert.deepEqual(parseChatLookRequest("SEE_CHAT F1 F2"), ["F1", "F2"]);
  assert.deepEqual(parseChatLookRequest("「see_chat f3, 3、F4」"), ["F3", "F4"]);
  assert.deepEqual(parseChatLookRequest("SEE_CHAT"), []);
  assert.equal(parseChatLookRequest("1 枚目がいいな"), null);
  assert.equal(parseChatLookRequest("SEE_CHATTER F1"), null);
});

test("chat feed lists recent posts, prefetches images, and loads attachments on request", async () => {
  const calls: string[] = [];
  let nowMs = Date.parse("2026-12-31T12:00:00.000Z");
  const feed = createChatFeed({
    maxPosts: 3,
    maxAgeMs: 60 * 60 * 1000,
    now: () => new Date(nowMs),
    fetchAttachment: fakeFetch(calls, (url) => {
      if (url.endsWith("a.png")) return Buffer.from("PNG-A");
      if (url.endsWith("notes.txt")) return Buffer.from("アバターの\nメモ");
      return null;
    }),
  });
  assert.equal(feed.formatIndex(), null);

  feed.upsertPost({
    id: "m1",
    channelName: "main",
    authorName: "hikalium",
    text: "アバター候補\nだよ",
    timestamp: new Date(nowMs - 60_000),
    attachments: [
      { name: "a.png", url: `${CDN}/a.png`, contentType: "image/png", size: 2048, width: 512, height: 768 },
      { name: "notes.txt", url: `${CDN}/notes.txt`, contentType: "text/plain", size: 20 },
      { name: "noa.vrm", url: `${CDN}/noa.vrm`, contentType: null, size: 5_000_000 },
      { name: "evil.png", url: "https://example.com/evil.png", contentType: "image/png", size: 10 },
    ],
  });
  await new Promise((resolve) => setImmediate(resolve));
  // Only images on Discord's CDN are prefetched.
  assert.deepEqual(calls, [`${CDN}/a.png`]);

  const index = feed.formatIndex()!;
  assert.match(index, /^\[20:59:00\] #main hikalium: アバター候補 だよ ［添付: F1 a\.png（画像 512x768, 2KB）/);
  assert.match(index, /F2 notes\.txt（テキストファイル, 1KB）/);
  assert.match(index, /F3 noa\.vrm（開けない形式, 4\.8MB）/);

  const parts = await feed.loadAttachments(["F1", "F2", "F3", "F4", "F9"]);
  assert.deepEqual(parts[1], {
    type: "image",
    data: Buffer.from("PNG-A").toString("base64"),
    mime_type: "image/png",
  });
  const texts = parts.filter((part): part is ChatContentPart & { type: "text" } => part.type === "text");
  assert.ok(texts.some((part) => part.text.includes("アバターの\nメモ")));
  assert.ok(texts.some((part) => part.text.startsWith("F3") && part.text.includes("開けない")));
  assert.ok(texts.some((part) => part.text.startsWith("F4") && part.text.includes("読み込めなかった")));
  assert.ok(texts.some((part) => part.text.startsWith("F9") && part.text.includes("見つからない")));
  // The image came from the prefetch cache, and the off-Discord URL was never requested.
  assert.deepEqual(calls, [`${CDN}/a.png`, `${CDN}/notes.txt`]);

  // A remembered description shows up in the index and marks the attachment as seen.
  assert.deepEqual(feed.refsWithoutNote(["F1", "F2", "F9"]), ["F1", "F2"]);
  feed.setNote("F1", "青い髪の\nショートヘア");
  feed.setNote("F9", "存在しない");
  assert.deepEqual(feed.refsWithoutNote(["F1", "F2"]), ["F2"]);
  assert.match(feed.formatIndex()!, /F1 a\.png（画像 512x768, 2KB）〔見た内容: 青い髪の ショートヘア〕/);
  assert.deepEqual(
    [...parseAttachmentNotes("F1: 青い髪。F12 とは別。 F2：赤い髪\nF3 : 緑")],
    [["F1", "青い髪。F12 とは別。"], ["F2", "赤い髪"], ["F3", "緑"]],
  );

  // No refs means the newest post that has attachments.
  const newest = await feed.loadAttachments([]);
  assert.equal(newest.filter((part) => part.type === "image").length, 1);

  // An edit keeps the refs of attachments that stay; old and surplus posts drop out.
  const kept = feed.upsertPost({
    id: "m1",
    channelName: "main",
    authorName: "hikalium",
    text: "編集した",
    timestamp: new Date(nowMs - 60_000),
    attachments: [{ name: "a.png", url: `${CDN}/a.png`, contentType: "image/png", size: 2048 }],
  });
  assert.deepEqual(kept.map((entry) => entry.ref), ["F1"]);
  for (const id of ["m2", "m3", "m4"]) {
    feed.upsertPost({
      id,
      channelName: "main",
      authorName: "Asami",
      text: id,
      timestamp: new Date(nowMs),
      attachments: [],
    });
  }
  assert.doesNotMatch(feed.formatIndex()!, /編集した/);
  feed.removePost("m2");
  assert.doesNotMatch(feed.formatIndex()!, /m2/);
  nowMs += 2 * 60 * 60 * 1000;
  assert.equal(feed.formatIndex(), null);
});

test("responder opens attachments only when the model asks, and never speaks the request", async () => {
  const inputs: ReplyInput[] = [];
  const replies: string[] = [];
  const looks: string[][] = [];
  const fillers: string[][] = [];
  const remembered: string[][] = [];
  let skips = 0;
  let script: Array<string | null> = [];
  const makeResponder = (withChat: boolean) =>
    createConversationResponder({
      debounceMs: 5,
      generator: {
        async generate(input) {
          inputs.push(input);
          return script.shift() ?? null;
        },
      },
      ...(withChat
        ? {
            chatContext: {
              formatIndex: () => "[12:00:00Z] hikalium: 候補 ［添付: F1 a.png（画像, 2KB）］",
              resolveRefs: (refs: readonly string[]) => refs.filter((ref) => ref === "F1"),
              rememberLook: (refs: readonly string[]) => {
                remembered.push([...refs]);
              },
              loadAttachments: async (refs: readonly string[]) => {
                looks.push([...refs]);
                return [{ type: "image", data: "QUJD", mime_type: "image/png" }] as ChatContentPart[];
              },
            },
          }
        : {}),
      onChatLookStart: (refs) => fillers.push([...refs]),
      onReply: (reply) => replies.push(reply),
      onSkip: () => {
        skips += 1;
      },
      onError: (error) => {
        throw error;
      },
    });
  const say = async (responder: ReturnType<typeof makeResponder>, text: string): Promise<void> => {
    responder.addUtterance({ speakerName: "A", text, timestamp: new Date() });
    await new Promise((resolve) => setTimeout(resolve, 30));
  };

  const responder = makeResponder(true);
  // An ordinary reply takes a single model call and still sees the index of posts.
  script = ["いいね"];
  await say(responder, "今日は寒いね");
  assert.equal(inputs.length, 1);
  assert.match(String(inputs[0]), /チャット投稿/);
  assert.match(String(inputs[0]), /F1 a\.png/);
  assert.deepEqual(replies, ["いいね"]);
  assert.deepEqual(looks, []);

  // A look request triggers a second call that carries the attachment.
  script = ["SEE_CHAT F1", "1 枚目が好き"];
  await say(responder, "ノア、貼った画像どれがいい？");
  assert.deepEqual(looks, [["F1"]]);
  assert.deepEqual(fillers, [["F1"]]);
  assert.deepEqual(remembered, [["F1"]]);
  assert.equal(inputs.length, 3);
  const second = inputs[2] as ChatContentPart[];
  assert.ok(Array.isArray(second));
  assert.ok(second.some((part) => part.type === "image"));
  assert.deepEqual(replies, ["いいね", "1 枚目が好き"]);

  // Asking for an attachment that does not exist still gets an answer, without the filler or a download.
  script = ["SEE_CHAT F7", "まだ見えてないよ"];
  await say(responder, "ノア、もう一個貼ったやつも見てくれる？");
  assert.deepEqual(looks, [["F1"]]);
  assert.equal(fillers.length, 1);
  assert.equal(replies.at(-1), "まだ見えてないよ");
  replies.pop();

  // A second look request in a row is dropped instead of spoken.
  script = ["SEE_CHAT F1", "SEE_CHAT F1"];
  await say(responder, "もう一回見てくれる？");
  assert.equal(replies.length, 2);
  assert.equal(skips, 1);
  responder.stop();

  // Without a chat feed the request is still never spoken.
  const plain = makeResponder(false);
  script = ["SEE_CHAT F1"];
  await say(plain, "ノア、これ見てほしいな");
  assert.equal(replies.length, 2);
  assert.equal(skips, 2);
  plain.stop();

  assert.match(
    formatConversationPrompt([], [], new Date("2026-12-31T15:30:00Z"), null),
    /2027年1月1日金曜日 00:30:00/,
  );
  assert.doesNotMatch(formatConversationPrompt([], [], new Date(), null), /チャット投稿/);
  assert.match(formatConversationPrompt([], [], new Date(), null, 450, null), /見える投稿はまだない/);

  const hiddenFeed = createChatFeed();
  hiddenFeed.upsertPost({
    id: "h1",
    channelName: "一般",
    authorName: "hikalium",
    text: "",
    timestamp: new Date(),
    attachments: [],
    hidden: true,
  });
  assert.match(hiddenFeed.formatIndex()!, /#一般 hikalium:（中身が見えない投稿/);
  assert.deepEqual(hiddenFeed.resolveRefs(["F1"]), []);
});

test("formatChatChannelList names the channels the AI can read", () => {
  assert.equal(
    formatChatChannelList([
      { name: "一般", kind: "text", current: false },
      { name: "main", kind: "voice", current: true },
    ]),
    "あなたが読めるチャンネル: #一般（テキストチャンネル） / #main（ボイスチャンネル付属のチャット、いま参加中）",
  );
  assert.equal(formatChatChannelList([]), "あなたが読めるチャンネル: なし");
});

test("message content access and chat channel config", () => {
  assert.equal(hasMessageContentAccess(0), false);
  assert.equal(hasMessageContentAccess(1 << 19), true);
  assert.equal(hasMessageContentAccess(1 << 18), true);
  assert.equal(hasMessageContentAccess(1 << 15), false);

  const base = { DISCORD_TOKEN: "t", DISCORD_CLIENT_ID: "c", DISCORD_GUILD_ID: "g", GEMINI_API_KEY: "k" };
  assert.deepEqual(loadConfig(base).discordChatChannelIds, []);
  assert.deepEqual(
    loadConfig({ ...base, DISCORD_CHAT_CHANNEL_IDS: " 1, 2 ," }).discordChatChannelIds,
    ["1", "2"],
  );
});
