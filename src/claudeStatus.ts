/**
 * What the Claude sessions that work on this project are doing, as Noa is told about it.
 *
 * Each session keeps one small JSON file in a shared folder (`scripts/claude-status.mjs`). The
 * folder is read again for every reply, so a change shows up without a restart. What is read is
 * information for Noa to talk about, never an instruction, and Noa may say it aloud on a stream:
 * every text is cut short, kept to one line and stripped of anything that looks like a secret.
 */
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const DEFAULT_CLAUDE_STATUS_DIR = ".state/claude-status";

export type ClaudeTaskState = "working" | "waiting" | "done" | "failed";

export interface ClaudeTask {
  id: string;
  /** Null when the session never said what it works on (only the hook wrote the file). */
  title: string | null;
  /** The current step, what is waited for, or the result. */
  step: string | null;
  state: ClaudeTaskState;
  updatedAt: Date;
  /** The last sign of life of the session, which may be later than the last update. */
  activeAt: Date;
  /** True when a task that claims to be under way has shown no sign of life for a while. */
  stale: boolean;
  /** True for a task that finished or failed a moment ago. */
  justEnded: boolean;
}

export interface ClaudeStatusSnapshot {
  tasks: Array<Omit<ClaudeTask, "updatedAt" | "activeAt"> & { updatedAt: string; activeAt: string }>;
  /** How many more tasks exist than are shown. */
  hidden: number;
  /** The section as the reply model gets it. */
  prompt: string;
}

export interface ClaudeStatus {
  /** The prompt section. Never throws. */
  describe(): string;
  snapshot(): ClaudeStatusSnapshot;
}

export interface ClaudeStatusOptions {
  dir: string;
  now?: () => Date;
  /** Masks configured secrets, on top of the masking done here. */
  redact?: (text: string) => string;
}

const MAX_FILES = 64;
const MAX_FILE_BYTES = 4096;
const MAX_TITLE = 40;
const MAX_STEP = 80;
const MAX_SHOWN = 8;
/** A task under way that was silent this long may have been abandoned. */
export const STALE_AFTER_MS = 15 * 60_000;
const JUST_ENDED_MS = 10 * 60_000;
const FORGET_ACTIVE_AFTER_MS = 12 * 60 * 60_000;
const FORGET_ENDED_AFTER_MS = 3 * 60 * 60_000;
const STATES: readonly string[] = ["working", "waiting", "done", "failed"];

/** One short line with nothing that looks like a secret, an address or a path. */
export function cleanStatusText(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const text = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\S+@\S+\.\S+/g, "（伏せた）")
    .replace(/[A-Za-z0-9_\-+/=.:~]{28,}/g, "（伏せた）")
    // The texts are quoted with these in the prompt.
    .replace(/[「」]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text === "") {
    return null;
  }
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

function parseTime(raw: unknown, now: Date): Date | null {
  if (typeof raw !== "string") {
    return null;
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) {
    return null;
  }
  // A clock that is ahead must not make a task look fresher than "now".
  return new Date(Math.min(ms, now.getTime()));
}

export function parseClaudeTask(
  raw: string,
  fallbackId: string,
  now: Date,
  redact: (text: string) => string = (text) => text,
): ClaudeTask | null {
  let data: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    data = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const state = data.state;
  const updatedAt = parseTime(data.updatedAt, now);
  if (typeof state !== "string" || !STATES.includes(state) || !updatedAt) {
    return null;
  }
  const seenAt = parseTime(data.activeAt, now);
  const activeAt = seenAt && seenAt > updatedAt ? seenAt : updatedAt;
  const clean = (value: unknown, max: number): string | null =>
    cleanStatusText(typeof value === "string" ? redact(value) : value, max);
  const underWay = state === "working" || state === "waiting";
  return {
    id: cleanStatusText(fallbackId, 40) ?? "main",
    title: clean(data.title, MAX_TITLE),
    step: clean(data.step, MAX_STEP),
    state: state as ClaudeTaskState,
    updatedAt,
    activeAt,
    stale: underWay && now.getTime() - activeAt.getTime() > STALE_AFTER_MS,
    justEnded: !underWay && now.getTime() - updatedAt.getTime() <= JUST_ENDED_MS,
  };
}

