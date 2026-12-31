/**
 * What the models were given to make the newest reply, for the debug view: the sections of the
 * prompt in full, how large they are, what came back and how long it took.
 *
 * Only the newest reply is kept. Recording happens on the reply path, so it only stores what it
 * is handed; everything that costs time (estimating, masking, serializing) happens when a page
 * asks for the snapshot.
 */

/** One part of a prompt, as it was sent. */
export interface PromptSection {
  key: string;
  label: string;
  text: string;
}

/** Binary content sent with a prompt. */
export interface PromptAttachment {
  type: "image" | "document";
  data: string;
  mime_type: string;
}

export type TurnStatus = "generating" | "replied" | "skipped" | "superseded" | "aborted" | "error";
export type CallKind = "reply" | "look";
export type CallState = "running" | "done" | "error";

export interface TokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  thoughtTokens: number | null;
  cachedTokens: number | null;
  totalTokens: number | null;
  inputByModality: Array<{ modality: string; tokens: number }>;
}

export interface SectionView extends PromptSection {
  chars: number;
  /** A share of the input tokens the API reported, split by the length of the text. Never exact. */
  estimatedTokens: number | null;
}

export interface AttachmentView {
  type: "image" | "document";
  mimeType: string;
  bytes: number;
  /** Only for images small enough to show. */
  dataUrl: string | null;
}

export interface ReplyCallView {
  kind: CallKind;
  model: string;
  startedAt: string;
  state: CallState;
  durationMs: number | null;
  system: SectionView[];
  input: SectionView[];
  attachments: AttachmentView[];
  usage: TokenUsage | null;
  /** The text the model returned, before directives were taken out of it. */
  output: string | null;
  error: string | null;
}

export interface SpeechCallView {
  model: string;
  voice: string;
  startedAt: string;
  state: CallState;
  text: string;
  chars: number;
  firstAudioMs: number | null;
  durationMs: number | null;
  usage: TokenUsage | null;
  error: string | null;
}

export interface TurnView {
  id: number;
  startedAt: string;
  status: TurnStatus;
  /** What was handed on to be spoken, when the turn ended in a reply. */
  speech: string | null;
  calls: ReplyCallView[];
  speechCalls: SpeechCallView[];
}

/** The size of one past turn. Numbers only: the content of past turns is not kept. */
export interface TrendPoint {
  id: number;
  time: string;
  status: TurnStatus;
  inputTokens: number | null;
}

export interface ContextSnapshot {
  /** Changes with every update of the snapshot. */
  version: number;
  model: string | null;
  inputTokenLimit: number | null;
  turn: TurnView | null;
  trend: TrendPoint[];
}

export interface CallRecorder {
  complete(result: { output: string | null; usage?: unknown }): void;
  fail(message: string): void;
}

export interface TurnRecorder {
  beginCall(
    kind: CallKind,
    input: readonly PromptSection[],
    attachments?: readonly PromptAttachment[],
  ): CallRecorder;
  finish(status: Exclude<TurnStatus, "generating">, speech?: string | null): void;
}

export interface SpeechCallRecorder {
  firstAudio(): void;
  finish(usage?: unknown): void;
  fail(message: string): void;
}

export interface ContextViewSettings {
  model?: string;
  systemSections?: readonly PromptSection[];
  inputTokenLimit?: number | null;
}

export interface ContextView {
  configure(settings: ContextViewSettings): void;
  beginTurn(at?: Date): TurnRecorder;
  beginSpeech(call: { text: string; model: string; voice: string }): SpeechCallRecorder;
  readonly version: number;
  /** Builds the snapshot. Not for the reply path: it walks and masks every text. */
  snapshot(): ContextSnapshot;
  subscribe(listener: (version: number) => void): () => void;
}

export interface ContextViewOptions {
  /** Masks secrets in every text of a snapshot. */
  redact?: (text: string) => string;
  maxTrend?: number;
  now?: () => Date;
  clock?: () => number;
}

const DEFAULT_MAX_TREND = 240;
// Larger images are listed by size only, so that the page stays quick to load.
const MAX_INLINE_IMAGE_BYTES = 4 * 1024 * 1024;

