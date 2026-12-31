import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createChatFeed } from "./chatFeed.js";
import { formatFileShareStatus } from "./discord.js";
import {
  DEFAULT_POST_SPEECH,
  createGeminiFileWriter,
  createShareFolder,
  parseFileDirective,
  sanitizeGeneratedFileName,
  stripWrappingCodeFence,
  type FileRequest,
} from "./fileShare.js";
import { createConversationResponder, type ReplyInput } from "./responder.js";

test("parseFileDirective splits the spoken line from the directive", () => {
  assert.deepEqual(parseFileDirective("いいね"), { speech: "いいね", request: null });
  assert.deepEqual(parseFileDirective("水色のパーカーのやつ、貼るね。 POST_FILE F3"), {
    speech: "水色のパーカーのやつ、貼るね。",
    request: { kind: "post", refs: ["F3"] },
  });
  assert.deepEqual(parseFileDirective("貼るね。POST_FILE f1 S2 F1"), {
    speech: "貼るね。",
    request: { kind: "post", refs: ["F1", "S2"] },
  });
  assert.deepEqual(parseFileDirective("`POST_FILE S1`"), {
    speech: null,
    request: { kind: "post", refs: ["S1"] },
  });
  // A directive without anything that can be posted is dropped, and still not spoken.
  assert.deepEqual(parseFileDirective("貼るね。 POST_FILE ../.env"), {
    speech: "貼るね。",
    request: null,
  });
  assert.deepEqual(parseFileDirective("メモにするね。 WRITE_FILE memo.md 今日決めたことの箇条書き"), {
    speech: "メモにするね。",
    request: { kind: "write", name: "memo.md", description: "今日決めたことの箇条書き" },
  });
  assert.equal(parseFileDirective("POST_FILES はまだないよ").request, null);
});

test("generated file names cannot carry a path or an executable extension", () => {
  assert.equal(sanitizeGeneratedFileName("../../.env"), "env.txt");
  assert.equal(sanitizeGeneratedFileName("/etc/passwd"), "passwd.txt");
  assert.equal(sanitizeGeneratedFileName("hello.c"), "hello.c");
  assert.equal(sanitizeGeneratedFileName("まとめ.MD"), "まとめ.md");
  assert.equal(sanitizeGeneratedFileName("run.exe"), "run.txt");
  assert.equal(sanitizeGeneratedFileName("..."), "noa.txt");
  const viaDirective = parseFileDirective("書くね。 WRITE_FILE ..\\..\\secret.env 中身");
  assert.deepEqual(viaDirective.request, { kind: "write", name: "secret.txt", description: "中身" });
});

