/**
 * Remembers when the bot last stopped, so that Noa can tell that she was just restarted.
 *
 * Only one event is ever produced, for the latest start. Restarts that follow each other closely
 * are counted in it, and its changes reach back to before the first of them.
 */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";
import { formatJapanDate, formatJapanTime } from "./japanTime.js";

export const RESTART_STATE_FILE = ".state/restart.json";
const HEARTBEAT_MS = 30_000;
/** Restarts at most this far apart count as one series. */
const SERIES_GAP_MS = 10 * 60_000;
const MAX_CHANGES = 6;
const GIT_TIMEOUT_MS = 2_000;

interface RestartState {
  startedAt: string;
  /** Updated while running, so that a crash still leaves a rough stop time. */
  lastSeenAt: string;
  stoppedCleanly: boolean;
  commit: string | null;
  series: { count: number; baseCommit: string | null };
}

export interface RestartEvent {
  at: Date;
  /** Null when nothing is known about an earlier run. */
  previous: { stoppedAt: Date; cleanly: boolean } | null;
  /** How many restarts followed each other closely, this one included. */
  count: number;
  /** Subjects of the commits since the version before the series, newest first; null when unknown. */
  changes: string[] | null;
}

export interface GitHistory {
  head(): Promise<string | null>;
  /** Commit subjects after `base`, newest first; null when they cannot be read. */
  subjectsSince(base: string): Promise<string[] | null>;
}

export interface RestartLog {
  readonly event: RestartEvent;
  /** Records a clean stop. */
  stop(): void;
}

export function createGitHistory(cwd: string): GitHistory {
  const git = async (...args: string[]): Promise<string | null> => {
    try {
      const { stdout } = await promisify(execFile)("git", args, { cwd, timeout: GIT_TIMEOUT_MS });
      return stdout.trim();
    } catch {
      return null;
    }
  };
  return {
    head: () => git("rev-parse", "HEAD"),
    async subjectsSince(base) {
      if (!/^[0-9a-f]{40,64}$/.test(base)) {
        return null;
      }
      const output = await git("log", "--no-merges", "--format=%s", `${base}..HEAD`);
      return output === null ? null : output.split("\n").filter((line) => line !== "");
    },
  };
}

function readState(path: string): RestartState | null {
  try {
    const state = JSON.parse(readFileSync(path, "utf8")) as RestartState;
    const valid =
      !Number.isNaN(Date.parse(state.startedAt)) &&
      !Number.isNaN(Date.parse(state.lastSeenAt)) &&
      Number.isInteger(state.series.count);
    return valid ? state : null;
  } catch {
    // Missing on the first run; a damaged file is treated the same way.
    return null;
  }
}

export async function startRestartLog(options: {
  statePath: string;
  git: GitHistory;
  now?: () => Date;
  onError: (error: unknown) => void;
}): Promise<RestartLog> {
  const now = options.now ?? (() => new Date());
  const at = now();
  const previous = readState(options.statePath);
  const commit = await options.git.head();

  // A series continues while each run was short, however long the bot was down in between.
  const continues =
    previous !== null &&
    previous.series.count > 0 &&
    at.getTime() - Date.parse(previous.startedAt) <= SERIES_GAP_MS;
  const series = {
    count: previous === null ? 0 : continues ? previous.series.count + 1 : 1,
    baseCommit: continues ? previous.series.baseCommit : (previous?.commit ?? null),
  };
  const changes =
    series.baseCommit === null ? null : await options.git.subjectsSince(series.baseCommit);

  const state: RestartState = {
    startedAt: at.toISOString(),
    lastSeenAt: at.toISOString(),
    stoppedCleanly: false,
    commit,
    series,
  };
  const save = (): void => {
    try {
      mkdirSync(dirname(options.statePath), { recursive: true });
      const temporaryPath = `${options.statePath}.tmp`;
      writeFileSync(temporaryPath, JSON.stringify(state));
      renameSync(temporaryPath, options.statePath);
    } catch (error: unknown) {
      // Knowing about restarts is a nicety: the bot keeps running without it.
      options.onError(error);
    }
  };
  save();
  const heartbeat = setInterval(() => {
    state.lastSeenAt = now().toISOString();
    save();
  }, HEARTBEAT_MS);
  heartbeat.unref();

  return {
    event: {
      at,
      previous:
        previous === null
          ? null
          : { stoppedAt: new Date(previous.lastSeenAt), cleanly: previous.stoppedCleanly },
      count: series.count,
      changes,
    },
    stop(): void {
      clearInterval(heartbeat);
      state.lastSeenAt = now().toISOString();
      state.stoppedCleanly = true;
      save();
    },
  };
}

function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) {
    return `約 ${seconds} 秒`;
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `約 ${minutes} 分`;
  }
  const hours = Math.floor(minutes / 60);
  return minutes % 60 === 0 ? `約 ${hours} 時間` : `約 ${hours} 時間 ${minutes % 60} 分`;
}

/** The event as one line of the conversation log, without its timestamp. */
export function formatRestartEvent(event: RestartEvent): string {
  const parts: string[] = [];
  if (event.previous === null) {
    parts.push("あなた（ノア）は起動した。前にいつ止まったかの記録はない");
  } else {
    const { stoppedAt, cleanly } = event.previous;
    const sameDay = formatJapanDate(stoppedAt) === formatJapanDate(event.at);
    const time = `${sameDay ? "" : `${formatJapanDate(stoppedAt)} `}${formatJapanTime(stoppedAt)}`;
    const down = formatDuration(event.at.getTime() - stoppedAt.getTime());
    parts.push(
      cleanly
        ? `あなた（ノア）は再起動した。${time} に止まり、${down}後に起き直した`
        : `あなた（ノア）は再起動した。${time} ごろ予期せず止まり、${down}後に起き直した`,
    );
  }
  if (event.count > 1) {
    parts.push(`短い間に続いた再起動の ${event.count} 回目`);
  }
  if (event.changes !== null) {
    const shown = event.changes.slice(0, MAX_CHANGES);
    const more = event.changes.length - shown.length;
    parts.push(
      shown.length === 0
        ? "プログラムの変更はない"
        : `プログラムの変更（開発記録の件名、新しい順）: ${shown.join(" / ")}${more > 0 ? ` / ほか ${more} 件` : ""}`,
    );
  }
  return parts.join("。");
}
