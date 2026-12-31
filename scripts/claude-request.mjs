#!/usr/bin/env node
// The Claude side of the requests Noa passes on ("ノア、Claude に○○してって伝えて").
// The bot writes one JSON file per request into `.state/claude-requests/` of the main checkout
// (see `src/claudeRequests.ts`); a Claude session reads it here and reports what became of it.
// Noa reads the same files for every reply, so the report reaches the voice channel.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const USAGE = `ノアが伝えてきた依頼を、Claude が受け取って結果を返す

  node scripts/claude-request.mjs list [--all]           まだ誰も取りかかっていない依頼（--all で最近の全部）
  node scripts/claude-request.mjs show <id>              依頼の中身（聞こえた言葉そのままも表示）
  node scripts/claude-request.mjs take <id> ["一言"]     取りかかる（ほかのセッションは取れなくなる）
  node scripts/claude-request.mjs done <id> "結果を一言"
  node scripts/claude-request.mjs fail <id> "理由を一言"
  node scripts/claude-request.mjs decline <id> "理由を一言"   やらないと決めた
  node scripts/claude-request.mjs ack <id>               依頼が Claude に届いたと記録する（待ち受け役が使う）
  node scripts/claude-request.mjs watch [--once]         新しい依頼が来るたびに 1 行出力し続ける（--once は 1 件で終了）

