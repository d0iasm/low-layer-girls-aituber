export const DISCORD_CHAT_LOG_TAGS = new Set(["BOT"]);

export const DEFAULT_CHAT_LOG_FLUSH_MS = 1200;
export const MAX_DISCORD_MESSAGE_LENGTH = 2000;
const DEFAULT_MAX_BUFFERED_LINES = 50;
const CODE_BLOCK_PREFIX = "```text\n";
const CODE_BLOCK_SUFFIX = "\n```";
const CODE_BLOCK_OVERHEAD = CODE_BLOCK_PREFIX.length + CODE_BLOCK_SUFFIX.length;
const ISO_TIMESTAMP_PREFIX = /^\[\d{4}-\d{2}-\d{2}T(\d{2}:\d{2}:\d{2})\.\d{3}Z\]/;
const LOG_TAG_PATTERN = /^\[[^\]]+\] \[([A-Z]+)\s*\]/;

export interface DiscordChatLoggerOptions {
  canSend: () => boolean;
  send: (content: string) => Promise<void>;
  onError: (error: unknown) => void;
  flushIntervalMs?: number;
  maxBufferedLines?: number;
  maxMessageLength?: number;
}

export interface DiscordChatLogger {
  push(tag: string, formattedLine: string): void;
  pushFormattedLine(formattedLine: string): void;
  notifyReady(): void;
  flush(): Promise<void>;
  stop(): void;
}

function sanitizeLine(line: string): string {
  return line
    .replace(ISO_TIMESTAMP_PREFIX, "[$1Z]")
    .replaceAll("```", "``\u200b`")
    .trimEnd();
}

export function extractLogTag(formattedLine: string): string | null {
  const match = LOG_TAG_PATTERN.exec(formattedLine);
  return match?.[1] ?? null;
}

export function splitChatLogMessages(
  lines: readonly string[],
  maxLength = MAX_DISCORD_MESSAGE_LENGTH,
): string[] {
  const maxBodyLength = Math.max(1, maxLength - CODE_BLOCK_OVERHEAD);
  const messages: string[] = [];
  let currentLines: string[] = [];
  let currentLength = 0;

  const commit = (): void => {
    if (currentLines.length === 0) {
      return;
    }
    messages.push(`${CODE_BLOCK_PREFIX}${currentLines.join("\n")}${CODE_BLOCK_SUFFIX}`);
    currentLines = [];
    currentLength = 0;
  };

  for (const rawLine of lines) {
    let line = sanitizeLine(rawLine);
    if (line === "") {
      continue;
    }
    if (line.length > maxBodyLength) {
      line = maxBodyLength > 1 ? `${line.slice(0, maxBodyLength - 1)}…` : line.slice(0, 1);
    }

    const addedLength = currentLines.length === 0 ? line.length : line.length + 1;
    if (currentLength + addedLength > maxBodyLength) {
      commit();
    }
    currentLines.push(line);
    currentLength += currentLines.length === 1 ? line.length : line.length + 1;
  }

  commit();
  return messages;
}

export function createDiscordChatLogger(options: DiscordChatLoggerOptions): DiscordChatLogger {
  const flushIntervalMs = options.flushIntervalMs ?? DEFAULT_CHAT_LOG_FLUSH_MS;
  const maxBufferedLines = options.maxBufferedLines ?? DEFAULT_MAX_BUFFERED_LINES;
  const maxMessageLength = options.maxMessageLength ?? MAX_DISCORD_MESSAGE_LENGTH;
  const buffer: string[] = [];

  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeFlush: Promise<void> | null = null;
  let stopped = false;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = (delayMs = flushIntervalMs): void => {
    if (stopped || timer !== null || activeFlush !== null || buffer.length === 0 || !options.canSend()) {
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, delayMs);
  };

  const flush = (): Promise<void> => {
    if (activeFlush) {
      return activeFlush;
    }
    clearTimer();
    if (stopped || buffer.length === 0 || !options.canSend()) {
      return Promise.resolve();
    }

    const batch = buffer.splice(0, buffer.length);
    const messages = splitChatLogMessages(batch, maxMessageLength);
    if (messages.length === 0) {
      return Promise.resolve();
    }

    activeFlush = (async () => {
      try {
        for (const message of messages) {
          if (stopped || !options.canSend()) {
            return;
          }
          await options.send(message);
        }
      } catch (error: unknown) {
        if (!stopped) {
          options.onError(error);
        }
      } finally {
        activeFlush = null;
        if (!stopped && buffer.length > 0 && options.canSend()) {
          schedule(flushIntervalMs);
        }
      }
    })();

    return activeFlush;
  };

  const push = (tag: string, formattedLine: string): void => {
    if (stopped || !DISCORD_CHAT_LOG_TAGS.has(tag.trim())) {
      return;
    }
    buffer.push(formattedLine);
    if (buffer.length > maxBufferedLines) {
      buffer.splice(0, buffer.length - maxBufferedLines);
    }
    schedule();
  };

  return {
    push,
    pushFormattedLine(formattedLine: string): void {
      const tag = extractLogTag(formattedLine);
      if (tag) {
        push(tag, formattedLine);
      }
    },
    notifyReady(): void {
      if (stopped || buffer.length === 0 || !options.canSend()) {
        return;
      }
      void flush();
    },
    flush,
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      clearTimer();
      buffer.length = 0;
    },
  };
}
