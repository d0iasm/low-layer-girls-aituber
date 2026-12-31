import { GoogleGenAI } from "@google/genai";

export const DEFAULT_GEMINI_REPLY_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_REPLY_DEBOUNCE_MS = 250;
export const DEFAULT_REPLY_MAX_WAIT_MS = 4000;
export const DEFAULT_REPLY_PROMPT_PATH = "prompts/system.md";
const REPLY_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_HISTORY = 40;
const NO_REPLY_TOKEN = "NO_REPLY";
const AI_SPEAKER_NAME = "あなた";

export interface ConversationEntry {
  speakerName: string;
  text: string;
  timestamp: Date;
}

interface StoredEntry extends ConversationEntry {
  role: "user" | "ai";
  seq: number;
}

export interface ReplyInteractionParams {
  model: string;
  store: false;
  system_instruction: string;
  input: string;
}

export type CreateReplyInteraction = (
  params: ReplyInteractionParams,
  options?: { signal?: AbortSignal },
) => Promise<{ output_text?: string | undefined }>;

export interface GeminiReplyGeneratorOptions {
  apiKey: string;
  model: string;
  systemPrompt: string;
  createInteraction?: CreateReplyInteraction;
}

export interface ReplyGenerator {
  generate(conversationPrompt: string, signal?: AbortSignal): Promise<string | null>;
}

export interface ConversationResponderOptions {
  generator: ReplyGenerator;
  debounceMs: number;
  maxWaitMs?: number;
  maxHistory?: number;
  isSpeakerBusy?: () => boolean;
  getFloorSilenceMs?: () => number | null;
  quietGapMs?: number;
  onReply: (reply: string, generationMs: number) => void;
  onSkip?: () => void;
  onError: (error: unknown) => void;
  now?: () => Date;
}

export interface ConversationResponder {
  addUtterance(entry: ConversationEntry): void;
  recordSpokenReply(text: string, timestamp?: Date): void;
  notifySpeakerIdle(): void;
  stop(): void;
}