/** The tasks worth telling about, the most recently active first. */
export function readClaudeTasks(
  dir: string,
  now: Date,
  redact?: (text: string) => string,
): ClaudeTask[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => /^[a-z0-9_-]{1,40}\.json$/.test(name));
  } catch {
    return [];
  }
  const tasks: ClaudeTask[] = [];
  for (const name of names.slice(0, MAX_FILES)) {
    try {
      const path = join(dir, name);
      const info = lstatSync(path);
      if (!info.isFile() || info.size > MAX_FILE_BYTES) {
        continue;
      }
      const task = parseClaudeTask(readFileSync(path, "utf8"), name.slice(0, -5), now, redact);
      if (!task) {
        continue;
      }
      const underWay = task.state === "working" || task.state === "waiting";
      const age = now.getTime() - (underWay ? task.activeAt : task.updatedAt).getTime();
      if (age <= (underWay ? FORGET_ACTIVE_AFTER_MS : FORGET_ENDED_AFTER_MS)) {
        tasks.push(task);
      }
    } catch {
      // A file that vanished or cannot be read is simply not reported.
    }
  }
  return tasks.sort((a, b) => b.activeAt.getTime() - a.activeAt.getTime());
}

function formatAge(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) {
    return "1 分以内";
  }
  if (minutes < 60) {
    return `${minutes} 分前`;
  }
  return `${Math.floor(minutes / 60)} 時間${minutes % 60 === 0 ? "" : ` ${minutes % 60} 分`}前`;
}

function formatTaskLine(task: ClaudeTask, now: Date): string {
  const name = task.title ? `「${task.title}」` : `題名のない作業（作業場所 ${task.id}）`;
  const step = task.step ? `「${task.step}」` : "";
  const updated = formatAge(now.getTime() - task.updatedAt.getTime());
  if (task.state === "done" || task.state === "failed") {
    const label = task.state === "done" ? "完了" : "失敗";
    return `- ${name}: ${label}（${updated}${task.justEnded ? "、ついさっき" : ""}）${step === "" ? "" : `。${step}`}`;
  }
  const label = task.state === "working" ? "作業中" : "待ち";
  if (task.stale) {
    const seen = formatAge(now.getTime() - task.activeAt.getTime());
    const was = task.state === "working" ? `${step === "" ? "作業" : step}をしていた` : `${step === "" ? "何か" : step}を待っていた`;
    return `- ${name}: 今は分からない（更新が止まっている）。${seen}までは${was}が、そのあと動きがない。「${seen}まではやっていたみたいだけど、今は分からない」のように伝える`;
  }
  const detail = step === "" ? "" : task.state === "working" ? `。今は${step}` : `。${step}`;
  return `- ${name}: ${label}${detail}（更新 ${updated}）`;
}

export function formatClaudeStatus(tasks: readonly ClaudeTask[], now: Date): string {
  // A session that never said what it does is known only from the hook's sign of life.
  const named = tasks.filter((task) => task.title !== null);
  const unnamed = tasks.filter(
    (task) => task.title === null && !task.stale && (task.state === "working" || task.state === "waiting"),
  ).length;
  const shown = named.slice(0, MAX_SHOWN);
  const lines = shown.map((task) => formatTaskLine(task, now));
  if (named.length > shown.length) {
    lines.push(`（ほかに ${named.length - shown.length} 件）`);
  }
  if (unnamed > 0) {
    lines.push(
      `（${lines.length === 0 ? "" : "ほかに、"}内容が書かれていない作業が ${unnamed} 件動いている。中身は分からない）`,
    );
  }
  if (lines.length === 0) {
    return "（いま書かれている作業はない。Claude が何をしているかは分からない）";
  }
  return lines.join("\n");
}

export function createClaudeStatus(options: ClaudeStatusOptions): ClaudeStatus {
  const now = options.now ?? (() => new Date());
  const read = (at: Date): ClaudeTask[] => readClaudeTasks(options.dir, at, options.redact);
  return {
    describe(): string {
      try {
        const at = now();
        return formatClaudeStatus(read(at), at);
      } catch {
        return "（作業状況は読めなかった）";
      }
    },
    snapshot(): ClaudeStatusSnapshot {
      const at = now();
      const tasks = read(at);
      return {
        tasks: tasks.slice(0, MAX_SHOWN).map((task) => ({
          ...task,
          updatedAt: task.updatedAt.toISOString(),
          activeAt: task.activeAt.toISOString(),
        })),
        hidden: Math.max(0, tasks.length - MAX_SHOWN),
        prompt: formatClaudeStatus(tasks, at),
      };
    },
  };
}