function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Reads the `usage` object of an Interactions API response. Returns null when it has no counts. */
export function readUsage(raw: unknown): TokenUsage | null {
  if (typeof raw !== "object" || raw === null) {
    return null;
  }
  const usage = raw as Record<string, unknown>;
  const inputByModality: TokenUsage["inputByModality"] = [];
  if (Array.isArray(usage.input_tokens_by_modality)) {
    for (const entry of usage.input_tokens_by_modality as unknown[]) {
      const item = entry as { modality?: unknown; tokens?: unknown } | null;
      const tokens = tokenCount(item?.tokens);
      if (typeof item?.modality === "string" && tokens !== null) {
        inputByModality.push({ modality: item.modality, tokens });
      }
    }
  }
  const result: TokenUsage = {
    inputTokens: tokenCount(usage.total_input_tokens),
    outputTokens: tokenCount(usage.total_output_tokens),
    thoughtTokens: tokenCount(usage.total_thought_tokens),
    cachedTokens: tokenCount(usage.total_cached_tokens),
    totalTokens: tokenCount(usage.total_tokens),
    inputByModality,
  };
  return result.inputTokens === null && result.outputTokens === null && result.totalTokens === null
    ? null
    : result;
}

/** A rough weight of a text in tokens: Japanese is about a token a character, ASCII far less. */
function tokenWeight(text: string): number {
  let weight = 0;
  for (const char of text) {
    weight += char.codePointAt(0)! < 0x80 ? 0.25 : 1;
  }
  return weight;
}

/**
 * Splits the input tokens that belong to text over the sections by their length. The API only
 * reports totals, so this is an estimate and is shown as one.
 */
export function estimateSectionTokens(
  texts: readonly string[],
  usage: TokenUsage | null,
): Array<number | null> {
  if (!usage || usage.inputTokens === null) {
    return texts.map(() => null);
  }
  const otherTokens = usage.inputByModality
    .filter((entry) => entry.modality.toLowerCase() !== "text")
    .reduce((sum, entry) => sum + entry.tokens, 0);
  const textTokens = Math.max(0, usage.inputTokens - otherTokens);
  const weights = texts.map(tokenWeight);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => (total === 0 ? 0 : Math.round((textTokens * weight) / total)));
}

interface StoredCall {
  kind: CallKind;
  model: string;
  startedAt: Date;
  startedClock: number;
  state: CallState;
  durationMs: number | null;
  system: readonly PromptSection[];
  input: readonly PromptSection[];
  attachments: readonly PromptAttachment[];
  usage: unknown;
  output: string | null;
  error: string | null;
}

interface StoredSpeech {
  model: string;
  voice: string;
  startedAt: Date;
  startedClock: number;
  state: CallState;
  text: string;
  firstAudioMs: number | null;
  durationMs: number | null;
  usage: unknown;
  error: string | null;
}

interface StoredTurn {
  id: number;
  startedAt: Date;
  status: TurnStatus;
  speech: string | null;
  calls: StoredCall[];
  speechCalls: StoredSpeech[];
}

function viewSections(sections: readonly PromptSection[], estimates: Array<number | null>): SectionView[] {
  return sections.map((section, index) => ({
    key: section.key,
    label: section.label,
    text: section.text,
    chars: Array.from(section.text).length,
    estimatedTokens: estimates[index] ?? null,
  }));
}

function viewCall(call: StoredCall): ReplyCallView {
  const usage = readUsage(call.usage);
  const estimates = estimateSectionTokens(
    [...call.system, ...call.input].map((section) => section.text),
    usage,
  );
  return {
    kind: call.kind,
    model: call.model,
    startedAt: call.startedAt.toISOString(),
    state: call.state,
    durationMs: call.durationMs,
    system: viewSections(call.system, estimates.slice(0, call.system.length)),
    input: viewSections(call.input, estimates.slice(call.system.length)),
    attachments: call.attachments.map((attachment) => {
      const bytes = Math.floor((attachment.data.length * 3) / 4);
      return {
        type: attachment.type,
        mimeType: attachment.mime_type,
        bytes,
        dataUrl:
          attachment.type === "image" &&
          bytes <= MAX_INLINE_IMAGE_BYTES &&
          /^image\/(png|jpeg|gif|webp)$/.test(attachment.mime_type)
            ? `data:${attachment.mime_type};base64,${attachment.data}`
            : null,
      };
    }),
    usage,
    output: call.output,
    error: call.error,
  };
}

function inputTokensOf(turn: StoredTurn): number | null {
  let largest: number | null = null;
  for (const call of turn.calls) {
    const tokens = readUsage(call.usage)?.inputTokens ?? null;
    if (tokens !== null && (largest === null || tokens > largest)) {
      largest = tokens;
    }
  }
  return largest;
}