export function parseReplyText(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized === "") {
    return null;
  }
  const stripped = normalized.replace(/^[`"'「『]+|[`"'」』。.!！?？]+$/g, "").trim();
  if (stripped.toUpperCase() === NO_REPLY_TOKEN) {
    return null;
  }
  return normalized;
}

function formatEntryLine(entry: ConversationEntry): string {
  const time = entry.timestamp.toISOString().slice(11, 19);
  return `[${time}Z] ${entry.speakerName}: ${entry.text}`;
}

export function isSubstantiveUtterance(text: string): boolean {
  const stripped = text.replace(/[\s、。,.!?！？「」『』()（）・…ー〜~]/g, "");
  return stripped.length >= 5;
}

export function formatConversationPrompt(
  entries: readonly ConversationEntry[],
  newEntries: readonly ConversationEntry[] = entries,
  now: Date = new Date(),
  floorSilenceMs: number | null = null,
  quietGapMs = 450,
): string {
  const currentTime = now.toISOString().slice(11, 19);
  const floorStatus =
    floorSilenceMs === null
      ? "誰も話していない"
      : floorSilenceMs < quietGapMs
        ? "誰かが話している途中"
        : `静か（約 ${(floorSilenceMs / 1000).toFixed(1)} 秒）`;
  const sections = [
    `現在時刻: ${currentTime}Z / 音声状況: ${floorStatus}`,
    `以下はあなたが参加している会話のログです（あなた自身の過去の発言は「${AI_SPEAKER_NAME}」です）。「最新の発話」を受けて当事者として今発言するならそのセリフだけを、黙って聞くなら ${NO_REPLY_TOKEN} とだけ返してください。`,
    `--- 会話ログ ---\n${entries.map(formatEntryLine).join("\n")}`,
    `--- 最新の発話 ---\n${newEntries.map(formatEntryLine).join("\n")}`,
  ];
  return sections.join("\n\n");
}

export function createGeminiReplyGenerator(options: GeminiReplyGeneratorOptions): ReplyGenerator {
  const createInteraction: CreateReplyInteraction =
    options.createInteraction ??
    (() => {
      const ai = new GoogleGenAI({
        apiKey: options.apiKey,
        httpOptions: { apiVersion: "v1beta" },
      });
      return (params, requestOptions) => ai.interactions.create(params, requestOptions);
    })();

  return {
    async generate(conversationPrompt: string, signal?: AbortSignal): Promise<string | null> {
      const timeoutSignal = AbortSignal.timeout(REPLY_TIMEOUT_MS);
      const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      const response = await createInteraction(
        {
          model: options.model,
          store: false,
          system_instruction: options.systemPrompt,
          input: conversationPrompt,
        },
        { signal: requestSignal },
      );
      return parseReplyText(response.output_text);
    },
  };
}

function insertChronologically(
  history: StoredEntry[],
  entry: StoredEntry,
  maxHistory: number,
): void {
  const entryTime = entry.timestamp.getTime();
  let insertIndex = history.length;
  while (insertIndex > 0 && history[insertIndex - 1]!.timestamp.getTime() > entryTime) {
    insertIndex -= 1;
  }
  history.splice(insertIndex, 0, entry);
  if (history.length > maxHistory) {
    history.splice(0, history.length - maxHistory);
  }
}

export function createConversationResponder(
  options: ConversationResponderOptions,
): ConversationResponder {
  const maxWaitMs = options.maxWaitMs ?? DEFAULT_REPLY_MAX_WAIT_MS;
  const maxHistory = options.maxHistory ?? DEFAULT_MAX_HISTORY;
  const isSpeakerBusy = options.isSpeakerBusy ?? (() => false);
  const getFloorSilenceMs = options.getFloorSilenceMs ?? (() => null);
  const quietGapMs = options.quietGapMs ?? 450;
  const now = options.now ?? (() => new Date());
  const history: StoredEntry[] = [];
  const abortController = new AbortController();

  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;
  let firstPendingAtMs: number | null = null;
  let evaluating = false;
  let nextSeq = 1;
  let lastEvaluatedSeq = 0;
  let stopped = false;

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const scheduleNext = (): void => {
    if (stopped || !pending || evaluating || isSpeakerBusy()) {
      clearTimer();
      return;
    }
    const nowMs = now().getTime();
    const elapsed = firstPendingAtMs === null ? 0 : Math.max(0, nowMs - firstPendingAtMs);
    const remainingMaxWait = Math.max(0, maxWaitMs - elapsed);
    const delayMs = Math.min(options.debounceMs, remainingMaxWait);
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      void evaluate();
    }, delayMs);
  };

  const evaluate = async (): Promise<void> => {
    if (stopped || !pending || evaluating) {
      return;
    }
    if (isSpeakerBusy()) {
      scheduleNext();
      return;
    }

    const newEntries = history.filter(
      (entry) => entry.role === "user" && entry.seq > lastEvaluatedSeq,
    );
    pending = false;
    firstPendingAtMs = null;
    if (newEntries.length === 0) {
      return;
    }

    const evaluatedSeq = newEntries.reduce((max, entry) => Math.max(max, entry.seq), lastEvaluatedSeq);
    const currentNow = now();
    const prompt = formatConversationPrompt(
      history,
      newEntries,
      currentNow,
      getFloorSilenceMs(),
      quietGapMs,
    );
    lastEvaluatedSeq = evaluatedSeq;
    evaluating = true;

    const generationStartedAt = performance.now();
    try {
      const reply = await options.generator.generate(prompt, abortController.signal);
      if (stopped || abortController.signal.aborted) {
        return;
      }
      if (reply === null) {
        options.onSkip?.();
        return;
      }
      const superseded = history.some(
        (entry) =>
          entry.role === "user" && entry.seq > evaluatedSeq && isSubstantiveUtterance(entry.text),
      );
      if (superseded) {
        return;
      }
      options.onReply(reply, performance.now() - generationStartedAt);
    } catch (error: unknown) {
      if (stopped || abortController.signal.aborted) {
        return;
      }
      options.onError(error);
    } finally {
      evaluating = false;
      if (!stopped && pending && timer === null) {
        scheduleNext();
      }
    }
  };

  return {
    addUtterance(entry: ConversationEntry): void {
      if (stopped || entry.text.trim() === "") {
        return;
      }
      insertChronologically(history, { ...entry, role: "user", seq: nextSeq++ }, maxHistory);
      if (!pending) {
        pending = true;
        firstPendingAtMs = now().getTime();
      }
      scheduleNext();
    },
    recordSpokenReply(text: string, timestamp = now()): void {
      if (stopped || text.trim() === "") {
        return;
      }
      insertChronologically(
        history,
        {
          role: "ai",
          seq: nextSeq++,
          speakerName: AI_SPEAKER_NAME,
          text,
          timestamp,
        },
        maxHistory,
      );
    },
    notifySpeakerIdle(): void {
      if (stopped) {
        return;
      }
      scheduleNext();
    },
    stop(): void {
      if (stopped) {
        return;
      }
      stopped = true;
      pending = false;
      firstPendingAtMs = null;
      clearTimer();
      abortController.abort();
    },
  };
}
