import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// The programs whose source streams out of the avatar's mouth. Each is a whole program that runs:
// `src/codePrograms.test.ts` assembles or compiles every one, runs it, and compares its output with
// `output` below. Only programs listed here are ever shown; nothing is generated while talking.

export type CodeLanguage = "asm" | "c" | "rust" | "python" | "javascript";

export interface CodeLanguageInfo {
  id: CodeLanguage;
  /** The name as the AI and the page say it. */
  label: string;
  /** The directive the AI appends to a reply to switch to this language. */
  token: string;
}

export const CODE_LANGUAGES: readonly CodeLanguageInfo[] = [
  { id: "asm", label: "アセンブリ（Linux x86-64）", token: "CODE_ASM" },
  { id: "c", label: "C", token: "CODE_C" },
  { id: "rust", label: "Rust", token: "CODE_RUST" },
  { id: "python", label: "Python", token: "CODE_PYTHON" },
  { id: "javascript", label: "JavaScript", token: "CODE_JS" },
];

export function isCodeLanguage(value: unknown): value is CodeLanguage {
  return CODE_LANGUAGES.some((language) => language.id === value);
}

export function codeLanguageLabel(id: CodeLanguage): string {
  return CODE_LANGUAGES.find((language) => language.id === id)?.label ?? id;
}

export interface CodeProgramEntry {
  id: string;
  language: CodeLanguage;
  title: string;
  /** What the program does, in words the AI can repeat. */
  note: string;
  /** File name in `programs/`. A fixed list: nothing else is ever read from there. */
  file: string;
  /** Exactly what the program writes to standard output. */
  output: string;
}

const FIZZBUZZ_LINES =
  "1\n2\nFizz\n4\nBuzz\nFizz\n7\n8\nFizz\nBuzz\n11\nFizz\n13\n14\nFizzBuzz\n";

export const CODE_PROGRAMS: readonly CodeProgramEntry[] = [
  {
    id: "asm-hello",
    language: "asm",
    title: "Hello",
    note: "write システムコールで文字列を標準出力に書き、exit システムコールで終了する",
    file: "hello.s",
    output: "Hello, low layer!\n",
  },
  {
    id: "asm-fib",
    language: "asm",
    title: "フィボナッチ数列",
    note: "フィボナッチ数列の最初の 10 項を、自前の 10 進数出力ルーチンで 1 行ずつ出力する",
    file: "fib.s",
    output: "0\n1\n1\n2\n3\n5\n8\n13\n21\n34\n",
  },
  {
    id: "asm-fizzbuzz",
    language: "asm",
    title: "FizzBuzz",
    note: "1 から 15 まで数え、div 命令の余りで Fizz・Buzz・FizzBuzz を出し分ける",
    file: "fizzbuzz.s",
    output: FIZZBUZZ_LINES,
  },
  {
    id: "asm-nor-adder",
    language: "asm",
    title: "NOR だけの加算器",
    note: "NOR から NOT・AND・XOR を組み立て、繰り上がりがなくなるまで回して 25 + 17 を計算する",
    file: "nor_adder.s",
    output: "42\n",
  },
  {
    id: "c-primes",
    language: "c",
    title: "エラトステネスのふるい",
    note: "50 までの素数を、倍数に印を付けていく方法で求めて出力する",
    file: "primes.c",
    output: "2 3 5 7 11 13 17 19 23 29 31 37 41 43 47 \n",
  },
  {
    id: "c-hexdump",
    language: "c",
    title: "16 進ダンプ",
    note: "文字列「Low Layer Girls」を、終端の 0 を含むバイト列として 8 バイトずつ 16 進数で出力する",
    file: "hexdump.c",
    output: "0000: 4c 6f 77 20 4c 61 79 65\n0008: 72 20 47 69 72 6c 73 00\n",
  },
  {
    id: "rust-fib",
    language: "rust",
    title: "フィボナッチのイテレータ",
    note: "Iterator トレイトを実装した構造体でフィボナッチ数列を作り、最初の 10 項を出力する",
    file: "fib.rs",
    output: "0 1 1 2 3 5 8 13 21 34\n",
  },
  {
    id: "rust-fizzbuzz",
    language: "rust",
    title: "FizzBuzz",
    note: "3 と 5 で割った余りの組を match で場合分けして、1 から 15 までの FizzBuzz を出力する",
    file: "fizzbuzz.rs",
    output: FIZZBUZZ_LINES,
  },
  {
    id: "python-collatz",
    language: "python",
    title: "コラッツ予想",
    note: "27 から始めて、偶数なら半分、奇数なら 3 倍して 1 を足すことを繰り返し、1 になるまでの回数と最大値を出力する",
    file: "collatz.py",
    output: "steps: 111\nmax: 9232\nlast: 16 8 4 2 1\n",
  },
  {
    id: "python-bits",
    language: "python",
    title: "ビットを数える",
    note: "0 から 8 までを 2 進数で表示し、n &= n - 1 でいちばん下の 1 を消しながら立っているビットを数える",
    file: "bits.py",
    output:
      "0 = 0000 -> 0\n1 = 0001 -> 1\n2 = 0010 -> 1\n3 = 0011 -> 2\n4 = 0100 -> 1\n5 = 0101 -> 2\n6 = 0110 -> 2\n7 = 0111 -> 3\n8 = 1000 -> 1\n",
  },
  {
    id: "javascript-hanoi",
    language: "javascript",
    title: "ハノイの塔",
    note: "3 枚の円盤を A から C へ移す手順を再帰で求めて出力する",
    file: "hanoi.js",
    output:
      "1: A -> C\n2: A -> B\n1: C -> B\n3: A -> C\n1: B -> A\n2: B -> C\n1: A -> C\n7 moves\n",
  },
  {
    id: "javascript-fizzbuzz",
    language: "javascript",
    title: "FizzBuzz",
    note: "1 から 15 までの FizzBuzz を配列に集めて 1 行で出力する",
    file: "fizzbuzz.js",
    output: "1 2 Fizz 4 Buzz Fizz 7 8 Fizz Buzz 11 Fizz 13 14 FizzBuzz\n",
  },
];

export interface CodeProgram extends CodeProgramEntry {
  /** The source, line by line, without the newline at the end of the file. */
  lines: readonly string[];
}

export const DEFAULT_PROGRAMS_DIR = fileURLToPath(new URL("../programs/", import.meta.url));

export function programPath(entry: CodeProgramEntry, dir: string = DEFAULT_PROGRAMS_DIR): string {
  return join(dir, entry.file);
}

/** Reads the listed programs. One that cannot be read is left out. */
export function loadCodePrograms(dir: string = DEFAULT_PROGRAMS_DIR): CodeProgram[] {
  const programs: CodeProgram[] = [];
  for (const entry of CODE_PROGRAMS) {
    try {
      const source = readFileSync(programPath(entry, dir), "utf8").replace(/\n+$/, "");
      programs.push({ ...entry, lines: source.split("\n") });
    } catch {
      // Not shown.
    }
  }
  return programs;
}