export function createContextView(options: ContextViewOptions = {}): ContextView {
  const redact = options.redact ?? ((text: string) => text);
  const maxTrend = Math.max(1, options.maxTrend ?? DEFAULT_MAX_TREND);
  const now = options.now ?? (() => new Date());
  const clock = options.clock ?? (() => performance.now());
  const listeners = new Set<(version: number) => void>();
  const pastTurns: TrendPoint[] = [];

  let version = 0;
  let model: string | null = null;
  let systemSections: readonly PromptSection[] = [];
  let inputTokenLimit: number | null = null;
  let turn: StoredTurn | null = null;
  let nextTurnId = 1;

  const changed = (): void => {
    version += 1;
    for (const listener of [...listeners]) {
      try {
        listener(version);
      } catch {
        // A broken page connection must never reach the reply path.
      }
    }
  };

  const trendPoint = (stored: StoredTurn): TrendPoint => ({
    id: stored.id,
    time: stored.startedAt.toISOString(),
    status: stored.status,
    inputTokens: inputTokensOf(stored),
  });

  return {
    configure(settings): void {
      if (settings.model !== undefined) {
        model = settings.model;
      }
      if (settings.systemSections !== undefined) {
        systemSections = settings.systemSections.map((section) => ({ ...section }));
      }
      if (settings.inputTokenLimit !== undefined) {
        inputTokenLimit = settings.inputTokenLimit;
      }
      changed();
    },
    beginTurn(at = now()): TurnRecorder {
      if (turn) {
        pastTurns.push(trendPoint(turn));
        if (pastTurns.length > maxTrend) {
          pastTurns.splice(0, pastTurns.length - maxTrend);
        }
      }
      const current: StoredTurn = {
        id: nextTurnId++,
        startedAt: at,
        status: "generating",
        speech: null,
        calls: [],
        speechCalls: [],
      };
      turn = current;
      changed();
      return {
        beginCall(kind, input, attachments = []): CallRecorder {
          const call: StoredCall = {
            kind,
            model: model ?? "",
            startedAt: now(),
            startedClock: clock(),
            state: "running",
            durationMs: null,
            system: systemSections,
            input: [...input],
            attachments: [...attachments],
            usage: null,
            output: null,
            error: null,
          };
          current.calls.push(call);
          changed();
          const settle = (state: CallState): void => {
            call.state = state;
            call.durationMs = clock() - call.startedClock;
            changed();
          };
          return {
            complete(result): void {
              call.output = result.output;
              call.usage = result.usage ?? null;
              settle("done");
            },
            fail(message): void {
              call.error = message;
              settle("error");
            },
          };
        },
        finish(status, speech = null): void {
          current.status = status;
          current.speech = speech;
          changed();
        },
      };
    },
    beginSpeech(call): SpeechCallRecorder {
      const speech: StoredSpeech = {
        ...call,
        startedAt: now(),
        startedClock: clock(),
        state: "running",
        firstAudioMs: null,
        durationMs: null,
        usage: null,
        error: null,
      };
      // Speech belongs to the turn it was made in; before the first turn there is nowhere to show it.
      const owner = turn;
      owner?.speechCalls.push(speech);
      const notify = (): void => {
        if (owner && owner === turn) {
          changed();
        }
      };
      notify();
      return {
        firstAudio(): void {
          if (speech.firstAudioMs === null) {
            speech.firstAudioMs = clock() - speech.startedClock;
            notify();
          }
        },
        finish(usage): void {
          speech.usage = usage ?? null;
          speech.state = "done";
          speech.durationMs = clock() - speech.startedClock;
          notify();
        },
        fail(message): void {
          if (speech.state !== "running") {
            return;
          }
          speech.error = message;
          speech.state = "error";
          speech.durationMs = clock() - speech.startedClock;
          notify();
        },
      };
    },
    get version(): number {
      return version;
    },
    snapshot(): ContextSnapshot {
      const snapshot: ContextSnapshot = {
        version,
        model,
        inputTokenLimit,
        turn: turn
          ? {
              id: turn.id,
              startedAt: turn.startedAt.toISOString(),
              status: turn.status,
              speech: turn.speech,
              calls: turn.calls.map(viewCall),
              speechCalls: turn.speechCalls.map((speech) => ({
                model: speech.model,
                voice: speech.voice,
                startedAt: speech.startedAt.toISOString(),
                state: speech.state,
                text: speech.text,
                chars: Array.from(speech.text).length,
                firstAudioMs: speech.firstAudioMs,
                durationMs: speech.durationMs,
                usage: readUsage(speech.usage),
                error: speech.error,
              })),
            }
          : null,
        trend: [...pastTurns, ...(turn ? [trendPoint(turn)] : [])],
      };
      // Every text passes the mask; image data is base64 and cannot hold a secret in the clear.
      return JSON.parse(
        JSON.stringify(snapshot, (key, value: unknown) =>
          typeof value === "string" && key !== "dataUrl" ? redact(value) : value,
        ),
      ) as ContextSnapshot;
    },
    subscribe(listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
