import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AvatarFeed } from "./avatarFeed.js";

// The stage effect of the avatar: while the AI speaks, assembly code streams out of its mouth.
// The lines are chosen here, not in the page, so that the AI can be told what came out of its own
// mouth, and the on/off state lives here so that the page and the AI never disagree about it.

export const ASM_ON_TOKEN = "ASM_ON";
export const ASM_OFF_TOKEN = "ASM_OFF";

/** Lines per second with the mouth fully open. */
const LINES_PER_SECOND = 5.5;
const QUIET_OPEN = 0.12;
const RECENT_SNIPPETS = 3;
const RECENT_MS = 3 * 60_000;

export interface AsmSnippet {
  /** What the piece does, in words the AI can repeat. */
  note: string;
  lines: readonly string[];
}

// Short pieces that mean something when read in order. All are real instructions in the usual
// syntax of their assembler (x86-64 in NASM syntax unless the note says otherwise).
export const ASM_SNIPPETS: readonly AsmSnippet[] = [
  { note: "0 を返して関数から戻る", lines: ["xor eax, eax", "ret"] },
  {
    note: "スタックフレームを作って片付ける",
    lines: ["push rbp", "mov rbp, rsp", "sub rsp, 16", "leave", "ret"],
  },
  {
    note: "Linux の write システムコールで 13 バイトを標準出力に書く",
    lines: ["mov eax, 1", "mov edi, 1", "lea rsi, [rel msg]", "mov edx, 13", "syscall"],
  },
  { note: "Linux の exit(0) システムコール", lines: ["mov eax, 60", "xor edi, edi", "syscall"] },
  { note: "割り込みを止めて CPU を永久に停止する", lines: ["cli", ".halt:", "hlt", "jmp .halt"] },
  { note: "x86 で NOR を作る（OR してから NOT）", lines: ["or rax, rbx", "not rax"] },
  { note: "MIPS の NOR 命令", lines: ["nor $t0, $t1, $t2"] },
  { note: "rep movsb でメモリをコピーする（memcpy）", lines: ["mov rcx, rdx", "rep movsb"] },
  {
    note: "文字列の長さを数える（strlen）",
    lines: [
      "xor eax, eax",
      ".next:",
      "cmp byte [rdi+rax], 0",
      "je .done",
      "inc rax",
      "jmp .next",
      ".done:",
      "ret",
    ],
  },
  {
    note: "スピンロックを取る",
    lines: [".spin:", "pause", "lock bts dword [rdi], 0", "jc .spin"],
  },
  { note: "CR3 を書き戻して TLB をフラッシュする", lines: ["mov rax, cr3", "mov cr3, rax"] },
  {
    note: "タイムスタンプカウンタを 64 ビットで読む",
    lines: ["rdtsc", "shl rdx, 32", "or rax, rdx"],
  },
  { note: "割り込みハンドラから戻る", lines: ["pop rax", "iretq"] },
  { note: "割り込みテーブルを読み込んで割り込みを許可する", lines: ["lidt [rel idtr]", "sti"] },
  { note: "システムコールからユーザーモードに戻る", lines: ["swapgs", "sysretq"] },
  { note: "RISC-V の Linux で exit(0) する", lines: ["li a7, 93", "li a0, 0", "ecall"] },
  { note: "AArch64 で 0 を返して戻る", lines: ["mov w0, #0", "ret"] },
  { note: "CPU の情報を問い合わせる", lines: ["cpuid"] },
  { note: "何もしない", lines: ["nop"] },
  { note: "デバッガを呼ぶブレークポイント", lines: ["int3"] },
  { note: "わざと無効命令例外を起こす", lines: ["ud2"] },
  { note: "立っているビットを数える", lines: ["popcnt rax, rdi"] },
  { note: "2 つのレジスタを入れ替える", lines: ["xchg rax, rbx"] },
  { note: "lea で rdi + rsi * 4 を計算する", lines: ["lea rax, [rdi+rsi*4]"] },
];

export interface AsmStream {
  readonly enabled: boolean;
  /** Returns false when the state did not change. */
  setEnabled(enabled: boolean): boolean;
  /**
   * Advances the stream by `elapsedMs` of speech with the mouth `open` (0..1) and returns the
   * lines that came out, in order. Nothing comes out while the effect is off.
   */
  advance(open: number, elapsedMs: number): string[];
  /** The effect as the AI should know it: on or off, and what came out lately. */
  describe(now?: Date): string;
}

export interface AsmStreamOptions {
  /** Told when the effect is switched, so that open pages follow. */
  feed?: AvatarFeed;
  /** File that keeps the on/off choice across restarts. */
  statePath?: string;
  snippets?: readonly AsmSnippet[];
  random?: () => number;
  now?: () => Date;
}

