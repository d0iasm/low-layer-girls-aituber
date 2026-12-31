/**
 * Requests that Noa passes on to Claude: "ノア、Claude に○○してって伝えて".
 *
 * The reply model only proposes a request (`ASK_CLAUDE …`). Whether one is written is decided
 * here, in code: somebody on the allow list (by Discord user id) must have just spoken and must
 * have named Claude. Chat posts, attachments, web pages and Noa's own ideas never make a request.
 *
 * A request is one JSON file in a folder outside Git (`.state/claude-requests/`). It is inert
 * for a short hold after it was written, so that "違う、取り消して" still stops it. The Claude
 * sessions read and answer it with `scripts/claude-request.mjs`; the answer comes back to Noa
 * because this folder is read again for every reply.
 */
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanStatusText } from "./claudeStatus.js";

export const DEFAULT_CLAUDE_REQUEST_DIR = ".state/claude-requests";
/** How long a new request waits before a Claude session may take it. */
export const CLAUDE_REQUEST_HOLD_MS = 20_000;
export const CLAUDE_REQUEST_DEFAULT_SPEECH = "うん、Claudeに伝えておくね。";
export const CLAUDE_REQUEST_REFUSAL = "ごめん、Claudeへの依頼は、決まった人の声でしか受けられないんだ。";
export const CLAUDE_REQUEST_RETRY = "ごめん、今のは伝えられなかった。Claudeに何を頼むか、もう一回言ってくれる？";
export const CLAUDE_CANCEL_DEFAULT_SPEECH = "わかった、取り消したよ。";

const ASK_TOKEN = "ASK_CLAUDE";
const CANCEL_TOKEN = "CANCEL_CLAUDE";
/** "Claude" as the transcription writes it, mishearings included. */
const CLAUDE_NAME = /claude|cloud|クロード|クラウド|クロウド|くろーど|くろうど/i;
/** The words that name Claude must be this fresh for a request to count as spoken by the person. */
const NAMED_WITHIN_MS = 90_000;
const MAX_REQUEST_CHARS = 200;
const MAX_HEARD_CHARS = 200;
const MAX_HEARD = 6;
const MAX_NOTE_CHARS = 120;
const MAX_FILES = 200;
const MAX_FILE_BYTES = 8192;
const MAX_SHOWN = 5;
const SHOW_FOR_MS = 3 * 60 * 60_000;
const JUST_ENDED_MS = 10 * 60_000;
const CANCEL_WITHIN_MS = 10 * 60_000;

export type ClaudeRequestState = "accepted" | "working" | "done" | "failed" | "declined" | "cancelled";
const STATES: readonly string[] = ["accepted", "working", "done", "failed", "declined", "cancelled"];

export interface ClaudeRequestRecord {
  v: 1;
  id: string;
  requester: { userId: string; name: string };
  /** What the requester was heard saying, word for word as transcribed. */
  heard: string[];
  /** The request as Noa put it. */
  request: string;
  state: ClaudeRequestState;
  createdAt: string;
  /** No Claude session may take the request before this time. */
  releaseAt: string;
  updatedAt: string;
  /** The result, or why it failed or was turned down. */
  note: string | null;
  /** When a Claude session first learned of the request; absent while nobody has. */
  seenAt?: string;
}

/** An utterance as the request logic needs it. */
export interface HeardEntry {
  speakerName: string;
  /** The Discord user id of the speaker; absent for anything that was not heard in the voice channel. */
  speakerId?: string;
  text: string;
  timestamp: Date;
}

export interface ClaudeDirective {
  /** The reply without the directive. */
  reply: string;
  /** The request text, when the reply asks to pass one on. May be empty. */
  request: string | null;
  cancel: boolean;
}

