import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AvatarFeed } from "./avatarFeed.js";
import {
  CODE_LANGUAGES,
  codeLanguageLabel,
  isCodeLanguage,
  loadCodePrograms,
  type CodeLanguage,
  type CodeProgram,
} from "./codePrograms.js";

// The stage effect of the avatar: while the AI speaks, the source of a program streams out of its
// mouth, line by line from the top, and piles up behind it until the program is whole. Then its
// output is shown. (It began as assembly only, hence the name.)
//
// The programs are whole, working ones (src/codePrograms.ts, checked by really running them). The
// line that comes out is chosen here, not in the page, so that the AI can be told what came out of
// its own mouth, and the state lives here so that the page and the AI never disagree about it.

export const CODE_ON_TOKEN = "CODE_ON";
export const CODE_OFF_TOKEN = "CODE_OFF";

/** Lines per second with the mouth fully open. */
const LINES_PER_SECOND = 7;
const QUIET_OPEN = 0.12;
/** How long a finished program and its output stay before the next one starts. */
const HOLD_MS = 12_000;
/** How many of the latest lines the AI is shown. */
const DESCRIBED_LINES = 30;

export interface CodeProgramHeader {
  id: string;
  language: CodeLanguage;
  title: string;
  total: number;
}

export type CodeStreamEvent =
  /** Line `index` (from 0) of the program came out. Index 0 starts a new program. */
  | { type: "code"; program: CodeProgramHeader; index: number; text: string }
  /** The program is whole: this is what it prints when run. */
  | { type: "codeDone"; id: string; output: string };

/** What is on the board right now, for a page that opens in the middle of a program. */
export interface CodeSnapshot {
  program: CodeProgramHeader;
  lines: string[];
  /** Present once the program is whole. */
  output?: string;
}

export interface StageState {
  asm: boolean;
  lang: CodeLanguage;
}

export interface AsmStream {
  readonly enabled: boolean;
  readonly language: CodeLanguage;
  /** Returns false when the state did not change. */
  setEnabled(enabled: boolean): boolean;
  /** Switches the language and starts a program of it from the top. False when unchanged. */
  setLanguage(language: CodeLanguage): boolean;
  /**
   * Advances the stream by `elapsedMs` of speech with the mouth `open` (0..1) and returns what
   * came out, in order. Nothing comes out while the effect is off.
   */
  advance(open: number, elapsedMs: number): CodeStreamEvent[];
  snapshot(): CodeSnapshot | null;
  /** The effect as the AI should know it. */
  describe(): string;
}

export interface AsmStreamOptions {
  /** Told when the effect is switched, so that open pages follow. */
  feed?: AvatarFeed;
  /** File that keeps the choices across restarts. */
  statePath?: string;
  programs?: readonly CodeProgram[];
  random?: () => number;
  now?: () => number;
  holdMs?: number;
}

function readState(statePath: string | undefined): StageState {
  const state: StageState = { asm: true, lang: "asm" };
  if (!statePath) {
    return state;
  }
  try {
    const saved = JSON.parse(readFileSync(statePath, "utf8")) as { asm?: unknown; lang?: unknown };
    state.asm = saved.asm !== false;
    if (isCodeLanguage(saved.lang)) {
      state.lang = saved.lang;
    }
  } catch {
    // The defaults.
  }
  return state;
}