test("share folder offers only plain files directly inside it", async () => {
  const base = mkdtempSync(path.join(tmpdir(), "noa-share-"));
  try {
    const root = path.join(base, "share");
    mkdirSync(root);
    writeFileSync(path.join(base, "secret.txt"), "TOKEN");
    writeFileSync(path.join(root, "b.png"), "PNG");
    writeFileSync(path.join(root, "a.txt"), "hello");
    writeFileSync(path.join(root, ".env"), "TOKEN");
    writeFileSync(path.join(root, "empty.txt"), "");
    mkdirSync(path.join(root, "sub"));
    writeFileSync(path.join(root, "sub", "c.txt"), "nested");
    symlinkSync(path.join(base, "secret.txt"), path.join(root, "link.txt"));

    const folder = createShareFolder(root);
    assert.equal(folder.formatIndex(), "S1 a.txt（1KB） / S2 b.png（1KB）");
    assert.deepEqual(await folder.read("S1"), { name: "a.txt", bytes: Buffer.from("hello") });
    await assert.rejects(folder.read("S3"), /no file S3/);
    await assert.rejects(folder.read("../secret.txt"), /no file/);
    assert.equal(createShareFolder(path.join(base, "missing")).formatIndex(), null);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("file writer returns the bare file content", async () => {
  const inputs: string[] = [];
  const writer = createGeminiFileWriter({
    apiKey: "k",
    model: "m",
    characterPrompt: "CHARACTER",
    now: () => new Date("2026-12-31T15:30:00Z"),
    createInteraction: async (params) => {
      assert.match(params.system_instruction, /CHARACTER$/);
      assert.match(params.input, /2027年1月1日/);
      inputs.push(params.input);
      return { output_text: "```c\nint main(void) { return 0; }\n```" };
    },
  });
  const text = await writer.write({ name: "main.c", description: "空の main", conversation: "LOG" });
  assert.equal(text, "int main(void) { return 0; }");
  assert.match(inputs[0]!, /main\.c/);
  assert.match(inputs[0]!, /LOG/);
  assert.equal(stripWrappingCodeFence("a\n```\nb\n```\nc"), "a\n```\nb\n```\nc");
});

test("chat feed hands out attachment bytes and the newest channel", async () => {
  const feed = createChatFeed({
    fetchAttachment: async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    }),
  });
  assert.equal(feed.latestChannelId(), null);
  feed.upsertPost({
    id: "m1",
    channelId: "c1",
    channelName: "一般",
    authorName: "hikalium",
    text: "",
    timestamp: new Date(),
    attachments: [{ name: "a.png", url: "https://cdn.discordapp.com/a.png", size: 3 }],
  });
  assert.equal(feed.latestChannelId(), "c1");
  assert.deepEqual(await feed.readAttachment("F1"), { name: "a.png", bytes: Buffer.from([1, 2, 3]) });
  await assert.rejects(feed.readAttachment("F9"), /no attachment F9/);
});

test("file share status tells the model when it cannot post", () => {
  assert.match(formatFileShareStatus(null, null), /今は投稿できない/);
  const blocked = formatFileShareStatus({ channelName: "一般", missing: ["ファイルを添付"] }, null);
  assert.match(blocked, /今は投稿できない（#一般 で Discord の「ファイルを添付」権限/);
  const open = formatFileShareStatus({ channelName: "一般", missing: [] }, "S1 a.png（3KB）");
  assert.match(open, /投稿できる（投稿先: #一般）/);
  assert.match(open, /S1 a\.png/);
});

test("responder posts beside the speech and never speaks the directive", async () => {
  const inputs: ReplyInput[] = [];
  const events: string[] = [];
  const requests: FileRequest[] = [];
  let script: Array<string | null> = [];
  const makeResponder = (withShare: boolean) =>
    createConversationResponder({
      debounceMs: 5,
      generator: {
        async generate(input) {
          inputs.push(input);
          return script.shift() ?? null;
        },
      },
      ...(withShare ? { getFileShareStatus: () => "投稿できる（投稿先: #一般）" } : {}),
      onFileRequest: (request, conversation) => {
        assert.match(conversation, /会話ログ/);
        requests.push(request);
        events.push("file");
      },
      onReply: (reply) => events.push(`say:${reply}`),
      onSkip: () => events.push("skip"),
      onError: (error) => {
        throw error;
      },
    });
  const say = async (responder: ReturnType<typeof makeResponder>, text: string): Promise<void> => {
    responder.addUtterance({ speakerName: "A", text, timestamp: new Date() });
    await new Promise((resolve) => setTimeout(resolve, 30));
  };

  const responder = makeResponder(true);
  // An ordinary reply is one model call and posts nothing.
  script = ["いいね"];
  await say(responder, "今日は寒いね");
  assert.equal(inputs.length, 1);
  assert.match(String(inputs[0]), /ファイルの投稿/);
  assert.deepEqual(events, ["say:いいね"]);

  // Posting needs no extra model call before the speech.
  script = ["水色のやつ、貼るね。 POST_FILE F3"];
  await say(responder, "どれだっけ、もう一回見たい");
  assert.equal(inputs.length, 2);
  assert.deepEqual(events.slice(1), ["file", "say:水色のやつ、貼るね。"]);
  assert.deepEqual(requests, [{ kind: "post", refs: ["F3"] }]);

  script = ["WRITE_FILE memo.md 決めたこと"];
  await say(responder, "メモにして貼っておいて");
  assert.deepEqual(events.slice(3), ["file", `say:${DEFAULT_POST_SPEECH}`]);
  assert.deepEqual(requests[1], { kind: "write", name: "memo.md", description: "決めたこと" });

  script = ["POST_FILE"];
  await say(responder, "なんか貼ってみて");
  assert.deepEqual(events.slice(5), ["skip"]);
  responder.stop();

  // Without posting wired up the directive is dropped, and still not spoken.
  events.length = 0;
  requests.length = 0;
  const plain = makeResponder(false);
  script = ["貼るね。 POST_FILE F3"];
  await say(plain, "その画像貼ってくれる");
  assert.doesNotMatch(String(inputs.at(-1)), /ファイルの投稿/);
  assert.deepEqual(events, ["say:貼るね。"]);
  assert.deepEqual(requests, []);
  plain.stop();
});