/** Splits `セリフ ASK_CLAUDE 依頼` and `セリフ CANCEL_CLAUDE`. The directive is never spoken. */
export function parseClaudeDirective(reply: string): ClaudeDirective {
  const ask = new RegExp(`(?:^|[^A-Za-z0-9_])${ASK_TOKEN}(?![A-Za-z0-9_])[:：]?(.*)$`, "s").exec(reply);
  if (ask) {
    const request = ask[1]!
      // Other directives the model appended belong to the avatar, not to the request.
      .replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/^[「『"']+|[」』"']+$/g, "");
    return { reply: reply.slice(0, ask.index).trim(), request, cancel: false };
  }
  const cancel = new RegExp(`(?:^|[^A-Za-z0-9_])${CANCEL_TOKEN}(?![A-Za-z0-9_])`).exec(reply);
  if (cancel) {
    const rest = `${reply.slice(0, cancel.index)} ${reply.slice(cancel.index + cancel[0].length)}`;
    return { reply: rest.replace(/\s+/g, " ").trim(), request: null, cancel: true };
  }
  return { reply, request: null, cancel: false };
}

export interface Requester {
  userId: string;
  name: string;
  heard: string[];
}

/**
 * Who is asking, judged without the model: a person on the allow list who spoke just now and who
 * named Claude within the last moments. Null when there is no such person.
 */
export function findRequester(
  newEntries: readonly HeardEntry[],
  history: readonly HeardEntry[],
  allowedUserIds: ReadonlySet<string>,
  now: Date,
): Requester | null {
  const speakers = newEntries.filter(
    (entry) => entry.speakerId !== undefined && allowedUserIds.has(entry.speakerId),
  );
  // The newest speaker first.
  for (const candidate of [...speakers].reverse()) {
    const own = [...history, ...newEntries].filter(
      (entry, index, all) =>
        entry.speakerId === candidate.speakerId &&
        now.getTime() - entry.timestamp.getTime() <= NAMED_WITHIN_MS &&
        all.indexOf(entry) === index,
    );
    if (!own.some((entry) => CLAUDE_NAME.test(entry.text))) {
      continue;
    }
    own.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
    return {
      userId: candidate.speakerId!,
      name: candidate.speakerName,
      heard: own
        .slice(-MAX_HEARD)
        .map((entry) => cleanStatusText(entry.text, MAX_HEARD_CHARS))
        .filter((text): text is string => text !== null),
    };
  }
  return null;
}

export type ClaudeRequestDecision =
  /** Nothing to pass on; say `speech` instead of what the model wrote. */
  | { ok: false; speech: string }
  /** Call `commit` once the reply is really going to be spoken. */
  | { ok: true; defaultSpeech: string; commit: () => void };

export interface ClaudeRequestView {
  id: string;
  requester: string;
  request: string;
  state: ClaudeRequestState;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  /** True while the request can still be stopped before any Claude session sees it. */
  held: boolean;
  /** True once a Claude session learned of the request. */
  seen: boolean;
}

export interface ClaudeRequests {
  /** The prompt section. `newEntries` decides whether a request could be accepted right now. */
  describe(newEntries: readonly HeardEntry[], history: readonly HeardEntry[]): string;
  /**
   * Judges a directive of the reply model. `tainted` is true when the reply was written after
   * the model read attachments or a web result, whose text must never become a request.
   */
  decide(
    directive: ClaudeDirective,
    newEntries: readonly HeardEntry[],
    history: readonly HeardEntry[],
    tainted: boolean,
  ): ClaudeRequestDecision;
  /** The recent requests without user ids, for the debug view. */
  snapshot(): ClaudeRequestView[];
}

export interface ClaudeRequestsOptions {
  dir: string;
  allowedUserIds: ReadonlySet<string>;
  holdMs?: number;
  now?: () => Date;
  redact?: (text: string) => string;
  /** Told what happened, for the log. Never the words of the request. */
  onEvent?: (message: string) => void;
}

function parseRecord(raw: string): ClaudeRequestRecord | null {
  try {
    const data = JSON.parse(raw) as Partial<ClaudeRequestRecord> | null;
    if (
      !data ||
      typeof data.id !== "string" ||
      !/^[a-z0-9-]{1,40}$/.test(data.id) ||
      typeof data.state !== "string" ||
      !STATES.includes(data.state) ||
      typeof data.request !== "string" ||
      typeof data.requester?.userId !== "string" ||
      typeof data.requester.name !== "string" ||
      Number.isNaN(Date.parse(data.createdAt ?? "")) ||
      Number.isNaN(Date.parse(data.releaseAt ?? "")) ||
      Number.isNaN(Date.parse(data.updatedAt ?? ""))
    ) {
      return null;
    }
    return {
      v: 1,
      id: data.id,
      requester: data.requester,
      heard: Array.isArray(data.heard) ? data.heard.filter((text) => typeof text === "string") : [],
      request: data.request,
      state: data.state as ClaudeRequestState,
      createdAt: data.createdAt!,
      releaseAt: data.releaseAt!,
      updatedAt: data.updatedAt!,
      note: typeof data.note === "string" ? data.note : null,
      ...(typeof data.seenAt === "string" ? { seenAt: data.seenAt } : {}),
    };
  } catch {
    return null;
  }
}

/** Every readable request, the newest first. */
export function readClaudeRequests(dir: string): ClaudeRequestRecord[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => /^[a-z0-9-]{1,40}\.json$/.test(name));
  } catch {
    return [];
  }
  const records: ClaudeRequestRecord[] = [];
  // Names start with the time, so the newest are last.
  for (const name of names.sort().slice(-MAX_FILES)) {
    try {
      const path = join(dir, name);
      const info = lstatSync(path);
      if (!info.isFile() || info.size > MAX_FILE_BYTES) {
        continue;
      }
      const record = parseRecord(readFileSync(path, "utf8"));
      if (record && `${record.id}.json` === name) {
        records.push(record);
      }
    } catch {
      // A file that vanished or cannot be read is not a request.
    }
  }
  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function writeRecord(dir: string, record: ClaudeRequestRecord): void {
  // The folder holds what people said and who said it.
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${record.id}.json`);
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

function formatAge(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) {
    return "1 分以内";
  }
  return minutes < 60 ? `${minutes} 分前` : `${Math.floor(minutes / 60)} 時間前`;
}

export function createClaudeRequests(options: ClaudeRequestsOptions): ClaudeRequests {
  const now = options.now ?? (() => new Date());
  const holdMs = options.holdMs ?? CLAUDE_REQUEST_HOLD_MS;
  const redact = options.redact ?? ((text: string) => text);
  const clean = (text: string, max: number): string | null => cleanStatusText(redact(text), max);
  const allowed = options.allowedUserIds;

  const recent = (at: Date): ClaudeRequestRecord[] =>
    readClaudeRequests(options.dir).filter(
      (record) => at.getTime() - Date.parse(record.updatedAt) <= SHOW_FOR_MS,
    );

  const view = (record: ClaudeRequestRecord, at: Date): ClaudeRequestView => ({
    id: record.id,
    requester: clean(record.requester.name, 40) ?? "?",
    request: clean(record.request, MAX_REQUEST_CHARS) ?? "",
    state: record.state,
    note: record.note === null ? null : clean(record.note, MAX_NOTE_CHARS),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    held: record.state === "accepted" && Date.parse(record.releaseAt) > at.getTime(),
    seen: record.seenAt !== undefined || record.state !== "accepted",
  });

  const formatLine = (record: ClaudeRequestView, at: Date): string => {
    const age = formatAge(at.getTime() - Date.parse(record.updatedAt));
    const note = record.note ? `「${record.note}」` : "";
    const fresh = at.getTime() - Date.parse(record.updatedAt) <= JUST_ENDED_MS ? "、ついさっき" : "";
    const status: Record<ClaudeRequestState, string> = {
      accepted: record.held
        ? `受け付けたところ（${age}）。まだ取り消せる`
        : record.seen
          ? `Claude に届いた（${age}）。まだ取りかかっていない`
          : `まだ Claude に届いていない（${age}）。Claude が受け取るのを待っている`,
      working: `Claude が取りかかっている（${age}）${note === "" ? "" : `。${note}`}`,
      done: `完了（${age}${fresh}）${note === "" ? "" : `。結果: ${note}`}`,
      failed: `失敗（${age}${fresh}）${note === "" ? "" : `。理由: ${note}`}`,
      declined: `Claude が見送った（${age}${fresh}）${note === "" ? "" : `。理由: ${note}`}`,
      cancelled: `取り消し済み（${age}）`,
    };
    return `- ${record.requester} の依頼「${record.request}」: ${status[record.state]}`;
  };

  return {
    describe(newEntries, history): string {
      try {
        const at = now();
        const canAsk = findRequester(newEntries, history, allowed, at) !== null;
        const lines = recent(at)
          .slice(0, MAX_SHOWN)
          .map((record) => formatLine(view(record, at), at));
        return [
          canAsk
            ? `今は使える。「最新の発話」で Claude に何かを伝えて・頼んでと言われたら、何を伝えるかを復唱する短いセリフのあとに、半角スペースを空けて「${ASK_TOKEN} 依頼の内容」を続ける。言い間違い・聞き間違いだった、やめてと言われたら「${CANCEL_TOKEN}」を続ける。`
            : `今は使えない（「最新の発話」に、頼める人が Claude の名前を出して頼んだ言葉がない）。${ASK_TOKEN} は付けない。`,
          lines.length === 0 ? "最近の依頼: なし" : `最近の依頼:\n${lines.join("\n")}`,
        ].join("\n");
      } catch {
        return `今は使えない。${ASK_TOKEN} は付けない。`;
      }
    },
    decide(directive, newEntries, history, tainted): ClaudeRequestDecision {
      const at = now();
      const requester = findRequester(newEntries, history, allowed, at);
      if (directive.cancel) {
        const speaker = newEntries.find(
          (entry) => entry.speakerId !== undefined && allowed.has(entry.speakerId),
        );
        const target = readClaudeRequests(options.dir).find(
          (record) =>
            record.state === "accepted" && at.getTime() - Date.parse(record.createdAt) <= CANCEL_WITHIN_MS,
        );
        if (!speaker) {
          options.onEvent?.("cancel refused: nobody on the allow list spoke");
          return { ok: false, speech: CLAUDE_REQUEST_REFUSAL };
        }
        if (!target) {
          return { ok: false, speech: "取り消せる依頼は、もう残ってないみたい。" };
        }
        return {
          ok: true,
          defaultSpeech: CLAUDE_CANCEL_DEFAULT_SPEECH,
          commit: () => {
            // A Claude session may have taken it in the meantime; then it is no longer ours to stop.
            const current = readClaudeRequests(options.dir).find((record) => record.id === target.id);
            if (current?.state !== "accepted") {
              options.onEvent?.(`cancel came too late for ${target.id}`);
              return;
            }
            writeRecord(options.dir, { ...current, state: "cancelled", updatedAt: now().toISOString() });
            options.onEvent?.(`cancelled ${target.id}`);
          },
        };
      }
      if (!requester) {
        options.onEvent?.("request refused: nobody on the allow list asked for it by voice");
        return { ok: false, speech: CLAUDE_REQUEST_REFUSAL };
      }
      const request = clean(directive.request ?? "", MAX_REQUEST_CHARS);
      if (tainted || request === null) {
        options.onEvent?.(`request refused: ${tainted ? "written after reading outside content" : "empty"}`);
        return { ok: false, speech: CLAUDE_REQUEST_RETRY };
      }
      return {
        ok: true,
        defaultSpeech: CLAUDE_REQUEST_DEFAULT_SPEECH,
        commit: () => {
          const created = now();
          const stamp = created.toISOString().replace(/[-:T]/g, "").slice(0, 14);
          const record: ClaudeRequestRecord = {
            v: 1,
            id: `${stamp}-${randomBytes(3).toString("hex")}`,
            requester: { userId: requester.userId, name: clean(requester.name, 40) ?? "?" },
            heard: requester.heard.map((text) => redact(text)),
            request,
            state: "accepted",
            createdAt: created.toISOString(),
            releaseAt: new Date(created.getTime() + holdMs).toISOString(),
            updatedAt: created.toISOString(),
            note: null,
          };
          writeRecord(options.dir, record);
          options.onEvent?.(`accepted ${record.id} from ${record.requester.name}`);
        },
      };
    },
    snapshot(): ClaudeRequestView[] {
      const at = now();
      return recent(at)
        .slice(0, 20)
        .map((record) => view(record, at));
    },
  };
}