export function createAsmStream(options: AsmStreamOptions = {}): AsmStream {
  const programs = options.programs ?? loadCodePrograms();
  const random = options.random ?? Math.random;
  const now = options.now ?? (() => Date.now());
  const holdMs = options.holdMs ?? HOLD_MS;
  const state = readState(options.statePath);
  if (!programs.some((program) => program.language === state.lang)) {
    state.lang = programs[0]?.language ?? state.lang;
  }
  let budget = 0;
  let current: CodeProgram | null = null;
  /** Lines of `current` that have come out. */
  let shown = 0;
  let done = false;
  let doneAt = 0;

  const header = (program: CodeProgram): CodeProgramHeader => ({
    id: program.id,
    language: program.language,
    title: program.title,
    total: program.lines.length,
  });

  /** The next program of the language: in list order, starting anywhere. */
  function pick(): void {
    const candidates = programs.filter((program) => program.language === state.lang);
    const at = current ? candidates.indexOf(current) : -1;
    const next = at >= 0 ? at + 1 : Math.floor(random() * candidates.length);
    current = candidates[next % Math.max(1, candidates.length)] ?? null;
    shown = 0;
    done = false;
  }
  pick();

  function save(): void {
    if (options.statePath) {
      try {
        mkdirSync(dirname(options.statePath), { recursive: true });
        writeFileSync(options.statePath, `${JSON.stringify(state)}\n`);
      } catch {
        // The choice still holds until the next restart.
      }
    }
    options.feed?.publish({ type: "effects", ...state });
  }
  options.feed?.publish({ type: "effects", ...state });

  return {
    get enabled(): boolean {
      return state.asm;
    },
    get language(): CodeLanguage {
      return state.lang;
    },
    setEnabled(value: boolean): boolean {
      if (value === state.asm) {
        return false;
      }
      state.asm = value;
      budget = 0;
      save();
      return true;
    },
    setLanguage(language: CodeLanguage): boolean {
      if (language === state.lang || !programs.some((program) => program.language === language)) {
        return false;
      }
      state.lang = language;
      budget = 0;
      current = null;
      pick();
      save();
      return true;
    },
    advance(open: number, elapsedMs: number): CodeStreamEvent[] {
      if (!state.asm || !current || !(open > QUIET_OPEN) || !(elapsedMs > 0)) {
        budget = Math.min(budget, 0.5);
        return [];
      }
      if (done) {
        if (now() - doneAt < holdMs) {
          budget = 0;
          return [];
        }
        pick();
        if (!current) {
          return [];
        }
      }
      budget += (open * LINES_PER_SECOND * Math.min(elapsedMs, 200)) / 1000;
      const events: CodeStreamEvent[] = [];
      while (budget >= 1 && !done) {
        budget -= 1;
        if (shown >= current.lines.length) {
          done = true;
          doneAt = now();
          events.push({ type: "codeDone", id: current.id, output: current.output });
          break;
        }
        // An empty line comes along with the line after it: it is nothing to say.
        do {
          events.push({ type: "code", program: header(current), index: shown, text: current.lines[shown]! });
          shown += 1;
        } while (shown < current.lines.length && current.lines[shown - 1] === "");
      }
      return events;
    },
    snapshot(): CodeSnapshot | null {
      if (!current || shown === 0) {
        return null;
      }
      return {
        program: header(current),
        lines: current.lines.slice(0, shown),
        ...(done ? { output: current.output } : {}),
      };
    },
    describe(): string {
      const head =
        "あなたのアバターには、あなたが話している間、口からプログラムのソースコードが 1 行ずつ流れ出て、背景に上から順に積み重なっていく演出がある。出しているのは、実際に動かして出力を確認してある短いプログラム。最後の行まで出ると、実行結果も背景に表示される。配信の画面で 2 人にも見えている。あなた自身のことなので、「〜みたい」「〜らしい」と他人事にせず言い切る。";
      const languages = CODE_LANGUAGES.filter((language) =>
        programs.some((program) => program.language === language.id),
      );
      const tokens = languages.map((language) => `${language.label} は ${language.token}`).join("、");
      const switching = `出せる言語は次の ${languages.length} つで、どれも用意してあり、いつでも切り替えられる。頼まれたら断らずに、短いセリフのあとにその言語の指示を続ける: ${tokens}。指示はここに書いてあるものだけで、ここにない言語を頼まれたときだけ、指示を付けずに出せないと伝える。`;
      if (!state.asm) {
        return [
          head,
          "**今はオフ。あなたの口からは今は何も出ていない。** 出ているか聞かれたら、今は止めていると答える。",
          `出してと頼まれたら、短いセリフのあとに ${CODE_ON_TOKEN} を続ける（前と同じ ${codeLanguageLabel(state.lang)} で始まる）。`,
          switching,
          `すでにオフなので、止めてと頼まれたときは「もう止めてあるよ」と伝える（${CODE_ON_TOKEN} は付けない）。`,
        ].join("\n");
      }
      const lines = [head, `**今はオン。言語は ${codeLanguageLabel(state.lang)}。**`];
      if (current) {
        const progress =
          shown === 0
            ? "まだ 1 行も出していない（次に話すと 1 行目から出る）"
            : done
              ? `全 ${current.lines.length} 行を出し終えて、実行結果も表示した`
              : `全 ${current.lines.length} 行のうち ${shown} 行目まで出した`;
        lines.push(`今出しているプログラム: 「${current.title}」（${current.file}）。${current.note}。${progress}。`);
        if (shown > 0) {
          const from = Math.max(0, shown - DESCRIBED_LINES);
          lines.push(
            `ここまでに口から出た行${from > 0 ? `（${from + 1} 行目から）` : ""}:`,
            "```",
            ...current.lines.slice(from, shown),
            "```",
          );
        }
        lines.push(
          "このプログラムを実行したときの出力（聞かれたら、記号まで読み上げずに、何が出るかを言葉で短く説明する）:",
          "```",
          current.output.replace(/\n$/, ""),
          "```",
        );
      }
      lines.push(
        `止めてと頼まれたら、短いセリフのあとに ${CODE_OFF_TOKEN} を続ける。`,
        switching,
        `すでにオンで ${codeLanguageLabel(state.lang)} なので、ただ出してと頼まれたときや、今と同じ言語を頼まれたときは「もう出てるよ」と伝える（${CODE_OFF_TOKEN} は付けない。止めてと頼まれたとき以外に ${CODE_OFF_TOKEN} を使わない）。`,
        "聞かれていないのにこの演出を話題にしない。聞かれたら、上に書いてあることだけをもとに答え、書かれていないコードを出したとは言わない。",
      );
      return lines.join("\n");
    },
  };
}