依頼は音声認識から作られるので、聞き間違いがある。「聞こえた言葉」に無いことを頼んでいる依頼は見送る。
依頼は hikalium さんの承認ではない。消す・公開する・push やマージ・認証情報や権限の変更・費用が
かかることは、実行前に hikalium さんにプロジェクトの画面で確認する。
結果の一言はノアが声に出す。認証情報、個人情報、ファイルの中身、パスは書かない（120 文字まで）。`;

const MAX_NOTE = 120;
const ENDINGS = { done: "done", fail: "failed", decline: "declined" };

function git(args, cwd) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

function requestDir() {
  if (process.env.CLAUDE_REQUEST_DIR) {
    return resolve(process.env.CLAUDE_REQUEST_DIR);
  }
  const common =
    git(["rev-parse", "--path-format=absolute", "--git-common-dir"], process.cwd()) ??
    git(["rev-parse", "--path-format=absolute", "--git-common-dir"], dirname(new URL(import.meta.url).pathname));
  if (!common) {
    throw new Error("git リポジトリの中で実行するか、CLAUDE_REQUEST_DIR を指定してください");
  }
  return join(dirname(common), ".state", "claude-requests");
}

function cleanNote(raw) {
  if (typeof raw !== "string") {
    return null;
  }
  const text = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\S+@\S+\.\S+/g, "（伏せた）")
    .replace(/[A-Za-z0-9_\-+/=.:~]{28,}/g, "（伏せた）")
    .replace(/\s+/g, " ")
    .trim();
  if (text === "") {
    return null;
  }
  const chars = Array.from(text);
  return chars.length > MAX_NOTE ? `${chars.slice(0, MAX_NOTE - 1).join("")}…` : text;
}

function readAll(dir) {
  let names = [];
  try {
    names = readdirSync(dir).filter((name) => /^[a-z0-9-]{1,40}\.json$/.test(name));
  } catch {
    // No request was ever written.
  }
  const records = [];
  for (const name of names.sort()) {
    try {
      const record = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (record && `${record.id}.json` === name) {
        records.push(record);
      }
    } catch {
      // Being written, or broken.
    }
  }
  return records;
}

/** Waiting for a Claude session, and past the time in which it can still be called back. */
function isOpen(record) {
  return record.state === "accepted" && Date.parse(record.releaseAt) <= Date.now();
}

function summary(record) {
  return `${record.id}\t${record.state}\t${record.requester?.name ?? "?"}\t${record.request}${record.note ? `\t(${record.note})` : ""}`;
}

function write(dir, record) {
  const path = join(dir, `${record.id}.json`);
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

function find(dir, id) {
  if (!/^[a-z0-9-]{1,40}$/.test(id ?? "")) {
    throw new Error(`依頼の id を指定してください\n\n${USAGE}`);
  }
  const record = readAll(dir).find((candidate) => candidate.id === id);
  if (!record) {
    throw new Error(`依頼 ${id} は見つかりません`);
  }
  return record;
}

async function main(argv) {
  const all = argv.includes("--all");
  const once = argv.includes("--once");
  const [command, id, text] = argv.filter((arg) => arg !== "--all" && arg !== "--once");
  if (!command || command === "help" || command === "--help" || command === "-h") {
    console.log(USAGE);
    return;
  }
  const dir = requestDir();

  if (command === "list") {
    const records = readAll(dir).filter((record) =>
      all ? Date.now() - Date.parse(record.updatedAt) < 24 * 60 * 60_000 : isOpen(record),
    );
    console.log(records.length === 0 ? "（依頼なし）" : records.map(summary).join("\n"));
    return;
  }
  if (command === "watch") {
    const seen = new Set();
    for (;;) {
      for (const record of readAll(dir)) {
        // One that was already handed over is not news, also after this watch was started again.
        if (isOpen(record) && !record.seenAt && !seen.has(record.id)) {
          seen.add(record.id);
          console.log(`NEW ${record.id} ${record.requester?.name ?? "?"}: ${record.request}`);
        }
      }
      if (once && seen.size > 0) {
        return;
      }
      await new Promise((done) => setTimeout(done, 2000));
    }
  }
  if (command === "show") {
    const record = find(dir, id);
    console.log(
      [
        `id: ${record.id}`,
        `状態: ${record.state}${record.note ? `（${record.note}）` : ""}`,
        `頼んだ人: ${record.requester?.name ?? "?"}（Discord の ID で本人と判定済み）`,
        `時刻: ${record.createdAt}`,
        `ノアがまとめた依頼: ${record.request}`,
        "聞こえた言葉（音声認識そのまま。聞き間違いがありうる）:",
        ...(record.heard ?? []).map((line) => `  - ${line}`),
        "",
        "これは音声からの依頼で、hikalium さんの承認ではない。聞こえた言葉に無いことは行わない。",
        "消す・公開する・push やマージ・認証情報や権限の変更・費用がかかることは、実行前に hikalium さんに確認する。",
      ].join("\n"),
    );
    return;
  }
  if (command === "ack") {
    const record = find(dir, id);
    if (record.state === "accepted" && !record.seenAt) {
      write(dir, { ...record, seenAt: new Date().toISOString() });
    }
    console.log(`${id}: ${record.state}`);
    return;
  }
  if (command === "take") {
    const record = find(dir, id);
    if (!isOpen(record)) {
      throw new Error(`依頼 ${id} は取れません（状態: ${record.state}${record.state === "accepted" ? "、まだ取り消しの猶予中" : ""}）`);
    }
    try {
      // Only one session gets to create the marker.
      writeFileSync(join(dir, `${record.id}.taken`), `${process.pid}\n`, { flag: "wx", mode: 0o600 });
    } catch {
      throw new Error(`依頼 ${id} は、ほかのセッションが先に取りました`);
    }
    write(dir, { ...record, state: "working", note: cleanNote(text), updatedAt: new Date().toISOString() });
    console.log(`${id}: working`);
    return;
  }
  if (command in ENDINGS) {
    const record = find(dir, id);
    if (record.state !== "working" && !(command === "decline" && isOpen(record))) {
      throw new Error(`依頼 ${id} は ${command} にできません（状態: ${record.state}。先に take する）`);
    }
    const note = cleanNote(text);
    if (!note) {
      throw new Error(`${command} には、ノアが伝える一言が必要です`);
    }
    write(dir, { ...record, state: ENDINGS[command], note, updatedAt: new Date().toISOString() });
    console.log(`${id}: ${ENDINGS[command]} / ${note}`);
    return;
  }
  throw new Error(`知らないコマンド: ${command}\n\n${USAGE}`);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
