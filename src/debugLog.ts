import { format } from "node:util";

export const DEFAULT_DEBUG_LOG_CAPACITY = 2000;

const LOG_LINE_PATTERN = /^\[(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)\] \[([A-Z]+)\s*\] ?(.*)$/s;

export type DebugLogStream = "stdout" | "stderr";

export interface DebugLogEntry {
  id: number;
  /** ISO 8601 (UTC) timestamp. */
  time: string;
  stream: DebugLogStream;
  /** Log tag such as `TEXT` or `REPLY`; empty for lines without the standard prefix. */
  tag: string;
  message: string;
}

export interface DebugLogStore {
  /** Identifies this process run; entry ids start over when it changes. */
  readonly epoch: string;
  append(stream: DebugLogStream, text: string): void;
  /** Returns buffered entries whose id is greater than `afterId`, oldest first. */
  since(afterId: number): DebugLogEntry[];
  subscribe(listener: (entry: DebugLogEntry) => void): () => void;
}

export interface DebugLogStoreOptions {
  capacity?: number;
  now?: () => Date;
}

export function parseLogLine(
  line: string,
  now: Date = new Date(),
): Pick<DebugLogEntry, "time" | "tag" | "message"> {
  const match = LOG_LINE_PATTERN.exec(line);
  if (!match) {
    return { time: now.toISOString(), tag: "", message: line };
  }
  return { time: match[1]!, tag: match[2]!, message: match[3]! };
}

export function createDebugLogStore(options: DebugLogStoreOptions = {}): DebugLogStore {
  const capacity = Math.max(1, options.capacity ?? DEFAULT_DEBUG_LOG_CAPACITY);
  const now = options.now ?? (() => new Date());
  const entries: DebugLogEntry[] = [];
  const listeners = new Set<(entry: DebugLogEntry) => void>();
  let nextId = 1;

  return {
    epoch: now().getTime().toString(36),
    append(stream, text): void {
      for (const line of text.split("\n")) {
        if (line.trim() === "") {
          continue;
        }
        const entry: DebugLogEntry = { id: nextId, stream, ...parseLogLine(line, now()) };
        nextId += 1;
        entries.push(entry);
        if (entries.length > capacity) {
          entries.splice(0, entries.length - capacity);
        }
        for (const listener of [...listeners]) {
          try {
            listener(entry);
          } catch {
            // A broken subscriber must never break logging.
          }
        }
      }
    },
    since(afterId): DebugLogEntry[] {
      const first = entries[0];
      if (!first || afterId < first.id) {
        return [...entries];
      }
      return entries.slice(afterId - first.id + 1);
    },
    subscribe(listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

type ConsoleMethod = "log" | "info" | "debug" | "warn" | "error";

const CAPTURED_METHODS: ReadonlyArray<readonly [ConsoleMethod, DebugLogStream]> = [
  ["log", "stdout"],
  ["info", "stdout"],
  ["debug", "stdout"],
  ["warn", "stderr"],
  ["error", "stderr"],
];

/**
 * Mirrors everything written through `console` into the store while keeping the
 * original output (and therefore the journal) unchanged. Returns a restore function.
 */
export function installConsoleCapture(
  store: DebugLogStore,
  target: Pick<Console, ConsoleMethod> = console,
): () => void {
  const originals = new Map<ConsoleMethod, (...args: unknown[]) => void>();
  for (const [method, stream] of CAPTURED_METHODS) {
    const original = target[method] as (...args: unknown[]) => void;
    originals.set(method, original);
    target[method] = (...args: unknown[]): void => {
      original.apply(target, args);
      try {
        store.append(stream, format(...args));
      } catch {
        // Never let the debug view interfere with real logging.
      }
    };
  }
  return () => {
    for (const [method, original] of originals) {
      target[method] = original;
    }
  };
}