function readEnabled(statePath: string | undefined): boolean {
  if (!statePath) {
    return true;
  }
  try {
    const state = JSON.parse(readFileSync(statePath, "utf8")) as { asm?: unknown };
    return state.asm !== false;
  } catch {
    return true;
  }
}

export function createAsmStream(options: AsmStreamOptions = {}): AsmStream {
  const snippets = options.snippets ?? ASM_SNIPPETS;
  const random = options.random ?? Math.random;
  const now = options.now ?? (() => new Date());
  let enabled = readEnabled(options.statePath);
  let budget = 0;
  let current: AsmSnippet | null = null;
  let nextLine = 0;
  const recent: Array<{ snippet: AsmSnippet; at: Date }> = [];

  options.feed?.publish({ type: "effects", asm: enabled });

  return {
    get enabled(): boolean {
      return enabled;
    },
    setEnabled(value: boolean): boolean {
      if (value === enabled) {
        return false;
      }
      enabled = value;
      budget = 0;
      if (options.statePath) {
        try {
          mkdirSync(dirname(options.statePath), { recursive: true });
          writeFileSync(options.statePath, `${JSON.stringify({ asm: enabled })}\n`);
        } catch {
          // The choice still holds until the next restart.
        }
      }
      options.feed?.publish({ type: "effects", asm: enabled });
      return true;
    },
    advance(open: number, elapsedMs: number): string[] {
      if (!enabled || !(open > QUIET_OPEN) || !(elapsedMs > 0)) {
        budget = Math.min(budget, 0.5);
        return [];
      }
      budget += (open * LINES_PER_SECOND * Math.min(elapsedMs, 200)) / 1000;
      const lines: string[] = [];
      while (budget >= 1) {
        budget -= 1;
        if (!current || nextLine >= current.lines.length) {
          current = snippets[Math.floor(random() * snippets.length)] ?? null;
          nextLine = 0;
          if (!current) {
            break;
          }
          recent.push({ snippet: current, at: now() });
          if (recent.length > RECENT_SNIPPETS) {
            recent.shift();
          }
        }
        lines.push(current.lines[nextLine]!);
        nextLine += 1;
      }
      return lines;
    },
    describe(at: Date = now()): string {
      const head =
        "あなたのアバターには、あなたが話している間、口からアセンブリコードの文字が流れ出る演出がある。配信の画面で 2 人にも見えている。あなた自身のことなので、「〜みたい」「〜らしい」と他人事にせず言い切る。";
      if (!enabled) {
        return [
          head,
          "**今はオフ。あなたの口からは今は何も出ていない。** 出ているか聞かれたら、今は止めていると答える。",
          `出してと頼まれたら、短いセリフのあとに ${ASM_ON_TOKEN} を続ける。`,
          "すでにオフなので、止めてと頼まれたときは指示を何も付けず、「もう止めてあるよ」とだけ伝える。",
        ].join("\n");
      }
      const lately = recent.filter((entry) => at.getTime() - entry.at.getTime() <= RECENT_MS);
      const shown =
        lately.length === 0
          ? "最近はまだ何も流れていない。"
          : `最近あなたの口から流れたコード（新しい順）:\n${[...lately]
              .reverse()
              .map((entry) => `- ${entry.snippet.lines.join(" / ")}（${entry.snippet.note}）`)
              .join("\n")}`;
      return [
        head,
        `**今はオン。** ${shown}`,
        `止めてと頼まれたら、短いセリフのあとに ${ASM_OFF_TOKEN} を続ける。`,
        "すでにオンなので、出してと頼まれたときは指示を何も付けず、「もう出てるよ」とだけ伝える。",
        "聞かれていないのにこの演出を話題にしない。",
      ].join("\n");
    },
  };
}

export interface ParsedStageDirective {
  /** The reply without the directive. */
  reply: string;
  /** The requested state of the assembly effect, or null when the reply asks for nothing. */
  asm: boolean | null;
}

/** Takes `ASM_ON` / `ASM_OFF` out of a reply: `止めるね。 ASM_OFF` → `止めるね。`, asm off. */
export function parseStageDirective(reply: string): ParsedStageDirective {
  const pattern = new RegExp(
    `[\\s\`"'「『]*(?<![A-Za-z0-9_])(${ASM_ON_TOKEN}|${ASM_OFF_TOKEN})(?![A-Za-z0-9_])[\`"'」』]*`,
    "gi",
  );
  let asm: boolean | null = null;
  const stripped = reply.replace(pattern, (_match, token: string) => {
    asm = token.toUpperCase() === ASM_ON_TOKEN;
    return " ";
  });
  return asm === null ? { reply, asm } : { reply: stripped.replace(/\s+/g, " ").trim(), asm };
}