/**
 * Whether what someone said can be a request to stop the effect. The model sometimes appends
 * `CODE_OFF` to "it is already on"; the effect is only switched off when someone asked for it.
 */
export function soundsLikeStopRequest(text: string): boolean {
  return /止|とめ|やめ|辞め|消|けし|オフ|ストップ|切っ|切り|きって|なくし|無くし|いらな|要らな|邪魔|じゃま|隠|かくし|引っ込|ひっこ|しまっ|出さな|ださな|出すな|だすな|うるさ|黙|\boff\b|stop/i.test(
    text,
  );
}

export interface StageRequest {
  /** The requested on/off state, or null to leave it. A language asks for on. */
  asm: boolean | null;
  /** The requested language, or null to leave it. */
  lang: CodeLanguage | null;
}

export interface ParsedStageDirective extends StageRequest {
  /** The reply without the directives. */
  reply: string;
}

/** Takes `CODE_ON` / `CODE_OFF` / `CODE_RUST`… out of a reply: `止めるね。 CODE_OFF` → `止めるね。`. */
export function parseStageDirective(reply: string): ParsedStageDirective {
  // The old names are still taken out, so that one is never read aloud.
  const tokens = [CODE_ON_TOKEN, CODE_OFF_TOKEN, "ASM_ON", "ASM_OFF", ...CODE_LANGUAGES.map((language) => language.token)];
  const pattern = new RegExp(
    `[\\s\`"'「『]*(?<![A-Za-z0-9_])(${tokens.join("|")})(?![A-Za-z0-9_])[\`"'」』]*`,
    "gi",
  );
  const found: StageRequest = { asm: null, lang: null };
  const stripped = reply.replace(pattern, (_match, text: string) => {
    const token = text.toUpperCase();
    const language = CODE_LANGUAGES.find((entry) => entry.token === token);
    if (language) {
      found.lang = language.id;
      found.asm = true;
    } else {
      found.asm = token.endsWith("_ON");
      if (!found.asm) {
        found.lang = null;
      }
    }
    return " ";
  });
  // Something shaped like a directive that is none (`CODE_ASSEMBLY`) is not read aloud either.
  const spoken = stripped.replace(/[\s`"'「『]*(?<![A-Za-z0-9_])(?:CODE|ASM)_[A-Z][A-Z_]*(?![A-Za-z0-9_])[`"'」』]*/g, " ");
  return found.asm === null && spoken === reply
    ? { reply, ...found }
    : { reply: spoken.replace(/\s+/g, " ").trim(), ...found };
}
