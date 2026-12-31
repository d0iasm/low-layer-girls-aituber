#!/usr/bin/env node
// Tells Noa what a Claude session is working on, by keeping one small JSON file per work area in
// a folder every git worktree of this repository shares (`.state/claude-status/` of the main
// checkout). The bot reads the folder for every reply; see `src/claudeStatus.ts`.
//
// No dependencies, and nothing here may fail a session: `touch` (used by the hook) is silent.
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const USAGE = `Claude の作業状況をノアに伝える（1 つの作業場所につき 1 件）

  node scripts/claude-status.mjs start "題名" ["今している手順"]   作業を始める
  node scripts/claude-status.mjs step  "今している手順"            手順が変わった
  node scripts/claude-status.mjs wait  "何を待っているか"          人の返事などを待つ
  node scripts/claude-status.mjs done  ["結果を一言"]              終わった
  node scripts/claude-status.mjs fail  ["理由を一言"]              できなかった
  node scripts/claude-status.mjs clear                             この作業場所の記録を消す
  node scripts/claude-status.mjs list                              全部の作業を表示する

  --id <名前>  作業場所の名前を指定する（既定は git worktree のフォルダ名）

書いた文はノアが配信で声に出すことがある。認証情報、個人情報、会話やファイルの中身は書かない。
題名は 40 文字、手順は 80 文字までで、長い英数字の並びやメールアドレスは伏せ字になる。`;

const MAX_TITLE = 40;
const MAX_STEP = 80;
const TOUCH_INTERVAL_MS = 20_000;
const PRUNE_AFTER_MS = 7 * 24 * 60 * 60_000;
const STATES = { start: "working", step: "working", wait: "waiting", done: "done", fail: "failed" };

// Where the session works. The hook names it on stdin, since its own directory may differ.
let workDir = process.cwd();

function git(args, cwd) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

/** The main checkout, which every worktree of the repository shares. */
function mainCheckout() {
  const common =
    git(["rev-parse", "--path-format=absolute", "--git-common-dir"], workDir) ??
    git(["rev-parse", "--path-format=absolute", "--git-common-dir"], dirname(new URL(import.meta.url).pathname));
  return common ? dirname(common) : null;
}

function statusDir() {
  if (process.env.CLAUDE_STATUS_DIR) {
    return resolve(process.env.CLAUDE_STATUS_DIR);
  }
  const main = mainCheckout();
  if (!main) {
    throw new Error("git リポジトリの中で実行するか、CLAUDE_STATUS_DIR を指定してください");
  }
  return join(main, ".state", "claude-status");
}

function workId(explicit) {
  const raw =
    explicit ??
    process.env.CLAUDE_STATUS_ID ??
    (() => {
      const top = git(["rev-parse", "--show-toplevel"], workDir);
      return top && top !== mainCheckout() ? basename(top) : "main";
    })();
  const id = raw.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return id === "" ? "main" : id;
}

/** One short line with nothing that looks like a secret, an address or a path. */
export function cleanText(raw, max) {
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
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

function readTask(path) {
  try {
    const task = JSON.parse(readFileSync(path, "utf8"));
    return task && typeof task === "object" ? task : null;
  } catch {
    return null;
  }
}

/** Replaces the file in one step, so that a reader never sees half of it. */
function writeTask(path, task) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(task, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

function prune(dir) {
  try {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (Date.now() - statSync(path).mtimeMs > PRUNE_AFTER_MS) {
        rmSync(path, { force: true });
      }
    }
  } catch {
    // Old files are only clutter.
  }
}

function main(argv) {
  const args = [];
  let explicitId;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--id") {
      explicitId = argv[++index];
    } else {
      args.push(argv[index]);
    }
  }
  const [command, first, second] = args;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    console.log(USAGE);
    return;
  }

  if (command === "touch" && !process.stdin.isTTY) {
    try {
      const cwd = JSON.parse(readFileSync(0, "utf8")).cwd;
      if (typeof cwd === "string" && cwd !== "") {
        workDir = cwd;
      }
    } catch {
      // Not called by a hook.
    }
  }
  const dir = statusDir();
  if (command === "list") {
    let names = [];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(".json"));
    } catch {
      // No folder yet.
    }
    const tasks = names.map((name) => readTask(join(dir, name))).filter(Boolean);
    tasks.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    if (tasks.length === 0) {
      console.log("（記録なし）");
    }
    for (const task of tasks) {
      console.log(`${task.id}\t${task.state}\t${task.updatedAt}\t${task.title ?? "（題名なし）"}${task.step ? ` / ${task.step}` : ""}`);
    }
    return;
  }

  const id = workId(explicitId);
  const path = join(dir, `${id}.json`);
  const now = new Date().toISOString();
  const previous = readTask(path);

  if (command === "clear") {
    rmSync(path, { force: true });
    return;
  }
  if (command === "touch") {
    // Called by the hook after each tool use: only says that the session is still at work.
    if (!previous) {
      writeTask(path, { v: 1, id, title: null, step: null, state: "working", startedAt: now, updatedAt: now, activeAt: now });
    } else if (Date.now() - Date.parse(previous.activeAt ?? previous.updatedAt ?? 0) > TOUCH_INTERVAL_MS) {
      writeTask(path, { ...previous, activeAt: now });
    }
    return;
  }
  if (!(command in STATES)) {
    throw new Error(`知らないコマンド: ${command}\n\n${USAGE}`);
  }
  if ((command === "start" || command === "step" || command === "wait") && !cleanText(first, MAX_STEP)) {
    throw new Error(`${command} には文が必要です\n\n${USAGE}`);
  }
  const started = command === "start";
  const task = {
    v: 1,
    id,
    title: started ? cleanText(first, MAX_TITLE) : (previous?.title ?? null),
    step: cleanText(started ? second : first, MAX_STEP),
    state: STATES[command],
    startedAt: started ? now : (previous?.startedAt ?? now),
    updatedAt: now,
    activeAt: now,
  };
  writeTask(path, task);
  prune(dir);
  console.log(`${id}: ${task.state} / ${task.title ?? "（題名なし）"}${task.step ? ` / ${task.step}` : ""}`);
}

const quiet = process.argv[2] === "touch";
try {
  main(process.argv.slice(2));
} catch (error) {
  if (!quiet) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
